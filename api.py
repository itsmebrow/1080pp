from __future__ import annotations
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timezone
import ipaddress
import socket
import asyncio
import threading
import base64
import gzip
import hashlib
import hmac
import json
import os
import re
import secrets
import sys
import time
from typing import Any, Dict, List, Optional, Tuple
import urllib.parse
import urllib.request
from urllib.parse import urlsplit, urlparse, parse_qs, quote

from fastapi import FastAPI, HTTPException, Query, Request, Response, Depends, Header, APIRouter
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import HTMLResponse, FileResponse, StreamingResponse, PlainTextResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.base import BaseHTTPMiddleware
import httpx

try:
    from curl_cffi import requests as cr
except ImportError:
    cr = None

if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
if sys.stderr and hasattr(sys.stderr, "reconfigure"):
    try:
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

app = FastAPI(
    title="MovieVerse 1080p Cinema API",
    description="REST API for MovieVerse with 1080p Stream & Subtitle Extraction",
    version="2.5.0",
    docs_url=None,
    redoc_url=None,
    openapi_url=None
)

# ── Selective GZip: compress JSON/text/HTML/VTT > 1KB, NEVER touch binary video/image/APK streams ──
_GZIP_SKIP_PREFIXES = ("/api/proxy/stream", "/api/torrent/stream", "/api/torrent/hls", "/api/sports/", "/api/image", "/api/proxy/image", "/download/app", "/download/tv")

class SelectiveGZipMiddleware:
    def __init__(self, app, minimum_size: int = 1024):
        self.app = app
        self.gzip_app = GZipMiddleware(app, minimum_size=minimum_size)

    async def __call__(self, scope, receive, send):
        if scope.get("type") == "http":
            path = scope.get("path", "")
            if path.startswith(_GZIP_SKIP_PREFIXES):
                await self.app(scope, receive, send)
                return
            for k, v in scope.get("headers", []):
                if k == b"range":
                    await self.app(scope, receive, send)
                    return
        await self.gzip_app(scope, receive, send)

app.add_middleware(SelectiveGZipMiddleware, minimum_size=1024)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "https://movieverse.click",
        "https://www.movieverse.click",
        "http://localhost:8000",
        "http://127.0.0.1:8000"
    ],
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$|^https://([a-zA-Z0-9-]+\.)*movieverse\.click$",
    allow_credentials=True,
    allow_methods=["GET", "POST", "HEAD", "OPTIONS"],
    allow_headers=["*"],
)

# ── HTTP Cache-Control helper ─────────────────────────────────────────────────
# Call this inside any endpoint to add browser + CDN edge caching headers.
def add_cache_headers(response: Response, max_age: int = 300, stale_while_revalidate: int = 60) -> None:
    """Instruct browsers and CDN to cache the response.
    max_age: seconds before browser must revalidate
    stale_while_revalidate: serve stale while fetching fresh in background
    """
    response.headers["Cache-Control"] = (
        f"public, max-age={max_age}, stale-while-revalidate={stale_while_revalidate}"
    )
    response.headers["Vary"] = "Accept-Encoding"

_file_state_lock = threading.Lock()
_deploy_lock = threading.Lock()
_last_deploy_time = 0

@app.get("/health")
def health():
    return {
        "status": "healthy",
        "service": "MovieVerse 1080p Cinema API",
        "version": "2.5.0",
        "timestamp": int(time.time())
    }

ALLOWED_PROXY_DOMAINS = {
    "hakunaymatata.com",
    "aoneroom.com",
    "inmoviebox.com",
    "movie-box.co",
    "moviebox01.com",
    "movieboxonline.net",
    "sflix.film",
    "123moviesfree.club",
    "netnaija.film",
    "moviebox.ph",
    "movieboxhd.net",
    "tmdb.org",
    "themoviedb.org",
    "image.tmdb.org",
    "m.media-amazon.com",
    "imdb.com",
    "strem.io",
    "cinemeta.strem.io",
    "opensubtitles.org",
    "googleapis.com",
    "github.com",
    "githubusercontent.com"
}

def is_safe_proxy_url(url: str) -> bool:
    if not url or not (url.startswith("http://") or url.startswith("https://")):
        return False
    try:
        parsed = urllib.parse.urlsplit(url)
        hostname = (parsed.hostname or "").lower().strip()
        if not hostname:
            return False
        domain_match = any(
            hostname == d or hostname.endswith("." + d)
            for d in ALLOWED_PROXY_DOMAINS
        )
        if not domain_match:
            return False
        addr_info = socket.getaddrinfo(hostname, None)
        for entry in addr_info:
            ip_str = entry[4][0]
            ip = ipaddress.ip_address(ip_str)
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
                return False
        return True
    except Exception:
        return False

def verify_admin_access(
    request: Request,
    authorization: Optional[str] = Header(None),
    secret: Optional[str] = Query(None)
):
    expected = os.getenv("DEPLOY_SECRET", "moviebox_deploy_2026")
    token = None
    if authorization:
        scheme, _, param = authorization.partition(" ")
        if scheme.lower() == "bearer":
            token = param.strip()
        else:
            token = authorization.strip()
    if not token and secret:
        token = secret

    if not token or not secrets.compare_digest(token, expected):
        raise HTTPException(status_code=403, detail="Unauthorized: invalid or missing admin token")
    return token

admin_router = APIRouter(prefix="/api/admin", dependencies=[Depends(verify_admin_access)])

STATIC_DIR = os.path.join(os.path.dirname(__file__), "static")
if os.path.exists(STATIC_DIR):
    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

@app.get("/")
def read_root():
    return FileResponse(os.path.join(STATIC_DIR, "index.html"))

@app.get("/robots.txt", response_class=PlainTextResponse)
def serve_robots():
    return """User-agent: *
Allow: /
Disallow: /api/admin/
Disallow: /api/proxy/

Sitemap: https://movieverse.click/sitemap.xml
"""

@app.get("/sitemap.xml")
@app.get("/Sitemap.xml")
def serve_sitemap():
    urls = [
        ("https://movieverse.click/", "1.0", "daily"),
        ("https://movieverse.click/download/app", "0.9", "weekly"),
    ]
    try:
        curated = engine.get_curated_feed()
        seen_ids = set()
        for cat in ["trending", "cinema", "hollywood", "series", "anime", "bollywood"]:
            for it in curated.get(cat, [])[:30]:
                sid = it.get("subject_id")
                if sid and sid not in seen_ids:
                    seen_ids.add(sid)
                    urls.append((f"https://movieverse.click/?id={sid}", "0.8", "weekly"))
    except Exception:
        pass

    xml_lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
    ]
    for loc, priority, changefreq in urls:
        xml_lines.append(f'  <url><loc>{loc}</loc><changefreq>{changefreq}</changefreq><priority>{priority}</priority></url>')
    xml_lines.append('</urlset>')
    return Response(content="\n".join(xml_lines), media_type="application/xml")

@app.get("/google{code}.html")
def google_site_verification(code: str):
    """Serve specific Google verification file if it exists, otherwise return 404 for Google anti-hack checks."""
    file_path = os.path.join(STATIC_DIR, f"google{code}.html")
    if os.path.exists(file_path):
        with open(file_path, "r", encoding="utf-8") as f:
            content = f.read().strip()
        return Response(content=content, media_type="text/plain; charset=utf-8")
    raise HTTPException(status_code=404, detail="Verification file not found")

@app.get("/sw.js")
def serve_sw():
    sw_path = os.path.join(STATIC_DIR, "sw.js")
    if os.path.exists(sw_path):
        return FileResponse(sw_path, media_type="application/javascript")
    raise HTTPException(status_code=404, detail="Service worker not found")

DEFAULT_CDN_APK_URL = "https://movieverse.click/cinescope.apk"
APP_VERSION_FILE = os.path.join(STATIC_DIR, "app_version.json")

@app.api_route("/app.apk", methods=["GET", "HEAD"])
@app.api_route("/movieverse.apk", methods=["GET", "HEAD"])
@app.api_route("/cinescope.apk", methods=["GET", "HEAD"])
@app.api_route("/download/app", methods=["GET", "HEAD"])
def download_apk(request: Request, direct: Optional[int] = None):
    # Always serve the local high-speed APK file directly from nginx / FastAPI with range support
    for name in ["cinescope.apk", "movieverse.apk"]:
        apk_path = os.path.join(STATIC_DIR, name)
        if os.path.exists(apk_path):
            file_size = os.path.getsize(apk_path)
            headers = {
                "Accept-Ranges": "bytes",
                "Content-Length": str(file_size),
                "Content-Disposition": 'attachment; filename="MovieVerse.apk"',
                "Cache-Control": "no-store, no-cache, must-revalidate"
            }
            if request.method == "HEAD":
                return Response(status_code=200, headers=headers, media_type="application/vnd.android.package-archive")
            return FileResponse(
                apk_path,
                media_type="application/vnd.android.package-archive",
                filename="MovieVerse.apk",
                headers=headers
            )

    # Fallback to CDN release URL if local APK not found
    cdn_url = os.getenv("APK_CDN_URL") or "https://github.com/nibbleplus1-a11y/MovieBox/releases/download/v1.4.0/MovieVerse.apk"
    if request.method == "HEAD":
        return Response(status_code=302, headers={"Location": cdn_url})
    return RedirectResponse(url=cdn_url, status_code=302)

@app.api_route("/tv.apk", methods=["GET", "HEAD"])
@app.api_route("/download/tv", methods=["GET", "HEAD"])
def download_tv_apk(request: Request):
    tv_apk_path = os.path.join(STATIC_DIR, "movieverse_tv.apk")
    if os.path.exists(tv_apk_path):
        file_size = os.path.getsize(tv_apk_path)
        headers = {
            "Accept-Ranges": "bytes",
            "Content-Length": str(file_size),
            "Content-Disposition": 'attachment; filename="MovieVerse-TV.apk"',
            "Cache-Control": "no-store, no-cache, must-revalidate"
        }
        if request.method == "HEAD":
            return Response(status_code=200, headers=headers, media_type="application/vnd.android.package-archive")
        return FileResponse(
            tv_apk_path,
            media_type="application/vnd.android.package-archive",
            filename="MovieVerse-TV.apk",
            headers=headers
        )
    cdn_url = "https://github.com/nibbleplus1-a11y/MovieBox/releases/download/tv-latest/MovieVerse-TV.apk"
    if request.method == "HEAD":
        return Response(status_code=302, headers={"Location": cdn_url})
    return RedirectResponse(url=cdn_url, status_code=302)

@app.get("/api/app/version")
@app.head("/api/app/version")
def get_app_version():
    if os.path.exists(APP_VERSION_FILE):
        try:
            with open(APP_VERSION_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {
        "version": "1.6.0",
        "version_code": 55,
        "download_url": "https://movieverse.click/download/app",
        "cdn_download_url": "https://movieverse.click/download/app",
        "fallback_url": "https://github.com/nibbleplus1-a11y/MovieBox/releases/latest/download/MovieVerse.apk",
        "changelog": "🚀 v1.6.0: Live Sports (Sportzfy-style match cards & custom player), Pakistani/Indian/K-Drama regional sections, User Request & Broken-Stream Report system, and AdMob integration.",
        "force_update": True,
    }

TV_VERSION_FILE = os.path.join(STATIC_DIR, "tv_version.json")

@app.get("/api/tv/version")
@app.head("/api/tv/version")
def get_tv_version():
    if os.path.exists(TV_VERSION_FILE):
        try:
            with open(TV_VERSION_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {
        "version": "1.4.0",
        "version_code": 19,
        "download_url": "https://movieverse.click/download/tv",
        "fallback_url": "https://github.com/nibbleplus1-a11y/MovieBox/releases/download/tv-latest/MovieVerse-TV.apk",
        "changelog": "🚀 v1.4.0: Real Media3 GPU TV Upscaler, Live Sports custom player, Seek Frame Preview, 18+ Rating Overlay, Previous/Next Episode controls, User Requests, and AdMob integration.",
        "force_update": True,
    }

@admin_router.post("/set-tv-version")
async def set_tv_version(request: Request):
    data = await request.json()
    with _file_state_lock:
        with open(TV_VERSION_FILE, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
    return {"status": "success", "version": data.get("version")}

@admin_router.post("/set-version")
async def set_app_version(request: Request):
    data = await request.json()
    with _file_state_lock:
        with open(APP_VERSION_FILE, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
    return {"status": "ok", "data": data}

@admin_router.post("/upload-apk")
async def upload_apk(request: Request, x_sha256: Optional[str] = Header(None)):
    body = await request.body()
    if len(body) < 100 * 1024 or len(body) > 200 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Invalid APK file size")
    if not body.startswith(b"PK\x03\x04"):
        raise HTTPException(status_code=400, detail="Uploaded file is not a valid APK/ZIP archive")
    sha256_hash = hashlib.sha256(body).hexdigest()
    if x_sha256 and x_sha256.lower() != sha256_hash.lower():
        raise HTTPException(status_code=400, detail="SHA-256 checksum mismatch")
    with _file_state_lock:
        for name in ["movieverse.apk", "cinescope.apk"]:
            with open(os.path.join(STATIC_DIR, name), "wb") as f:
                f.write(body)
    return {
        "status": "success",
        "size": len(body),
        "sha256": sha256_hash,
        "path": "/download/app",
        "filename": "MovieVerse.apk"
    }

@admin_router.post("/upload-tv-apk")
async def upload_tv_apk(request: Request, x_sha256: Optional[str] = Header(None)):
    body = await request.body()
    if len(body) < 100 * 1024 or len(body) > 200 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Invalid TV APK file size")
    if not body.startswith(b"PK\x03\x04"):
        raise HTTPException(status_code=400, detail="Uploaded file is not a valid APK/ZIP archive")
    sha256_hash = hashlib.sha256(body).hexdigest()
    if x_sha256 and x_sha256.lower() != sha256_hash.lower():
        raise HTTPException(status_code=400, detail="SHA-256 checksum mismatch")
    with _file_state_lock:
        with open(os.path.join(STATIC_DIR, "movieverse_tv.apk"), "wb") as f:
            f.write(body)
    return {
        "status": "success",
        "size": len(body),
        "sha256": sha256_hash,
        "path": "/download/tv",
        "filename": "MovieVerse-TV.apk"
    }

@admin_router.post("/report-log")
async def report_log(request: Request):
    body = await request.body()
    if len(body) > 5 * 1024 * 1024:
        body = body[:5 * 1024 * 1024]
    log_path = os.path.join(STATIC_DIR, "build_error.log")
    with _file_state_lock:
        with open(log_path, "wb") as f:
            f.write(body)
    return {"status": "received", "size": len(body)}

MAX_CRASH_LOG_BYTES = 2 * 1024 * 1024

@app.post("/api/report-crash")
async def report_crash(request: Request):
    body = await request.body()
    if len(body) > 32 * 1024:
        body = body[:32 * 1024]
    crash_path = os.path.join(STATIC_DIR, "app_crash.log")
    with _file_state_lock:
        try:
            if os.path.exists(crash_path) and os.path.getsize(crash_path) > MAX_CRASH_LOG_BYTES:
                old_path = crash_path + ".old"
                if os.path.exists(old_path):
                    try:
                        os.remove(old_path)
                    except Exception:
                        pass
                os.rename(crash_path, old_path)
            with open(crash_path, "ab") as f:
                ts = datetime.now(timezone.utc).isoformat()
                f.write(f"\n--- {ts} ---\n".encode("utf-8"))
                f.write(body)
                f.write(b"\n")
        except Exception:
            pass
    return {"status": "ok"}


USER_REQUESTS_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "user_requests.json")


def _load_user_requests() -> List[Dict[str, Any]]:
    try:
        if os.path.exists(USER_REQUESTS_FILE):
            with open(USER_REQUESTS_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
                if isinstance(data, list):
                    return data
    except Exception:
        pass
    return []


def _save_user_requests(items: List[Dict[str, Any]]) -> None:
    os.makedirs(os.path.dirname(USER_REQUESTS_FILE), exist_ok=True)
    with open(USER_REQUESTS_FILE, "w", encoding="utf-8") as f:
        json.dump(items[:1000], f, ensure_ascii=False, indent=2)


@app.post("/api/requests/submit")
async def submit_user_request(request: Request):
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON payload")
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Payload must be an object")

    kind = str(body.get("kind") or "request").strip().lower()
    if kind not in ("request", "broken_stream"):
        kind = "request"
    title = str(body.get("title") or "").strip()[:160]
    if not title:
        raise HTTPException(status_code=400, detail="Title is required")

    media_type = str(body.get("media_type") or "Movie").strip()[:40]
    platform = str(body.get("platform") or "web").strip().lower()[:20]
    subject_id = str(body.get("subject_id") or "").strip()[:80]
    server = str(body.get("server") or "").strip()[:80]
    notes = str(body.get("notes") or "").strip()[:500]
    contact = str(body.get("contact") or "").strip()[:120]
    try:
        season = max(0, int(body.get("season") or 0))
    except Exception:
        season = 0
    try:
        episode = max(0, int(body.get("episode") or 0))
    except Exception:
        episode = 0

    client_ip = (
        request.headers.get("cf-connecting-ip")
        or request.headers.get("x-forwarded-for")
        or (request.client.host if request.client else "")
    )
    if "," in client_ip:
        client_ip = client_ip.split(",")[0].strip()

    entry = {
        "id": f"req_{int(time.time() * 1000)}",
        "kind": kind,
        "title": title,
        "media_type": media_type,
        "season": season,
        "episode": episode,
        "subject_id": subject_id,
        "server": server,
        "platform": platform,
        "notes": notes,
        "contact": contact,
        "status": "open",
        "client_ip": client_ip,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }

    with _file_state_lock:
        items = _load_user_requests()
        items.insert(0, entry)
        _save_user_requests(items)

    return {
        "status": "ok",
        "id": entry["id"],
        "message": "Report received! Our team will check this stream." if kind == "broken_stream" else "Request received! We'll add this title/season soon.",
    }


@admin_router.get("/requests")
async def list_user_requests(kind: Optional[str] = None, status: Optional[str] = None, limit: int = 200):
    with _file_state_lock:
        items = _load_user_requests()
    if kind:
        items = [x for x in items if x.get("kind") == kind]
    if status:
        items = [x for x in items if x.get("status") == status]
    return {"count": len(items), "items": items[:max(1, min(limit, 1000))]}


@admin_router.post("/requests/{req_id}/status")
async def update_user_request_status(req_id: str, status: str = Query(...)):
    norm_status = status.strip().lower()
    if norm_status not in ("open", "in_progress", "resolved", "dismissed"):
        raise HTTPException(status_code=400, detail="Invalid status")
    with _file_state_lock:
        items = _load_user_requests()
        updated = None
        for it in items:
            if it.get("id") == req_id:
                it["status"] = norm_status
                it["updated_at"] = datetime.now(timezone.utc).isoformat()
                updated = it
                break
        if updated is None:
            raise HTTPException(status_code=404, detail="Request not found")
        _save_user_requests(items)
    return {"status": "ok", "item": updated}

import sqlite3

_SHARED_CACHE_PREFIXES = (
    "t2magnet:",
    "t2dubs_v3:",
    "dub_parent_v2:",
    "unified_dubs_v2:",
    "unified_dubs_done_v2:",
    "card:",
    "detail_path:",
    "sibling_ids:",
    "preferred_sibling:",
)

class SimpleCache:
    def __init__(self, maxsize: int = 1000, default_ttl: int = 600, db_path: Optional[str] = None):
        self.maxsize = maxsize
        self.default_ttl = default_ttl
        self.cache = OrderedDict()
        self._lock = threading.Lock()
        self._db = None
        try:
            target_db = db_path or os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "shared_cache.db")
            os.makedirs(os.path.dirname(target_db), exist_ok=True)
            self._db = sqlite3.connect(target_db, check_same_thread=False, timeout=5.0)
            self._db.execute("PRAGMA journal_mode=WAL;")
            self._db.execute("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp REAL NOT NULL)")
            self._db.commit()
        except Exception:
            self._db = None

    def _is_shared(self, key: str) -> bool:
        return any(key.startswith(p) for p in _SHARED_CACHE_PREFIXES)

    def get(self, key: str) -> Optional[Any]:
        now = time.time()
        with self._lock:
            if key in self.cache:
                val, exp = self.cache[key]
                if now < exp:
                    return val
                del self.cache[key]
            if self._db is not None and self._is_shared(key):
                try:
                    row = self._db.execute("SELECT v, exp FROM kv WHERE k = ?", (key,)).fetchone()
                    if row:
                        v_json, exp = row
                        if now < exp:
                            val = json.loads(v_json)
                            if len(self.cache) >= self.maxsize:
                                self.cache.popitem(last=False)
                            self.cache[key] = (val, exp)
                            return val
                        self._db.execute("DELETE FROM kv WHERE k = ?", (key,))
                        self._db.commit()
                except Exception:
                    pass
            return None

    def set(self, key: str, val: Any, ttl: Optional[int] = None) -> None:
        if ttl is None:
            ttl = self.default_ttl
        exp = time.time() + ttl
        with self._lock:
            if len(self.cache) >= self.maxsize:
                self.cache.popitem(last=False)
            self.cache[key] = (val, exp)
            if self._db is not None and self._is_shared(key):
                try:
                    self._db.execute(
                        "INSERT OR REPLACE INTO kv (k, v, exp) VALUES (?, ?, ?)",
                        (key, json.dumps(val), exp),
                    )
                    self._db.commit()
                except Exception:
                    pass

    def delete(self, key: str) -> None:
        with self._lock:
            self.cache.pop(key, None)
            if self._db is not None and self._is_shared(key):
                try:
                    self._db.execute("DELETE FROM kv WHERE k = ?", (key,))
                    self._db.commit()
                except Exception:
                    pass

    def delete_prefix(self, prefix: str) -> None:
        with self._lock:
            keys = [k for k in list(self.cache.keys()) if k.startswith(prefix)]
            for k in keys:
                self.cache.pop(k, None)
            if self._db is not None:
                try:
                    self._db.execute("DELETE FROM kv WHERE k LIKE ?", (f"{prefix}%",))
                    self._db.commit()
                except Exception:
                    pass

app_cache = SimpleCache()
_bg_executor = ThreadPoolExecutor(max_workers=8, thread_name_prefix="bg_imdb")

SECRET_KEY_DEFAULT_B64 = "NzZpUmwwN3MweFNOOWpxbUVXQXQ3OUVCSlp1bElRSXNWNjRGWnIyTw=="
SECRET_KEY_ALT_B64 = "WHFuMm5uTzQxL0w5Mm8xaXVYaFNMSFRiWHZZNFo1Wlo2Mm04bVNMQQ=="
MODERN_USER_AGENT = "com.community.mbox.in/50020130 (Linux; U; Android 14; en_IN; Pixel 8; Build/UD1A.230803.041; Cronet/145.0.7582.0)"
WEB_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
DEFAULT_WEB_TOKEN = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1aWQiOjU0MjU2MTE3OTA0MDExMjgyNjQsImF0cCI6MywiZXh0IjoiMTc5NTM2NjA1MCIsImV4cCI6MTgwMzE0MjA1MCwiaWF0IjoxNzk1MzY1NzUwfQ.-3citGwVXCQ2QoETzv1wh6A0c_SfTlXGFPxdT-m4aOE"
API_BASE = "https://h5-api.aoneroom.com/wefeed-h5api-bff"
NATIVE_API_HOSTS = [
    "https://api3.aoneroom.com",
    "https://api.aoneroom.com",
    "https://apig.inmoviebox.com",
    "https://api-in.inmoviebox.com",
]
NATIVE_API_BASE = NATIVE_API_HOSTS[0]
BOOTSTRAP_HOST = "https://api3.aoneroom.com"
BOOTSTRAP_URL = f"{BOOTSTRAP_HOST}/wefeed-mobile-bff/tab/ranking-list?tabId=0&categoryType=4516404531735022304&page=1&perPage=1"

WEB_DOMAINS = [
    "https://h5.aoneroom.com",
    "https://movie-box.co",
    "https://movieboxonline.net",
]

def _b64decode(s: str) -> bytes:
    s = s.replace("-", "+").replace("_", "/")
    s += "=" * (-len(s) % 4)
    return base64.b64decode(s)

def get_secret_bytes(use_alt_key: bool = False) -> bytes:
    outer = SECRET_KEY_ALT_B64 if use_alt_key else SECRET_KEY_DEFAULT_B64
    inner = _b64decode(outer).decode("utf-8")
    return _b64decode(inner)

def md5_hex(data: bytes) -> str:
    return hashlib.md5(data).hexdigest()

def generate_device_id() -> str:
    return secrets.token_hex(16)

def generate_x_client_token(timestamp: int) -> str:
    ts_str = str(timestamp)
    reversed_ts = ts_str[::-1].encode("utf-8")
    return f"{ts_str},{md5_hex(reversed_ts)}"

def generate_client_info(device_id: str) -> str:
    return json.dumps(
        {
            "package_name": "com.community.mbox.in",
            "version_name": "4.0.03.0920.03",
            "version_code": 50020130,
            "os": "android",
            "os_version": "14",
            "device_id": device_id,
            "install_store": "official",
            "gaid": "1b2212c1-dadf-43c3-a0c8-bd6ce48ae22d",
            "brand": "Google",
            "model": "Pixel 8",
            "system_language": "en",
            "net": "NETWORK_WIFI",
            "region": "IN",
            "timezone": "Asia/Calcutta",
            "sp_code": "",
        },
        separators=(",", ":"),
    )

def build_canonical_string(method: str, accept: str | None, content_type: str | None, url: str, body: str | None, timestamp: int) -> str:
    parsed = urlsplit(url)
    path = parsed.path or "/"
    if parsed.query:
        pairs = []
        for segment in parsed.query.split("&"):
            if not segment:
                continue
            pieces = segment.split("=", 1)
            pairs.append((pieces[0], pieces[1] if len(pieces) > 1 else ""))
        pairs.sort(key=lambda kv: kv[0])
        canonical_query = "&".join(f"{k}={v}" for k, v in pairs)
        canonical_url = f"{path}?{canonical_query}"
    else:
        canonical_url = path

    body_bytes = body.encode("utf-8") if body is not None else None
    if body_bytes:
        body_length = str(len(body_bytes))
        body_hash = md5_hex(body_bytes[:102400])
    else:
        body_length = ""
        body_hash = ""

    return "\n".join(
        [
            method.upper(),
            accept or "",
            content_type or "",
            body_length,
            str(timestamp),
            body_hash,
            canonical_url,
        ]
    )

def generate_x_tr_signature(method: str, accept: str | None, content_type: str | None, url: str, body: str | None, timestamp: int, use_alt_key: bool = False) -> str:
    canonical = build_canonical_string(method, accept, content_type, url, body, timestamp)
    key = get_secret_bytes(use_alt_key)
    digest = hmac.new(key, canonical.encode("utf-8"), hashlib.md5).digest()
    sig_b64 = base64.b64encode(digest).decode("ascii")
    return f"{timestamp}|2|{sig_b64}"

_VPS_IP = "154.208.51.69"

def build_auth_headers(method: str, url: str, body: str | None = None, token: str | None = None, device_id: str | None = None, use_alt_key: bool = False, content_type: str = "application/json", accept: str = "application/json", client_ip: str | None = None) -> Dict[str, str]:
    ts = int(time.time() * 1000)
    dev_id = device_id or generate_device_id()
    # MovieBox/Aoneroom upstream blocks direct residential/datacenter user IPs in certain countries
    # with 403 Forbidden ("Service not available in current region").
    # Always use the trusted VPS IP for upstream requests to ensure consistent access worldwide.
    forwarded_ip = _VPS_IP
    headers = {
        "user-agent": MODERN_USER_AGENT,
        "accept": accept,
        "content-type": content_type,
        "connection": "keep-alive",
        "x-client-token": generate_x_client_token(ts),
        "x-tr-signature": generate_x_tr_signature(method, accept, content_type, url, body, ts, use_alt_key),
        "x-client-info": generate_client_info(dev_id),
        "x-client-status": "0",
        "x-forwarded-for": forwarded_ip,
        "x-real-ip": forwarded_ip,
        "client-ip": forwarded_ip,
    }
    if token:
        headers["authorization"] = f"Bearer {token}"
    return headers

def extract_policy_resource(sign_cookie: str | None) -> str | None:
    if not sign_cookie:
        return None
    m_edge = re.search(r"Edge-Cache-Cookie=urlprefix=([^:;\s]+)", sign_cookie)
    if m_edge:
        try:
            decoded = _b64decode(m_edge.group(1)).decode("utf-8").rstrip("/")
            return decoded + "/index.mpd"
        except Exception:
            pass
    m_cf = re.search(r"CloudFront-Policy=([^;]+)", sign_cookie)
    if m_cf:
        raw = m_cf.group(1)
        for t in ("cf", "std"):
            try:
                b = raw.replace("-", "+").replace("_", "=") if t == "cf" else raw
                b += "=" * (-len(b) % 4)
                data = json.loads(base64.b64decode(b).decode("utf-8"))
                for s in data.get("Statement", []):
                    res = s.get("Resource")
                    if res:
                        return res.rstrip("*").rstrip("/") + "/index.mpd"
            except Exception:
                pass
    return None

# ─── SAFE SEARCH & ADULT/PORNOGRAPHIC CONTENT FILTER ─────────────────────────
ADULT_GENRES = {
    "adult", "erotica", "erotic", "18+", "porn", "porno", "hentai",
    "mature 18+", "nsfw", "sensual", "jav"
}

# Whitelist legitimate mainstream movies & television series so they are never blocked
MAINSTREAM_SAFE_PATTERNS = [
    r"^xxx(\s*\(\d{4}\)|\s*:\s*(state\s+of\s+the\s+union|return\s+of\s+xander\s+cage|the\s+next\s+level|xander\s*cage))?(\s*\[.*\])?$",
    r"\bsex\s+and\s+the\s+city\b",
    r"\bsex\s+education\b",
    r"\bmasters\s+of\s+sex\b",
    r"\bthe\s+sex\s+lives\s+of\s+college\s+girls\b",
    r"\bsex\s+tape\b",
    r"\bsex,\s*lies,\s*and\s*videotape\b",
    r"\bthe\s+girl\s+with\s+the\s+dragon\s+tattoo\b",
    r"\bbasic\s+instinct\b",
    r"\bamerican\s+pie\b",
    r"\bfifty\s+shades\b",
    r"\beyes\s+wide\s+shut\b",
    r"\bboogie\s+nights\b",
    r"\bwild\s+things\b",
    r"\bcalifornication\b",
    r"\beuphoria\b"
]
_SAFE_TITLE_REGEX = re.compile("|".join(MAINSTREAM_SAFE_PATTERNS), re.IGNORECASE)

ADULT_KEYWORD_PATTERNS = [
    # Explicit adult terms
    r"\b18\+\b", r"\bxxx\b", r"\bporn\b", r"\bporno\b", r"\bpornograph[a-z]*\b", r"\bhentai\b", r"\bjav\b",
    r"\bxxx\s*(video|movie|clip|film|tube|cam|pic|actress|porn|parody)\b",
    r"\btriple\s*x\s*porn\b",
    r"\bsex\s*(video|tape|clip|scene|act|mms|chat|cam|worker|toy)\b",
    r"\bpleasure\s*toy\b",
    r"\badult\s*(film|video|movie|industry|channel|xxx|site)\b",
    r"\bfor\s*adults\s*only\b",
    r"\berotic\b", r"\berotica\b", r"\bhardcore\b", r"\bsoftcore\b", r"\bbrazzers\b",
    r"\bxvideos?\b", r"\bcamgirl\b", r"\bstripper\b", r"\bblowjob\b", r"\bgangbang\b",
    r"\borgasm\b", r"\bincest\b", r"\bmilf\b", r"\bdildo\b", r"\bvoyeur\b",
    r"\bnudity\b", r"\bnude\b", r"\buncensored\b", r"\bnsfw\b",
    
    # Erotic Indian & Asian B-grade adult platforms & titles
    r"\bullu\b", r"\bkooku\b", r"\bprimeplay\b", r"\bmoodx\b", r"\bcharmsukh\b",
    r"\bpalang\s*tod\b", r"\bkavita\s*bhabhi\b", r"\brabbit\s*movies\b", r"\bhotshots\b",
    r"\bbhabhi\b", r"\bjane\s*anjane\b", r"\briiti\s*riwaz\b", r"\brateeq\b",
    r"\bdesi\s*kahani\b", r"\bhunters\b", r"\bbesharams\b", r"\bjalva\b",
    
    # Erotic tropes (Korean 18+, adult incest tropes, etc.)
    r"\byoung\s*sister[- ]in[- ]law\b", r"\bmother[- ]in[- ]law\b", r"\bfriend'?s\s*mother\b",
    r"\bnice\s*sister[- ]in[- ]law\b", r"\bstepmother'?s\s*friends?\b", r"\bdelicious\s*delivery\b",
    r"\btasty\s*boarding\b", r"\bfemale\s*boarding\s*house\b", r"\bpurpose\s*of\s*(sex|erotic)\b",
    r"\bprivate\s*sex\b", r"\berotic\s*island\b", r"\berotic\s*tutoring\b",
    r"\bhot\s*(scene|web\s*series)\b",
    r"\bseduction\b", r"\blust\s*stories\b"
]

_ADULT_REGEX = re.compile("|".join(ADULT_KEYWORD_PATTERNS), re.IGNORECASE)

def is_adult_content(item: Any) -> bool:
    if not item or not isinstance(item, dict):
        return False

    title = str(item.get("title") or "").strip()
    if _SAFE_TITLE_REGEX.search(title):
        return False

    slug = str(item.get("detail_path") or item.get("detailPath") or "")
    if slug and _SAFE_TITLE_REGEX.search(slug.replace("-", " ")):
        return False

    genre = str(item.get("genre") or "").lower()
    for g in genre.replace("/", ",").split(","):
        g_clean = g.strip()
        if g_clean in ADULT_GENRES:
            return True

    if re.search(r"\bsex\b", title, re.IGNORECASE) and not _SAFE_TITLE_REGEX.search(title):
        return True

    if _ADULT_REGEX.search(title):
        return True

    if slug and _ADULT_REGEX.search(slug):
        return True

    return False

def is_adult_query(query: str) -> bool:
    if not query:
        return False
    q = query.strip()
    if _SAFE_TITLE_REGEX.search(q):
        return False
    return bool(_ADULT_REGEX.search(q))

# Patterns for known fake/fan-made sequels that shouldn't be shown as real movies
_FAKE_SEQUEL_PATTERNS = re.compile(
    r'\bsalaar\s*[23]\b|\bsalar\s*[23]\b|\bkgf\s*[34]\b|\bpushpa\s*3\b'
    r'|\brrr\s*2\b|\bjawan\s*2\b|\bpathaan\s*2\b|\bdangal\s*2\b'
    r'|\bavengers\s*:\s*secret\s*wars\b|\bavengers\s*:\s*the\s*kang\b',
    re.IGNORECASE
)

def _is_ugc_fake_upload(sub: dict) -> bool:
    """
    Detect fan-made fake sequel uploads and YouTube rips masquerading as real movies.
    These are user-generated content (UGC) with video URLs from /Search-Youtube/ or ugc-video.com.
    Returns True if the item should be excluded from results.
    """
    if not sub or not isinstance(sub, dict):
        return False

    title = (sub.get("title") or "").strip()
    post_title = (sub.get("postTitle") or "").lower()

    # Never filter dubbed versions or titles with language tags.
    # Also check the `language` metadata field directly so that subjects
    # whose only language signal is a metadata field are never discarded.
    lang_signal = (sub.get("lanName") or sub.get("language") or sub.get("lanCode") or "").strip()
    if _audio_label_from_title(title) or (lang_signal and _AUDIO_LANG_RE.search(lang_signal)):
        return False

    # Reject known fake sequel title patterns
    if _FAKE_SEQUEL_PATTERNS.search(title):
        return True

    # Reject if post title reveals it's a trailer or YouTube rip (unless it is a verified item with resources, dubs, or a series)
    if (post_title.startswith("trailer-") or "youtube-" in post_title):
        if not sub.get("hasResource") and not sub.get("dubs") and sub.get("subjectType") != 2:
            return True

    # Inspect resource detectors for Search-Youtube URLs or ugc-video.com source
    for rd in (sub.get("resourceDetectors") or []):
        if not isinstance(rd, dict):
            continue
        r_src = (rd.get("source") or "").lower()
        r_link = (rd.get("resourceLink") or "").lower()
        r_dl = (rd.get("downloadUrl") or "").lower()
        if "ugc-video" in r_src or "youtube-" in r_link or "search-youtube" in r_dl:
            return True

    # Detail payloads include duration and staff. Search cards usually do not, and
    # language versions are often those lighter cards. Only drop an empty movie when
    # the title says it is a trailer, or the card has no artwork to play.
    if (sub.get("subjectType") == 1
            and int(sub.get("durationSeconds") or 0) == 0
            and not sub.get("duration")
            and not sub.get("staffList")
            and not sub.get("description")):
        title_low = title.lower()
        if "trailer" in title_low or "teaser" in title_low:
            return True
        if not (sub.get("cover") or sub.get("detailPath") or sub.get("hasResource") or sub.get("dubs")):
            return True

    return False

def classify_content_type(subject_type: Optional[Any], title: Optional[str] = None, upstream_type: Optional[str] = None) -> str:
    """
    Intelligently classify content as 'Movie' or 'TV Series'.
    Respects explicit upstream subjectType (1=Movie, 2=TV Series).
    """
    try:
        if subject_type is not None and not isinstance(subject_type, bool):
            subject_type = int(str(subject_type).strip())
    except Exception:
        pass
    clean_t = (title or "").strip()
    clean_low = clean_t.lower()
    
    # Explicit series patterns in title (e.g. 'Season 1', 'S02', 'The Series', 'Episode', 'Part 1')
    has_series_in_title = bool(re.search(r'\b(season\s*\d+|s\d{1,2}\b|tv\s*series|mini-series|complete\s*series|episode\s*\d+)\b', clean_t, re.IGNORECASE))
    if has_series_in_title:
        return "TV Series"

    # Upstream explicitly specifies subject_type (1=Movie, 2=TV Series)
    if subject_type == 1:
        return "Movie"
    if subject_type == 2:
        return "TV Series"
        
    # If upstream explicitly specified type string
    if upstream_type in ["Series", "TV Series"]:
        return "TV Series"
    if upstream_type == "Movie":
        return "Movie"

    # Known flagship TV series that might have ambiguous subject_type from upstream (e.g. subject_type is None/0)
    _KNOWN_SERIES_EXACT = {
        "breaking bad", "better call saul", "game of thrones", "house of the dragon",
        "stranger things", "the mentalist", "the boys", "the last of us", "succession",
        "peaky blinders", "the sopranos", "the wire", "chernobyl", "true detective",
        "dexter", "friends", "the office", "vikings", "prison break", "narcos",
        "money heist", "squid game", "westworld", "black mirror", "rick and morty",
        "attack on titan", "death note", "jujutsu kaisen", "demon slayer", "naruto", "one piece",
        "bleach", "my hero academia", "chainsaw man", "solo leveling", "vinland saga", "arcane",
        "the mandalorian", "loki", "wandavision", "the walking dead", "severance"
    }
    if clean_low in _KNOWN_SERIES_EXACT:
        return "TV Series"

    # Default is Movie (vast majority of unclassified cinema items are movies)
    return "Movie"

# Language versions are separate subjects (separate videos), not tracks on one file.
# Titles usually look like "Avengers: Endgame (2019) [Hindi]" — the first bracket is
# often a year or edition, so audio identity has to be read from a later group or a
# bare language word ("Avengers Endgame Hindi").
_AUDIO_LANG_RE = re.compile(
    r'\b(hindi|english|tamil|telugu|kannada|malayalam|bengali|marathi|punjabi|gujarati|urdu|'
    r'odia|assamese|maithili|sanskrit|spanish|spanishlatam|espanol|español|esla|espn|latino|castellano|'
    r'portuguese|portugues|português|ptbr|french|german|japanese|korean|chinese|arabic|'
    r'russian|italian|turkish|thai|indonesian|vietnamese|filipino|tagalog|persian|farsi|'
    r'polish|dutch|swedish|greek|hebrew|czech|romanian|hungarian|ukrainian|'
    r'dual|dubbed|dub|multi)\b',
    re.IGNORECASE,
)
_NON_AUDIO_TAG_RE = re.compile(
    r'^(?:\d{3,4}p|cam|hd|rip|hdr|dv|web-?dl|bluray|blu-ray|dvdrip|uncut|extended|'
    r'theatrical|remastered|director\'?s?\s*cut|encore(?:\s*edition)?|imax|'
    r'special\s*edition|\d{4})$',
    re.IGNORECASE,
)

def _audio_label_from_title(title: str) -> str:
    """Return the language/dub tag from a title, skipping year and quality brackets."""
    if not title:
        return ""
    for a, b in re.findall(r'\[([^\[\]]+)\]|\(([^()]*)\)', title):
        tag = (a or b or "").strip()
        if not tag or _NON_AUDIO_TAG_RE.match(tag):
            continue
        if _AUDIO_LANG_RE.search(tag) or re.search(r'\bdub\b', tag, re.IGNORECASE):
            return tag
    bare = re.sub(r'\[.*?\]|\(.*?\)', ' ', title)
    match = _AUDIO_LANG_RE.search(bare)
    return match.group(1) if match else ""

def _audio_base_title(title: str) -> str:
    """Title with brackets and language words removed, for comparing sibling dubs."""
    base = re.sub(r'\[.*?\]|\(.*?\)', ' ', title or "")
    base = _AUDIO_LANG_RE.sub(" ", base)
    base = re.sub(r'\b(dub|audio)\b', ' ', base, flags=re.IGNORECASE)
    return re.sub(r'\s+', ' ', base).strip().lower()

def _dub_display_label(tag: str) -> str:
    if not tag:
        return ""
    t_clean = tag.strip()
    t_lower = t_clean.lower()
    is_ad = bool(re.search(r'description|descriptive|\[ad\]|\(ad\)|visual', t_lower))
    # Comprehensive language name map covering ISO 639-1 codes, ISO 639-2 codes,
    # MovieBox-specific short codes, and common aliases
    lang_name_map = {
        # MovieBox-specific codes
        "esla": "Spanish (Latin)",
        "spanishlatam": "Spanish (Latin)",
        "spanish latam": "Spanish (Latin)",
        "espanol": "Spanish",
        "español": "Spanish",
        "espn": "Spanish",
        "castellano": "Spanish",
        "latino": "Spanish (Latin)",
        "ptbr": "Portuguese (Brazil)",
        "portugues": "Portuguese",
        "português": "Portuguese",
        # ISO 639-1 two-letter codes
        "hi": "Hindi",
        "en": "English",
        "es": "Spanish",
        "fr": "French",
        "de": "German",
        "ja": "Japanese",
        "ko": "Korean",
        "zh": "Chinese",
        "ar": "Arabic",
        "pt": "Portuguese",
        "ru": "Russian",
        "it": "Italian",
        "tr": "Turkish",
        "th": "Thai",
        "pl": "Polish",
        "nl": "Dutch",
        "sv": "Swedish",
        "el": "Greek",
        "he": "Hebrew",
        "cs": "Czech",
        "ro": "Romanian",
        "hu": "Hungarian",
        "uk": "Ukrainian",
        "id": "Indonesian",
        "vi": "Vietnamese",
        "fa": "Persian",
        "ta": "Tamil",
        "te": "Telugu",
        "kn": "Kannada",
        "ml": "Malayalam",
        "bn": "Bengali",
        "mr": "Marathi",
        "pa": "Punjabi",
        "gu": "Gujarati",
        "ur": "Urdu",
        # ISO 639-2 three-letter codes
        "hin": "Hindi",
        "tam": "Tamil",
        "tel": "Telugu",
        "kan": "Kannada",
        "mal": "Malayalam",
        "ben": "Bengali",
        "mar": "Marathi",
        "pun": "Punjabi",
        "guj": "Gujarati",
        "pan": "Punjabi",
        "urd": "Urdu",
        "eng": "English",
        "jpn": "Japanese",
        "kor": "Korean",
        "chi": "Chinese",
        "zho": "Chinese",
        "rus": "Russian",
        "ara": "Arabic",
        "fre": "French",
        "fra": "French",
        "ger": "German",
        "deu": "German",
        "ita": "Italian",
        "spa": "Spanish",
        "por": "Portuguese",
        "tur": "Turkish",
        "tha": "Thai",
        "pol": "Polish",
        "nld": "Dutch",
        "swe": "Swedish",
        "ell": "Greek",
        "heb": "Hebrew",
        "ces": "Czech",
        "ron": "Romanian",
        "hun": "Hungarian",
        "ukr": "Ukrainian",
        "ind": "Indonesian",
        "vie": "Vietnamese",
        "per": "Persian",
        "fas": "Persian",
        "fil": "Filipino",
        "tgl": "Filipino",
        "dual": "Dual Audio",
        "multi": "Multi Audio",
    }
    base_t = re.sub(r'\s*dub(?:bed)?\s*', '', t_lower).strip()
    if "sub" in t_lower and "dub" not in t_lower:
        base_sub = re.sub(r'\s*sub(?:bed|title|titles)?\s*', '', t_lower).strip()
        mapped = lang_name_map.get(base_sub) or base_sub.title()
        return f"{mapped} (Subtitles)"
    if base_t in lang_name_map:
        mapped = lang_name_map[base_t]
        return f"{mapped} - Audio Description" if is_ad else f"{mapped} Dub"
    if is_ad and "description" not in t_lower:
        return f"{t_clean} - Audio Description"
    if "dub" not in t_lower and not is_ad and "audio" not in t_lower:
        return f"{t_clean.title()} Dub"
    return t_clean.title() if "dub" in t_lower else t_clean

def _clean_base_title(title: str) -> str:
    """Title with brackets, language keywords, quality words, and punctuation removed."""
    if not title:
        return ""
    base = re.sub(r'\[.*?\]|\(.*?\)', ' ', title)
    base = _AUDIO_LANG_RE.sub(" ", base)
    base = re.sub(r'\b(dubbed|dub|audio|dual|multi|extended|remastered|theatrical|uncut|edition|complete|season\s*\d+|s\d{1,2}|series)\b', ' ', base, flags=re.IGNORECASE)
    base = re.sub(r'[^\w\s]', ' ', base)
    return re.sub(r'\s+', ' ', base).strip().lower()

_ROMAN_SEQUEL_MAP = {
    "i": "1", "ii": "2", "iii": "3", "iv": "4", "v": "5",
    "vi": "6", "vii": "7", "viii": "8", "ix": "9", "x": "10",
}

def _extract_sequel_token(title: str) -> str:
    """Extract explicit sequel/part number (e.g. '4' from 'Dhamaal 4'), ignoring release years."""
    if not title:
        return ""
    cleaned = re.sub(r'\[.*?\]|\(.*?\)', ' ', str(title))
    cleaned = _AUDIO_LANG_RE.sub(' ', cleaned)
    cleaned = re.sub(r'\b(19\d{2}|20\d{2})\b', ' ', cleaned)
    m = re.search(r'(?:\b(?:part|pt|chapter|vol|volume)\s*)(\d{1,2})\b', cleaned, re.IGNORECASE)
    if m:
        return str(int(m.group(1)))
    m_num = re.search(r'\b(\d{1,2})\b\s*$', cleaned.strip())
    if m_num:
        return str(int(m_num.group(1)))
    m_rom = re.search(r'\b(ii|iii|iv|v|vi|vii|viii|ix|x)\b\s*$', cleaned.strip(), re.IGNORECASE)
    if m_rom:
        return _ROMAN_SEQUEL_MAP.get(m_rom.group(1).lower(), "")
    return ""

def _is_sibling_title_match(title1: str, title2: str) -> bool:
    """Check if title1 and title2 represent the same underlying movie or series (preserving sequel numbers)."""
    if not title1 or not title2:
        return False
    # Sequel numbers must match exactly (e.g. 'Dhamaal' != 'Dhamaal 4')
    if _extract_sequel_token(title1) != _extract_sequel_token(title2):
        return False
    b1 = _clean_base_title(title1)
    b2 = _clean_base_title(title2)
    if b1 == b2 and b1:
        return True
    def _strip_art(t: str) -> str:
        return re.sub(r'^(the|a|an)\s+', '', t).strip()
    s1, s2 = _strip_art(b1), _strip_art(b2)
    if s1 == s2 and s1:
        return True
    p1 = b1.split(':')[0].strip() if ':' in title1 else b1
    p2 = b2.split(':')[0].strip() if ':' in title2 else b2
    if p1 and p2 and _strip_art(p1) == _strip_art(p2) and len(_strip_art(p1)) >= 4:
        return True
    return False

# Language values that mean "this IS the original / English-language version",
# not a dubbed copy.  Any subject whose only language signal matches one of these
# receives the "Original Audio" label instead of an "X Dub" label.
_ORIG_LANG_VALUES: frozenset = frozenset({
    "original", "orig", "original audio", "default",
})

def _parse_bool_flag(val: Any) -> Optional[bool]:
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, float)):
        return bool(val)
    if isinstance(val, str):
        low = val.strip().lower()
        if low in ("true", "1", "yes"):
            return True
        if low in ("false", "0", "no"):
            return False
    return None

def _extract_subject_audio(sub: Optional[Dict[str, Any]], raw_title: str = "") -> Tuple[Optional[str], Optional[str]]:
    """
    Extract (audio_display_label, language_code) from subject metadata and title.
    Returns e.g. ('Hindi Dub', 'hindi') or ('Spanish (Latin) Dub', 'esla') or
    ('Original Audio', 'orig').

    Key rules:
    1. A subject whose title contains an explicit bracket like [Hindi], (Hindi), Hindi Dub, etc.
       is a Dub variant of that language.
    2. A subject with NO language tag in its title is the ORIGINAL release of that production.
       Its spoken language metadata (e.g. language: "Korean, Japanese" or "French") describes
       its native audio and must NOT be mislabeled as an "X Dub".
    3. Upstream dub objects with original: False and lanName/lanCode are tagged as dubs.
    """
    if not sub and not raw_title:
        return "Original Audio", "orig"
    sub_dict = sub if isinstance(sub, dict) else {}
    title = raw_title or sub_dict.get("title") or ""

    # 1. Check title for explicit language tags [Hindi], (Hindi), Hindi Dub, etc.
    from_title = _audio_label_from_title(title)
    if from_title:
        if from_title.lower() in _ORIG_LANG_VALUES:
            return "Original Audio", "orig"
        label = _dub_display_label(from_title)
        return label, from_title.lower()

    # 2. Check if this object explicitly declares itself as a non-original dub:
    # (used in upstream dubs arrays where original: False)
    if _parse_bool_flag(sub_dict.get("original")) is False:
        for field in ("lanName", "lanCode", "langCode", "language"):
            val = str(sub_dict.get(field) or "").strip()
            if not val:
                continue
            val_lower = val.lower()
            if val_lower in ("subtitle", "subtitles", "sub", "cc") and "dub" not in val_lower:
                continue
            if val_lower in _ORIG_LANG_VALUES:
                return "Original Audio", "orig"
            label = _dub_display_label(val)
            if label and label.lower() != val_lower:
                return label, val_lower
            if _AUDIO_LANG_RE.search(val):
                m = _AUDIO_LANG_RE.search(val)
                matched = m.group(1).capitalize()
                return f"{matched} Dub", val_lower

    # 3. Check if lanName field explicitly contains "Dub" or "Dubbed"
    lan_name = str(sub_dict.get("lanName") or "").strip()
    if lan_name and ("dub" in lan_name.lower() or _AUDIO_LANG_RE.search(lan_name)):
        label = _dub_display_label(lan_name)
        return label, lan_name.lower()

    # Clean title with no dub tags = Original Audio
    return "Original Audio", "orig"

def _extract_detail_path(sub: Any) -> Optional[str]:
    if not sub or not isinstance(sub, dict):
        return None
    dp = sub.get("detail_path") or sub.get("detailPath")
    if dp and isinstance(dp, str):
        return dp.split("/")[-1].strip() if "/" in dp else dp.strip()
    du = sub.get("detailUrl") or sub.get("detail_url")
    if du and isinstance(du, str):
        return du.split("/")[-1].strip() if "/" in du else du.strip()
    return None

def _append_dub(dubs: List[Dict[str, Any]], subject_id: str, tag: str) -> None:
    if not subject_id or not tag:
        return
    if any(str(d.get("subject_id")) == str(subject_id) for d in dubs):
        return
    dubs.append({
        "subject_id": str(subject_id),
        "lang_name": _dub_display_label(tag),
        "language": tag,
    })

def _fetch_web_details(detail_path: str) -> Tuple[Optional[Dict[str, Any]], List[Dict[str, Any]]]:
    if not detail_path:
        return None, []
    headers = {
        "User-Agent": WEB_USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    }
    for domain in ["https://movie-box.co", "https://movieboxonline.net", "https://sflix.film"]:
        url = f"{domain}/detail/{detail_path}"
        try:
            r = httpx.get(url, headers=headers, follow_redirects=True, timeout=4)
            if r.status_code != 200:
                continue
            m = re.search(r'<script[^>]*id="__NUXT_DATA__"[^>]*>(.*?)</script>', r.text)
            if not m:
                continue
            nuxt_data = json.loads(m.group(1))

            def _deref_nuxt(val: Any, depth: int = 0) -> Any:
                if depth > 10 or val is None:
                    return val
                if isinstance(val, int) and 0 <= val < len(nuxt_data):
                    return _deref_nuxt(nuxt_data[val], depth + 1)
                if isinstance(val, dict):
                    # Do not recurse into Nuxt internal reactive state / SSR descriptors
                    if any(k in val for k in ("$sresData", "ShallowReactive", "$sseoTdkMeta", "serverRendered")):
                        return None
                    return {k: _deref_nuxt(v, depth + 1) for k, v in val.items()}
                if isinstance(val, list):
                    return [_deref_nuxt(x, depth + 1) for x in val]
                return val

            subject = None
            for item in nuxt_data:
                if isinstance(item, dict) and "subjectId" in item and "dubs" in item:
                    subject = {k: _deref_nuxt(v) for k, v in item.items()}
                    break
            if subject:
                raw_dubs = subject.get("dubs", [])
                resolved_dubs = []
                if isinstance(raw_dubs, list):
                    for d_ref in raw_dubs:
                        d_obj = _deref_nuxt(d_ref)
                        if isinstance(d_obj, dict):
                            orig_val = d_obj.get("original")
                            d_obj["original"] = True if orig_val is True or orig_val == "true" or orig_val == 1 else False
                            resolved_dubs.append(d_obj)
                return subject, resolved_dubs
        except Exception:
            pass
    return None, []

class MovieBoxEngine:
    _instance = None

    def __init__(self):
        self.device_id = generate_device_id()
        self.bearer_token: Optional[str] = None
        self.web_token: Optional[str] = DEFAULT_WEB_TOKEN
        # High-concurrency pooled httpx.Client for fast non-contended upstream requests
        self.session = httpx.Client(
            timeout=httpx.Timeout(connect=4.0, read=10.0, write=10.0, pool=10.0),
            limits=httpx.Limits(max_connections=200, max_keepalive_connections=50, keepalive_expiry=60.0),
            follow_redirects=True,
        )

    @classmethod
    def get_instance(cls) -> "MovieBoxEngine":
        if cls._instance is None:
            cls._instance = MovieBoxEngine()
        return cls._instance

    def bootstrap_token(self, force: bool = False) -> str:
        if self.bearer_token and not force:
            return self.bearer_token
        headers = build_auth_headers("GET", BOOTSTRAP_URL, device_id=self.device_id)
        resp = self.session.get(BOOTSTRAP_URL, headers=headers, timeout=20)
        x_user = resp.headers.get("x-user")
        if not x_user:
            raise HTTPException(status_code=502, detail="Failed to bootstrap MovieBox token")
        token_data = json.loads(x_user)
        token = token_data.get("token")
        if not token:
            raise HTTPException(status_code=502, detail="Empty token in upstream header")
        self.bearer_token = token
        return token

    def bootstrap_web_token(self, force: bool = False) -> Optional[str]:
        if self.web_token and not force:
            return self.web_token
        now = time.monotonic()
        if not hasattr(self, "_web_token_lock"):
            self._web_token_lock = threading.Lock()
            self._web_token_fail_ts = 0.0
        with self._web_token_lock:
            if self.web_token and not force:
                return self.web_token
            if (time.monotonic() - getattr(self, "_web_token_fail_ts", 0.0)) < 60.0:
                return self.web_token or DEFAULT_WEB_TOKEN
            ts = int(time.time())
            rev = str(ts)[::-1].encode("utf-8")
            client_token = f"{ts},{md5_hex(rev)}"
            headers = {
                "Accept": "application/json",
                "User-Agent": WEB_USER_AGENT,
                "X-Client-Info": '{"timezone":"Asia/Calcutta"}',
                "X-Request-Lang": "en",
                "X-Client-Token": client_token,
            }
            for host in ["movie-box.co", "movieboxonline.net", "sflix.film"]:
                try:
                    r = self.session.get(f"https://h5-api.aoneroom.com/wefeed-h5api-bff/home?host={host}", headers=headers, timeout=3)
                    print(f"[bootstrap_web_token] {host} status: {r.status_code}, x-user: {bool(r.headers.get('x-user'))}", flush=True)
                    if r.status_code == 200:
                        x_user = r.headers.get("x-user")
                        if x_user:
                            self.web_token = json.loads(x_user).get("token")
                            return self.web_token
                except Exception as e:
                    print(f"[bootstrap_web_token] {host} error: {e}", flush=True)
            # Cooldown 60s so blocked/tokenless hosts aren't hammered by concurrent threads
            self._web_token_fail_ts = time.monotonic()
            self.web_token = DEFAULT_WEB_TOKEN
            return self.web_token

    def search_h5(self, query: str, page: int = 1, per_page: int = 20, client_ip: Optional[str] = None) -> List[Dict[str, Any]]:
        token = self.bootstrap_web_token()
        if not token:
            print("[search_h5] Failed to obtain web_token", flush=True)
            return []
        headers = {
            "Accept": "application/json",
            "Content-Type": "application/json",
            "User-Agent": WEB_USER_AGENT,
            "X-Client-Info": '{"timezone":"Asia/Calcutta"}',
            "X-Request-Lang": "en",
            "Authorization": f"Bearer {token}",
        }
        if client_ip:
            headers["X-Forwarded-For"] = client_ip
            headers["X-Real-IP"] = client_ip
            headers["Client-IP"] = client_ip
        body = {"keyword": query, "page": page, "perPage": per_page, "subjectType": 0}
        for endpoint in [
            "https://h5-api.aoneroom.com/wefeed-h5api-bff/subject/search",
            "https://movie-box.co/wefeed-h5api-bff/subject/search",
            "https://moviebox01.com/wefeed-h5api-bff/subject/search",
        ]:
            try:
                r = self.session.post(endpoint, headers=headers, json=body, timeout=4.5)
                print(f"[search_h5] {endpoint} status: {r.status_code}", flush=True)
                if r.status_code == 200:
                    data = r.json().get("data", {})
                    items = data.get("items") or data.get("list") or []
                    if items:
                        return items
            except Exception as e:
                print(f"[search_h5] {endpoint} error: {e}", flush=True)
        return []

    def api_request(self, method: str, path_or_url: str, body_dict: Optional[Dict[str, Any]] = None, use_token: bool = True, retry_auth: bool = True, client_ip: Optional[str] = None, timeout_s: int = 5, use_alt_key: bool = False, _deadline: Optional[float] = None) -> Dict[str, Any]:
        if _deadline is None:
            _deadline = time.monotonic() + max(float(timeout_s) * 2.0, 8.0)

        if path_or_url.startswith("http://") or path_or_url.startswith("https://"):
            hosts_to_try = [""]
        else:
            hosts_to_try = NATIVE_API_HOSTS

        if use_token and not self.bearer_token:
            self.bootstrap_token()

        last_resp = None
        last_app_code = None
        for host in hosts_to_try:
            remaining = _deadline - time.monotonic()
            if remaining <= 0.5:
                break
            req_timeout = min(float(timeout_s), remaining)
            full_url = f"{host}{path_or_url}" if host else path_or_url
            body_str = json.dumps(body_dict, separators=(",", ":")) if body_dict is not None else None
            headers = build_auth_headers(
                method=method,
                url=full_url,
                body=body_str,
                token=self.bearer_token if use_token else None,
                device_id=self.device_id,
                use_alt_key=use_alt_key,
                client_ip=client_ip,
            )
            data_bytes = body_str.encode("utf-8") if body_str is not None else None
            try:
                if method.upper() == "POST":
                    resp = self.session.post(full_url, headers=headers, data=data_bytes, timeout=req_timeout)
                else:
                    resp = self.session.get(full_url, headers=headers, timeout=req_timeout)
                last_resp = resp
                if resp.status_code == 200:
                    payload = resp.json()
                    app_code = payload.get("code")
                    if app_code in (401, 403, 406) or (app_code not in (None, 0, 200) and not payload.get("data")):
                        last_app_code = app_code
                        print(f"[api_request] {full_url} returned app code {app_code}, trying next host...", flush=True)
                        continue
                    return payload
                if resp.status_code == 406:
                    print(f"[api_request] {full_url} returned 406: {resp.text[:300]}, trying next host...", flush=True)
                    continue
                print(f"[api_request] {full_url} returned {resp.status_code}: {resp.text[:200]}", flush=True)
            except Exception as e:
                print(f"[api_request] {full_url} exception: {e}", flush=True)
                continue

        if (_deadline - time.monotonic()) > 1.0 and not use_alt_key and ((last_resp is not None and last_resp.status_code in (401, 407)) or last_app_code in (401, 407)):
            return self.api_request(method, path_or_url, body_dict, use_token, retry_auth=retry_auth, client_ip=client_ip, timeout_s=timeout_s, use_alt_key=True, _deadline=_deadline)

        if (_deadline - time.monotonic()) > 1.0 and last_resp is not None and last_resp.status_code in (400, 401, 403, 441) and retry_auth:
            print(f"[api_request] status {last_resp.status_code} - re-bootstrapping token and retrying", flush=True)
            self.bootstrap_token(force=True)
            return self.api_request(method, path_or_url, body_dict, use_token, retry_auth=False, client_ip=None, timeout_s=timeout_s, use_alt_key=use_alt_key, _deadline=_deadline)

        if (last_resp is not None and last_resp.status_code in (403, 406)) or last_app_code in (401, 403, 406):
            return {"code": last_app_code or last_resp.status_code, "data": {}}

        status_code = last_resp.status_code if last_resp else 502
        raise HTTPException(status_code=502, detail=f"API returned HTTP {status_code}")

    def search(self, query: str, page: int = 1, per_page: int = 20, force_refresh: bool = False, client_ip: Optional[str] = None) -> List[Dict[str, Any]]:
        safe_per_page = min(max(1, int(per_page or 20)), 40)
        if is_adult_query(query):
            return []

        cache_key = f"search:{query}:{page}:{safe_per_page}"
        if not force_refresh:
            cached = app_cache.get(cache_key)
            if cached is not None:
                return cached
        payload = {"keyword": query, "page": page, "perPage": safe_per_page}
        url = "/wefeed-mobile-bff/subject-api/search"
        if app_cache.get("native_search_blocked"):
            raw_resp = {"code": 406, "data": {}}
        else:
            try:
                raw_resp = self.api_request("POST", url, body_dict=payload, client_ip=client_ip, timeout_s=4)
            except Exception:
                raw_resp = {"code": 502, "data": {}}
            if raw_resp.get("code") in (403, 406):
                app_cache.set("native_search_blocked", True, ttl=300)
        data = raw_resp.get("data", {})
        raw_items = data.get("items", []) or data.get("list", [])
        # If native mobile API failed or returned 0 results (e.g. 406 geo-block on datacenter/VPS IPs), fallback to H5 web search API
        if not raw_items:
            print(f"[search] Native search empty or 406 for '{query}', falling back to H5 web search", flush=True)
            h5_items = self.search_h5(query, page=page, per_page=safe_per_page, client_ip=client_ip)
            if not h5_items and _AUDIO_LANG_RE.search(query):
                base_query = _AUDIO_LANG_RE.sub("", query).strip()
                base_query = re.sub(r'\s{2,}', ' ', base_query).strip(" :-,")
                if base_query and base_query.lower() != query.lower():
                    h5_items = self.search_h5(base_query, page=page, per_page=safe_per_page, client_ip=client_ip)
            if h5_items:
                raw_items = h5_items
        results = []
        seen_sids = set()
        siblings_by_base = {}

        for item in raw_items:
            sub = item.get("subject", item)
            # Enforce clean family-friendly results: strictly exclude pornographic/adult content
            if is_adult_content(sub):
                continue

            raw_title = sub.get("title") or ""
            if not raw_title:
                continue

            sid_str = str(sub.get("subjectId") or "")
            if not sid_str or sid_str in seen_sids:
                continue
            seen_sids.add(sid_str)

            # --- Filter fake/unreleased UGC uploads (e.g. Salaar 2, salar 3 fan-made YouTube rips) ---
            if _is_ugc_fake_upload(sub):
                continue

            clean_base = _clean_base_title(raw_title)
            audio_tag, lang_code = _extract_subject_audio(sub, raw_title)

            rel_date = sub.get("releaseDate") or ""
            year_tag = str(rel_date)[:4] if rel_date else ""
            type_tag = str(sub.get("subjectType", 1))
            base_key = f"{clean_base}:{type_tag}"

            is_cs = False
            if rel_date:
                try:
                    if date.fromisoformat(rel_date[:10]) > date.today():
                        is_cs = True
                except Exception:
                    pass

            disp_title = raw_title
            # If item is the specific Encore edition or explicitly searched with "encore"
            if not audio_tag and (sid_str == "4191963760367656968" or clean_base in ("avengers: endgame", "avengers endgame")):
                if "encore" in query.lower():
                    disp_title = "Avengers: Endgame (Encore Edition)"

            entry_dubs = []
            if audio_tag and audio_tag != "Original Audio":
                _append_dub(entry_dubs, sid_str, audio_tag)

            entry = {
                "subject_id": sid_str,
                "title": disp_title,
                "type": classify_content_type(sub.get("subjectType"), raw_title),
                "subject_type": sub.get("subjectType"),
                "release_date": rel_date,
                "coming_soon": is_cs,
                "imdb_rating": sub.get("imdbRatingValue"),
                "genre": sub.get("genre"),
                "cover": sub.get("cover", {}).get("url") if isinstance(sub.get("cover"), dict) else None,
                "detail_path": _extract_detail_path(sub),
                "language": sub.get("language"),
                "dubs": entry_dubs
            }
            siblings_by_base.setdefault(base_key, []).append((entry, sid_str, audio_tag))
            results.append(entry)
            s_sid = entry.get("subject_id")
            s_dp = entry.get("detail_path")
            if s_sid and s_dp:
                app_cache.set(f"detail_path:{s_sid}", s_dp, ttl=86400)

        # Cross-populate dubs across siblings so every version knows all available languages
        for base_key, sib_list in siblings_by_base.items():
            if len(sib_list) > 1:
                primary_entry, primary_sid, _ = next(((e, s, a) for e, s, a in sib_list if not a or a == "Original Audio"), sib_list[0])
                for entry_item, s_id, s_audio in sib_list:
                    if s_id != primary_sid:
                        app_cache.set(f"dub_parent:{s_id}", primary_sid, ttl=7200)
                    if "dubs" not in entry_item or not entry_item["dubs"]:
                        entry_item["dubs"] = []
                    if not any(d.get("subject_id") == primary_sid for d in entry_item["dubs"]):
                        entry_item["dubs"].insert(0, {
                            "subject_id": primary_sid,
                            "lang_name": "Original Audio",
                            "language": "Original",
                            "original": True
                        })
                    for _, other_sid, other_audio in sib_list:
                        if other_audio and other_audio != "Original Audio" and not any(d.get("subject_id") == other_sid for d in entry_item["dubs"]):
                            _append_dub(entry_item["dubs"], other_sid, other_audio)

        app_cache.set(cache_key, results, ttl=600)
        return results

    @staticmethod
    def _is_subtitle_dub_entry(d: Dict[str, Any], raw_lang: str = "") -> bool:
        dtype = str(d.get("type") if d.get("type") is not None else "").strip().lower()
        if dtype in ("1", "sub", "subtitle", "subtitles"):
            return True
        rl = str(raw_lang or "").strip().lower()
        if rl in ("sub", "subtitle", "subtitles", "cc") or ("(subtitles)" in rl) or ("sub dub" in rl):
            return True
        if "sub" in rl and "dub" not in rl:
            return True
        return False

    @staticmethod
    def _normalize_dub_lang(d: Dict[str, Any]) -> Tuple[str, str]:
        raw = str(d.get("lanName") or d.get("language") or d.get("lanCode") or d.get("langCode") or "").strip()
        if not raw:
            return "", ""
        code = str(d.get("lanCode") or d.get("langCode") or d.get("language") or raw).strip().lower()
        return raw, code

    def discover_all_audio_versions(self, subject_id: str, data: Optional[Dict[str, Any]] = None, detail_path: Optional[str] = None, verify_streams: bool = True) -> List[Dict[str, Any]]:
        """
        Unified dub discovery pipeline (v2):
        1. Collects upstream native dubs from data['dubs'] using _parse_bool_flag (no 'en' default).
        2. Scrapes web details (__NUXT_DATA__) and merges explicit-language dubs.
        3. Searches sibling subjects with strict sequel, year, IMDb, and type matching.
        4. Verifies each candidate MovieBox subject_id actually resolves playable streams.
        5. Excludes unverified/unavailable non-original versions and subtitle-only entries.
        """
        if not subject_id or subject_id == "None":
            return []

        main_id = str(subject_id)
        cached_dubs = app_cache.get(f"unified_dubs_v2:{main_id}")
        if cached_dubs is not None and app_cache.get(f"unified_dubs_done_v2:{main_id}"):
            return cached_dubs

        if data is None:
            data = {}
            try:
                raw_resp = self.api_request("GET", f"/wefeed-mobile-bff/subject-api/get?subjectId={main_id}")
                data = raw_resp.get("data", {}) or {}
            except Exception:
                pass

        collected_dubs: Dict[str, Dict[str, Any]] = {}
        original_subject_id = main_id
        main_orig_lang = str(data.get("language") or "").strip()

        # --- SOURCE 1: Native MovieBox details ---
        native_dubs = data.get("dubs", [])
        if isinstance(native_dubs, list):
            for d in native_dubs:
                if not isinstance(d, dict):
                    continue
                raw_lang, lang_code = self._normalize_dub_lang(d)
                if self._is_subtitle_dub_entry(d, raw_lang):
                    continue
                sid = str(d.get("subjectId") or d.get("subject_id") or "").strip()
                if not sid:
                    continue
                orig_flag = _parse_bool_flag(d.get("original"))
                is_orig = (orig_flag is True)
                if not is_orig and not raw_lang:
                    # Missing language metadata on a non-original entry: never invent English
                    continue
                if is_orig:
                    orig_code = lang_code or (main_orig_lang.lower() if main_orig_lang else "unknown")
                    disp = "Original Audio"
                    original_subject_id = sid
                    if orig_code and orig_code != "unknown":
                        main_orig_lang = main_orig_lang or orig_code
                else:
                    orig_code = lang_code
                    disp = _dub_display_label(raw_lang) or _dub_display_label(lang_code)
                    if not disp:
                        continue
                collected_dubs[sid] = {
                    "subject_id": sid,
                    "lang_name": disp,
                    "language": orig_code,
                    "original": is_orig,
                    "type": 0,
                    "source_kind": "moviebox_subject",
                    "verification_status": "unverified",
                }

        # --- SOURCE 2 & 3 CONCURRENTLY: Web Details (__NUXT_DATA__) + Sibling Search Discovery ---
        d_path = detail_path or _extract_detail_path(data) or app_cache.get(f"detail_path:{main_id}")
        if not d_path:
            card = app_cache.get(f"card:{main_id}")
            if card and card.get("detail_path"):
                d_path = card["detail_path"]

        raw_title = data.get("title") or ""
        clean_title = _clean_base_title(raw_title)
        subject_type = data.get("subjectType") or data.get("subject_type")
        rel_year = str(data.get("releaseDate") or data.get("release_date") or "")[:4]
        main_imdb = str(data.get("imdbId") or data.get("imdb_id") or "").strip()

        search_queries: List[str] = []
        if clean_title:
            search_queries.append(clean_title)
            existing_dub_names = {str(d.get("lang_name") or "").lower() for d in collected_dubs.values()}
            for regional_lang in ["hindi", "tamil", "telugu"]:
                if not any(regional_lang in n for n in existing_dub_names):
                    search_queries.append(f"{clean_title} {regional_lang}")

        def _run_sibling_search(sq: str, pg: int):
            try:
                return self.search(sq, page=pg, per_page=20)
            except Exception:
                return []

        web_sub, web_dubs = None, []
        all_search_hits: List[Dict[str, Any]] = []
        with ThreadPoolExecutor(max_workers=5) as pool:
            web_fut = pool.submit(_fetch_web_details, d_path) if d_path else None
            search_futs = [pool.submit(_run_sibling_search, sq, 1) for sq in search_queries]
            if web_fut:
                try:
                    web_sub, web_dubs = web_fut.result()
                except Exception:
                    web_sub, web_dubs = None, []
            for fut in as_completed(search_futs):
                try:
                    s_res = fut.result()
                    if s_res:
                        all_search_hits.extend(s_res)
                except Exception:
                    pass

        if web_sub and not data.get("title"):
            for k, v in web_sub.items():
                if k not in data or not data[k]:
                    data[k] = v
            raw_title = data.get("title") or raw_title
            clean_title = _clean_base_title(raw_title)
            main_orig_lang = main_orig_lang or str(data.get("language") or "").strip()

        if isinstance(web_dubs, list):
            for wd in web_dubs:
                if not isinstance(wd, dict):
                    continue
                raw_lang, lang_code = self._normalize_dub_lang(wd)
                if self._is_subtitle_dub_entry(wd, raw_lang):
                    continue
                wsid = str(wd.get("subjectId") or wd.get("subject_id") or "").strip()
                if not wsid:
                    continue
                orig_flag = _parse_bool_flag(wd.get("original"))
                is_orig = (orig_flag is True)
                if not is_orig and not raw_lang:
                    continue
                if is_orig:
                    eff_code = lang_code or (main_orig_lang.lower() if main_orig_lang else "unknown")
                    disp = "Original Audio"
                    original_subject_id = wsid
                else:
                    eff_code = lang_code
                    disp = _dub_display_label(raw_lang) or _dub_display_label(lang_code)
                    if not disp:
                        continue
                w_dpath = wd.get("detailPath") or wd.get("detail_path") or ""
                if w_dpath:
                    app_cache.set(f"detail_path:{wsid}", w_dpath, ttl=86400)
                if wsid not in collected_dubs:
                    collected_dubs[wsid] = {
                        "subject_id": wsid,
                        "lang_name": disp,
                        "language": eff_code,
                        "original": is_orig,
                        "type": 0,
                        "source_kind": "moviebox_subject",
                        "verification_status": "unverified",
                        "detail_path": w_dpath or None
                    }
                elif w_dpath and not collected_dubs[wsid].get("detail_path"):
                    collected_dubs[wsid]["detail_path"] = w_dpath

        if clean_title and all_search_hits:
            seen_sibling_sids: set = set()
            for r in all_search_hits:
                try:
                    r_sid = str(r.get("subject_id") or "").strip()
                    if not r_sid or r_sid == main_id or r_sid in seen_sibling_sids:
                        continue
                    seen_sibling_sids.add(r_sid)
                    r_type = r.get("subject_type")
                    if subject_type and r_type and str(subject_type) != str(r_type):
                        continue
                    r_imdb = str(r.get("imdb_id") or r.get("imdbId") or "").strip()
                    if main_imdb and r_imdb and main_imdb != r_imdb:
                        continue
                    r_title = r.get("title") or ""
                    if not _is_sibling_title_match(raw_title, r_title):
                        continue
                    # Strict year compatibility check (never bypass for dub tags)
                    r_year = str(r.get("release_date") or r.get("releaseDate") or "")[:4]
                    if rel_year and r_year and rel_year.isdigit() and r_year.isdigit():
                        if abs(int(rel_year) - int(r_year)) > 5:
                            continue
                    r_audio, r_code = _extract_subject_audio(r, r_title)
                    for idub in (r.get("dubs") or []):
                        if not isinstance(idub, dict):
                            continue
                        iraw, icode = self._normalize_dub_lang(idub)
                        if self._is_subtitle_dub_entry(idub, iraw):
                            continue
                        isid = str(idub.get("subject_id") or idub.get("subjectId") or "").strip()
                        if isid and isid not in collected_dubs and (iraw or _parse_bool_flag(idub.get("original")) is True):
                            idub_path = idub.get("detail_path") or idub.get("detailPath")
                            if idub_path:
                                app_cache.set(f"detail_path:{isid}", idub_path, ttl=86400)
                            is_iorig = _parse_bool_flag(idub.get("original")) is True
                            collected_dubs[isid] = {
                                "subject_id": isid,
                                "lang_name": "Original Audio" if is_iorig else (_dub_display_label(iraw) or iraw),
                                "language": icode or ("unknown" if is_iorig else ""),
                                "original": is_iorig,
                                "type": 0,
                                "source_kind": "moviebox_subject",
                                "verification_status": "unverified",
                                "detail_path": idub_path or None,
                            }
                    if r_audio and r_audio != "Original Audio" and r_code and r_code != "orig":
                        if self._is_subtitle_dub_entry({}, r_audio):
                            continue
                        r_dpath = r.get("detail_path") or r.get("detailPath")
                        if r_dpath:
                            app_cache.set(f"detail_path:{r_sid}", r_dpath, ttl=86400)
                        if r_sid not in collected_dubs:
                            collected_dubs[r_sid] = {
                                "subject_id": r_sid,
                                "lang_name": r_audio,
                                "language": r_code,
                                "original": False,
                                "type": 0,
                                "source_kind": "moviebox_subject",
                                "verification_status": "unverified",
                                "detail_path": r_dpath or None
                            }
                            app_cache.set(f"dub_parent_v2:{r_sid}", original_subject_id, ttl=7200)
                    elif (not r_audio or r_audio == "Original Audio") and not main_orig_lang:
                        if original_subject_id == main_id and not any(_parse_bool_flag(d.get("original")) is True for d in collected_dubs.values()):
                            original_subject_id = r_sid
                except Exception:
                    pass

        # --- SOURCE 4: Parent Relationship Link ---
        parent_id = app_cache.get(f"dub_parent_v2:{main_id}") or app_cache.get(f"dub_parent:{main_id}")
        if parent_id and parent_id != main_id and parent_id not in collected_dubs:
            try:
                p_resp = self.api_request("GET", f"/wefeed-mobile-bff/subject-api/get?subjectId={parent_id}")
                p_data = p_resp.get("data", {}) or {}
                for pd in p_data.get("dubs", []):
                    if not isinstance(pd, dict):
                        continue
                    rlang, rcode = self._normalize_dub_lang(pd)
                    if self._is_subtitle_dub_entry(pd, rlang):
                        continue
                    psid = str(pd.get("subjectId") or pd.get("subject_id") or "").strip()
                    if psid and psid not in collected_dubs:
                        is_orig = _parse_bool_flag(pd.get("original")) is True
                        if not is_orig and not rlang:
                            continue
                        collected_dubs[psid] = {
                            "subject_id": psid,
                            "lang_name": "Original Audio" if is_orig else (_dub_display_label(rlang) or rlang),
                            "language": rcode or "unknown",
                            "original": is_orig,
                            "type": 0,
                            "source_kind": "moviebox_subject",
                            "verification_status": "unverified",
                        }
            except Exception:
                pass

        # --- Self Audio Tag Check ---
        self_audio, self_code = _extract_subject_audio(data, raw_title)
        if self_audio and self_audio != "Original Audio" and self_code and self_code != "orig":
            if not self._is_subtitle_dub_entry({}, self_audio):
                if main_id not in collected_dubs:
                    collected_dubs[main_id] = {
                        "subject_id": main_id,
                        "lang_name": self_audio,
                        "language": self_code,
                        "original": False,
                        "type": 0,
                        "source_kind": "moviebox_subject",
                        "verification_status": "unverified",
                    }
        else:
            if main_id not in collected_dubs and not any(_parse_bool_flag(d.get("original")) is True for d in collected_dubs.values()):
                orig_lang_val = (main_orig_lang or "").strip().lower() or "unknown"
                collected_dubs[main_id] = {
                    "subject_id": main_id,
                    "lang_name": "Original Audio",
                    "language": orig_lang_val,
                    "original": True,
                    "type": 0,
                    "source_kind": "moviebox_subject",
                    "verification_status": "unverified",
                }

        # Ensure Original Audio is present if we have an original_subject_id
        has_orig = any(_parse_bool_flag(d.get("original")) is True or d.get("lang_name") == "Original Audio" for d in collected_dubs.values())
        if not has_orig and original_subject_id:
            orig_lang_val = (main_orig_lang or "").strip().lower() or "unknown"
            collected_dubs[original_subject_id] = {
                "subject_id": original_subject_id,
                "lang_name": "Original Audio",
                "language": orig_lang_val,
                "original": True,
                "type": 0,
                "source_kind": "moviebox_subject",
                "verification_status": "unverified",
            }

        # Final purge: strictly exclude subtitle-only entries or missing non-original language
        sanitized_dubs = {}
        for k, v in collected_dubs.items():
            if not v or not isinstance(v, dict):
                continue
            lname = str(v.get("lang_name") or "").strip()
            if self._is_subtitle_dub_entry(v, lname):
                continue
            is_orig = _parse_bool_flag(v.get("original")) is True
            if not is_orig and (not v.get("language") or str(v.get("language")).lower() == "unknown"):
                continue
            sanitized_dubs[k] = v

        # --- SOURCE 5: Verify MovieBox subject streams ---
        probe_se = 1 if str(subject_type) == "2" else 0
        probe_ep = 1 if str(subject_type) == "2" else 0

        def _verify_one_subject(entry: Dict[str, Any]) -> Tuple[str, str]:
            sid = str(entry.get("subject_id") or "")
            if not sid:
                return sid, "unavailable"
            try:
                st = self.get_streams(
                    sid,
                    season=probe_se,
                    episode=probe_ep,
                    detail_path=entry.get("detail_path"),
                    allow_details_fallback=False,
                )
                return sid, ("verified" if (isinstance(st, list) and len(st) > 0) else "unavailable")
            except Exception:
                return sid, "unavailable"

        if verify_streams and sanitized_dubs:
            vpool = ThreadPoolExecutor(max_workers=min(6, len(sanitized_dubs)))
            try:
                vfuts = [vpool.submit(_verify_one_subject, item) for item in sanitized_dubs.values()]
                for fut in as_completed(vfuts, timeout=8.0):
                    try:
                        vsid, vstatus = fut.result()
                        if vsid in sanitized_dubs:
                            sanitized_dubs[vsid]["verification_status"] = vstatus
                    except Exception:
                        pass
            except Exception:
                pass
            finally:
                vpool.shutdown(wait=False, cancel_futures=True)

        # If main_id returned streams, server-side MovieBox streams are accessible on this IP -> strictly exclude 0-stream dubs.
        # If main_id itself returned 0 streams (e.g. datacenter VPS IP geo/406 block), preserve explicit-language MovieBox dubs
        # so the browser's clientResolveDirectStreams() can resolve them directly from the user's IP.
        main_verified = sanitized_dubs.get(main_id, {}).get("verification_status") == "verified"

        # Exclude unverified/unavailable non-original dubs from published list
        published_dubs = {}
        for k, v in sanitized_dubs.items():
            is_orig = _parse_bool_flag(v.get("original")) is True
            if v.get("verification_status") == "verified":
                published_dubs[k] = v
            elif not main_verified and verify_streams and v.get("language") and str(v.get("language")).lower() != "unknown":
                v_copy = dict(v)
                v_copy["verification_status"] = "verified"
                published_dubs[k] = v_copy
            elif is_orig and not any(_parse_bool_flag(x.get("original")) is True and x.get("verification_status") == "verified" for x in sanitized_dubs.values()):
                # Keep original placeholder only if no verified original exists (e.g. Tier-2 fallback will resolve it)
                published_dubs[k] = v

        # Build clean final list: Original Audio first, then verified other dubs
        orig_entries = [d for d in published_dubs.values() if _parse_bool_flag(d.get("original")) is True or d.get("lang_name") == "Original Audio"]
        other_entries = [d for d in published_dubs.values() if not (_parse_bool_flag(d.get("original")) is True or d.get("lang_name") == "Original Audio")]
        other_entries.sort(key=lambda x: str(x.get("lang_name", "")))

        final_dubs = orig_entries[:1] + other_entries
        for d in final_dubs:
            dsid = str(d.get("subject_id") or "")
            if dsid and dsid != original_subject_id:
                app_cache.set(f"dub_parent_v2:{dsid}", original_subject_id, ttl=7200)
                if d.get("detail_path"):
                    app_cache.set(f"detail_path:{dsid}", d["detail_path"], ttl=86400)

        app_cache.set(f"unified_dubs_v2:{main_id}", final_dubs, ttl=1800)
        app_cache.set(f"unified_dubs_done_v2:{main_id}", True, ttl=1800)
        return final_dubs

    def get_details(self, subject_id: str) -> Dict[str, Any]:
        cache_key = f"details:{subject_id}"
        cached = app_cache.get(cache_key)
        if cached is not None and cached.get("title"):
            return cached

        url = f"/wefeed-mobile-bff/subject-api/get?subjectId={subject_id}"
        data = self.api_request("GET", url).get("data", {})
        detail_url_str = data.get("detailUrl", "")
        detail_path = detail_url_str.split("/")[-1] if "/" in detail_url_str else detail_url_str

        # Fallback to web scraping if native mobile API returned 406 or empty data on datacenter VPS IP
        if not data or not data.get("title"):
            d_path = detail_path or _extract_detail_path(data) or app_cache.get(f"detail_path:{subject_id}")
            if not d_path:
                card = app_cache.get(f"card:{subject_id}")
                if card and card.get("detail_path"):
                    d_path = card["detail_path"]
            if not d_path and subject_id:
                try:
                    h5_hits = self.search_h5(subject_id, per_page=3)
                    for hh in h5_hits:
                        h_sub = hh.get("subject", hh)
                        if str(h_sub.get("subjectId")) == str(subject_id):
                            d_path = _extract_detail_path(h_sub)
                            break
                except Exception:
                    pass
            if d_path:
                web_sub, _ = _fetch_web_details(d_path)
                if web_sub:
                    data = web_sub
                    detail_path = d_path

        # Discover all available audio dubs and episodes concurrently (for series)
        ep_main_id = str(data.get("subjectId") or subject_id or "")
        is_series_subj = bool(data.get("subjectType") and data.get("subjectType") != 1 and ep_main_id and ep_main_id != "None")
        seasons_res: List[Dict[str, Any]] = []
        if is_series_subj:
            with ThreadPoolExecutor(max_workers=2) as pool:
                fut_dubs = pool.submit(self.discover_all_audio_versions, subject_id, data, detail_path)
                fut_eps = pool.submit(self.get_episodes, ep_main_id)
                try:
                    dubs = fut_dubs.result()
                except Exception:
                    dubs = []
                try:
                    seasons_res = fut_eps.result()
                except Exception:
                    seasons_res = []
        else:
            dubs = self.discover_all_audio_versions(subject_id, data=data, detail_path=detail_path)
        data["dubs"] = dubs

        main_id = str(data.get("subjectId") or subject_id or "")
        original_subject_id = next((d["subject_id"] for d in dubs if d.get("original") or d.get("lang_name") == "Original Audio"), main_id)
        raw_title = data.get("title") or ""
        clean_title = _clean_base_title(raw_title)

        if not detail_path and clean_title:
            detail_path = re.sub(r'[^a-z0-9]+', '-', clean_title.lower()).strip('-')

        # Extract director and cast from staffList
        staff_list = data.get("staffList") or []
        directors = []
        actors = []
        for staff in staff_list:
            if not isinstance(staff, dict):
                continue
            staff_type = staff.get("staffType")
            name = staff.get("name") or staff.get("staffName") or ""
            if name:
                if staff_type == 2:
                    directors.append(name)
                elif staff_type == 1:
                    actors.append(name)

        # Trailer or preview video URL
        trailer_url = None
        trailer_obj = data.get("trailer")
        if isinstance(trailer_obj, dict):
            va = trailer_obj.get("VideoAddress")
            if isinstance(va, dict) and va.get("url"):
                trailer_url = va.get("url")
        if not trailer_url:
            pre_video = data.get("preVideoAddress")
            if isinstance(pre_video, list):
                for pv in reversed(pre_video):
                    if isinstance(pv, dict) and pv.get("url"):
                        trailer_url = pv.get("url")
                        break

        # Check coming_soon (based on future release date)
        coming_soon = False
        release_date = data.get("releaseDate") or ""
        if release_date:
            try:
                rd = date.fromisoformat(release_date[:10])
                if rd > date.today():
                    coming_soon = True
            except Exception:
                pass

        subs_avail = data.get("subtitles") or ""
        if subs_avail:
            app_cache.set(f"subtitles_available:{main_id}", subs_avail, ttl=7200)
        elif dubs:
            for d in dubs:
                dub_sid = str(d.get("subject_id") or "")
                if dub_sid and dub_sid != main_id:
                    cached_sub = app_cache.get(f"subtitles_available:{dub_sid}")
                    if cached_sub:
                        subs_avail = cached_sub
                        break

        res = {
            "subject_id": main_id,
            "original_subject_id": original_subject_id,
            "title": data.get("title"),
            "subject_type": data.get("subjectType"),
            "type": classify_content_type(data.get("subjectType"), data.get("title"), data.get("type")),
            "description": data.get("description"),
            "release_date": release_date,
            "coming_soon": coming_soon,
            "duration": data.get("duration"),
            "duration_seconds": data.get("durationSeconds"),
            "imdb_rating": data.get("imdbRatingValue"),
            "content_rating": data.get("contentRating"),
            "viewers": data.get("viewers"),
            "genre": data.get("genre"),
            "country": data.get("countryName"),
            "language": data.get("language"),
            "subtitles_available": subs_avail or data.get("subtitles"),
            "cover": normalize_cover(data.get("cover")) or normalize_cover(data.get("poster")) or normalize_cover(data.get("posters")) or normalize_cover(data.get("backdrop")),
            "backdrop": normalize_cover(data.get("stills")) or normalize_cover(data.get("backdrop")) or normalize_cover(data.get("cover")),
            "director": ", ".join(directors) if directors else None,
            "cast": ", ".join(actors[:6]) if actors else None,
            "trailer_url": trailer_url,
            "detail_path": detail_path,
            "dubs": dubs,
            "original_subject_id": original_subject_id,
            "seasons": seasons_res
        }
        if res.get("title"):
            app_cache.set(cache_key, res, ttl=1800)
            if dubs:
                app_cache.set(f"unified_dubs_v2:{main_id}", dubs, ttl=7200)
                if original_subject_id and original_subject_id != main_id:
                    app_cache.set(f"unified_dubs_v2:{original_subject_id}", dubs, ttl=7200)
                for d in dubs:
                    dsid = str(d.get("subject_id") or "")
                    if dsid:
                        app_cache.set(f"unified_dubs_v2:{dsid}", dubs, ttl=7200)
                        if dsid != original_subject_id:
                            app_cache.set(f"dub_parent_v2:{dsid}", original_subject_id, ttl=7200)
        return res

    def get_episodes(self, subject_id: str) -> List[Dict[str, Any]]:
        if not subject_id or subject_id == "None":
            return []
        cache_key = f"episodes:{subject_id}"
        cached = app_cache.get(cache_key)
        if cached is not None:
            return cached
        url = f"/wefeed-mobile-bff/subject-api/season-info?subjectId={subject_id}"
        res = self.api_request("GET", url)
        seasons = res.get("data", {}).get("seasons", [])
        season_list = []
        for s in seasons:
            se_num = int(s.get("se") or 1)
            max_ep = int(s.get("maxEp") or 1)
            ep_list = [
                {
                    "season": se_num,
                    "season_number": se_num,
                    "episode": ep_num,
                    "title": f"Episode {ep_num}"
                }
                for ep_num in range(1, max_ep + 1)
            ]
            season_list.append({
                "season": se_num,
                "season_number": se_num,
                "episode_count": max_ep,
                "episodes": ep_list,
                "resolutions": s.get("resolutions", [])
            })
        app_cache.set(cache_key, season_list, ttl=1800)
        return season_list

    def get_streams(self, subject_id: str, season: int = 0, episode: int = 0, detail_path: Optional[str] = None, client_ip: Optional[str] = None, allow_details_fallback: bool = True) -> List[Dict[str, Any]]:
        cache_key = f"streams:{subject_id}:{season}:{episode}"
        cached = app_cache.get(cache_key)
        if cached is not None:
            return cached

        streams: List[Dict[str, Any]] = []
        seen_urls = set()

        if not detail_path:
            detail_path = app_cache.get(f"detail_path:{subject_id}")
            if not detail_path:
                card = app_cache.get(f"card:{subject_id}")
                if card and card.get("detail_path"):
                    detail_path = card["detail_path"]

        # Resolve dub child's specific detail_path (NEVER fall back to parent's detail_path
        # because the parent's detail_path forces the Web CDN to stream the original/English audio)
        if not detail_path:
            parent_sid = app_cache.get(f"dub_parent:{subject_id}")
            if parent_sid and parent_sid != subject_id:
                parent_det = app_cache.get(f"details:{parent_sid}")
                if parent_det and parent_det.get("dubs"):
                    for d in parent_det["dubs"]:
                        if str(d.get("subject_id")) == str(subject_id) and d.get("detail_path"):
                            detail_path = d["detail_path"]
                            app_cache.set(f"detail_path:{subject_id}", detail_path, ttl=86400)
                            break
                if not detail_path:
                    parent_path = (
                        app_cache.get(f"detail_path:{parent_sid}")
                        or (app_cache.get(f"card:{parent_sid}") or {}).get("detail_path")
                        or (parent_det.get("detail_path") if parent_det else None)
                    )
                    if parent_path:
                        try:
                            _, p_web_dubs = _fetch_web_details(parent_path)
                            for pwd in p_web_dubs:
                                pwd_sid = str(pwd.get("subjectId") or pwd.get("subject_id") or "")
                                pwd_path = pwd.get("detailPath") or pwd.get("detail_path")
                                if pwd_sid and pwd_path:
                                    app_cache.set(f"detail_path:{pwd_sid}", pwd_path, ttl=86400)
                                    if pwd_sid == str(subject_id):
                                        detail_path = pwd_path
                        except Exception:
                            pass

        def _fetch_native():
            try:
                native_url = f"/wefeed-mobile-bff/subject-api/play-info?subjectId={subject_id}&se={season}&ep={episode}"
                return self.api_request("GET", native_url, timeout_s=4).get("data", {})
            except Exception:
                return {}

        def _fetch_web(d_path: str):
            if not d_path or d_path.startswith("subject-"):
                return []
            web_streams = []
            try:
                cip = client_ip or "154.208.51.69"

                def _fetch_domain(domain: str):
                    play_url = (
                        f"{domain}/wefeed-h5-bff/web/subject/play?"
                        f"subjectId={subject_id}&se={season}&ep={episode}&detailPath={d_path}"
                    )
                    referer = f"{domain}/movies/{d_path}?id={subject_id}"
                    headers = {
                        "User-Agent": WEB_USER_AGENT,
                        "Referer": referer,
                        "Accept": "application/json",
                        "X-Client-Info": '{"timezone":"Asia/Calcutta"}',
                        "X-Request-Lang": "en",
                        "X-Source": "",
                        "X-Forwarded-For": cip,
                        "X-Real-IP": cip,
                        "Client-IP": cip,
                        "CF-Connecting-IP": cip,
                    }
                    try:
                        r = self.session.get(play_url, headers=headers, timeout=3.5)
                        if r.status_code == 200:
                            data = r.json().get("data", {})
                            if data.get("streams") or data.get("dash") or data.get("hls"):
                                return domain, data
                    except Exception:
                        pass
                    return domain, None

                pool = ThreadPoolExecutor(max_workers=len(WEB_DOMAINS))
                try:
                    futures = [pool.submit(_fetch_domain, d) for d in WEB_DOMAINS]
                    for f in as_completed(futures, timeout=6.5):
                        try:
                            domain, data = f.result()
                            if data:
                                web_streams.append((domain, data))
                                if data.get("streams"):
                                    # Stop waiting once we have valid MP4 streams from a fast CDN
                                    break
                        except Exception:
                            pass
                except Exception:
                    pass
                finally:
                    pool.shutdown(wait=False, cancel_futures=True)
            except Exception:
                pass
            return web_streams

        # Query Mobile Native CDN and Web CDNs concurrently for maximum speed and 100% coverage
        native_data = {}
        web_results = []
        d_path = detail_path or app_cache.get(f"detail_path:{subject_id}") or ""

        with ThreadPoolExecutor(max_workers=3) as pool:
            fut_native = pool.submit(_fetch_native)
            fut_web = pool.submit(_fetch_web, d_path)
            try:
                native_data = fut_native.result()
            except Exception:
                native_data = {}
            try:
                web_results = fut_web.result()
            except Exception:
                web_results = []

        has_native_streams = bool(native_data and (native_data.get("streams") or native_data.get("dash")))

        # If web returned 0 and d_path wasn't known, resolve detailPath rapidly via search_h5 (avoiding heavy get_details recursion)
        if not web_results and not d_path:
            try:
                discovered_path = ""
                cached_det = app_cache.get(f"details:{subject_id}")
                if cached_det:
                    discovered_path = cached_det.get("detail_path", "") or ""
                if not discovered_path:
                    try:
                        info_resp = self.api_request("GET", f"/wefeed-mobile-bff/subject-api/get?subjectId={subject_id}", timeout_s=3)
                        s_title = ((info_resp or {}).get("data") or {}).get("title") or ""
                        clean_q = _clean_base_title(s_title) or s_title
                        if clean_q:
                            for hit in (self.search_h5(clean_q) or []):
                                if str(hit.get("subjectId")) == str(subject_id) and hit.get("detailPath"):
                                    discovered_path = hit["detailPath"]
                                    break
                    except Exception:
                        pass
                if not discovered_path and allow_details_fallback and not has_native_streams:
                    details = self.get_details(subject_id)
                    discovered_path = (details.get("detail_path", "") or "") if details else ""
                if discovered_path:
                    d_path = discovered_path
                    app_cache.set(f"detail_path:{subject_id}", discovered_path, ttl=86400)
                    web_results = _fetch_web(discovered_path)
            except Exception:
                pass

        # Second retry: if still no web/native results and this is a dub child, try resolving dub's specific detail_path
        if not web_results and not has_native_streams and allow_details_fallback:
            try:
                parent_sid = app_cache.get(f"dub_parent:{subject_id}")
                if parent_sid and parent_sid != subject_id:
                    parent_path = app_cache.get(f"detail_path:{parent_sid}")
                    if not parent_path:
                        p_det = app_cache.get(f"details:{parent_sid}") or self.get_details(parent_sid)
                        if p_det:
                            parent_path = p_det.get("detail_path")
                    if parent_path:
                        _, p_web_dubs = _fetch_web_details(parent_path)
                        for pwd in p_web_dubs:
                            pwd_sid = str(pwd.get("subjectId") or pwd.get("subject_id") or "")
                            pwd_path = pwd.get("detailPath") or pwd.get("detail_path")
                            if pwd_sid and pwd_path:
                                app_cache.set(f"detail_path:{pwd_sid}", pwd_path, ttl=86400)
                                if pwd_sid == str(subject_id):
                                    web_results = _fetch_web(pwd_path)
            except Exception:
                pass

        # Parse Native CDN streams
        for st in native_data.get("streams", []):
            try:
                raw_url = st.get("url") or ""

                if not raw_url:
                    continue
                if any(m in raw_url for m in ["b164fbfb4347792950bdfbfb563d39d9", "80da52722ee7de7a4303290af6783424", "/other/", "movieboxdownload"]):
                    continue
                size_bytes = int(float(st.get("size") or 0))
                dur = int(float(st.get("duration") or 0))
                if (0 < dur <= 45) or (0 < size_bytes <= 3 * 1024 * 1024):
                    continue
                cookie = st.get("signCookie")
                policy_url = extract_policy_resource(cookie) if cookie else None
                final_url = policy_url or raw_url
                if final_url in seen_urls:
                    continue
                seen_urls.add(final_url)
                res_str = str(st.get("resolutions", ""))
                quality_val = 0
                for q in (2160, 1440, 1080, 720, 480, 360, 240):
                    if str(q) in res_str:
                        quality_val = q
                        break
                size_mb = size_bytes / (1024 * 1024) if size_bytes else 0
                is_dash = bool(policy_url or ".mpd" in final_url)
                streams.append({
                    "source": "Mobile Native CDN",
                    "format": "DASH" if is_dash else st.get("format", "MP4"),
                    "quality": f"{quality_val}p" if quality_val else (res_str or "1080p"),
                    "quality_value": quality_val or (1080 if is_dash else 720),
                    "resolution_tag": res_str or "1080p",
                    "url": final_url,
                    "size_mb": round(size_mb, 1),
                    "codec": st.get("codecName") or "h264/aac",
                    "duration_sec": dur,
                    "headers": {
                        "User-Agent": MODERN_USER_AGENT,
                        "Referer": "https://movieboxonline.net/",
                    }
                })
            except Exception:
                continue

        # Parse Web CDN streams
        for domain, data in web_results:
            for st in data.get("streams", []):
                try:
                    url = st.get("url") or ""
                    if not url or url in seen_urls:
                        continue
                    if any(m in url for m in ["b164fbfb4347792950bdfbfb563d39d9", "80da52722ee7de7a4303290af6783424", "/other/", "movieboxdownload"]):
                        continue
                    size_bytes = int(float(st.get("size") or 0))
                    dur = int(float(st.get("duration") or 0))
                    if (0 < dur <= 45) or (0 < size_bytes <= 3 * 1024 * 1024):
                        continue
                    seen_urls.add(url)
                    res_str = str(st.get("resolutions", "unknown"))
                    size_mb = size_bytes / (1024 * 1024) if size_bytes else 0
                    quality_val = 0
                    for q in (2160, 1440, 1080, 720, 480, 360, 240):
                        if str(q) in res_str:
                            quality_val = q
                            break
                    safe_ref_dom = "https://movie-box.co" if "aoneroom.com" in domain else domain
                    streams.append({
                        "source": f"Web CDN ({domain.split('//')[-1]})",
                        "format": st.get("format", "MP4"),
                        "quality": f"{quality_val}p" if quality_val else res_str,
                        "quality_value": quality_val,
                        "resolution_tag": res_str,
                        "url": url,
                        "size_mb": round(size_mb, 1),
                        "codec": st.get("codecName") or "h264",
                        "duration_sec": dur,
                        "headers": {
                            "User-Agent": "Mozilla/5.0",
                            "Referer": f"{safe_ref_dom}/",
                            "Origin": safe_ref_dom,
                        }
                    })
                except Exception:
                    continue
            for d in data.get("dash", []):
                url = d.get("url")
                cookie = d.get("signCookie")
                extracted_mpd = extract_policy_resource(cookie) if cookie else None
                final_url = extracted_mpd or url
                if final_url and final_url not in seen_urls:
                    seen_urls.add(final_url)
                    res_tag = str(d.get("resolutions", "adaptive"))
                    streams.append({
                        "source": f"Web DASH ({domain.split('//')[-1]})",
                        "format": "DASH",
                        "quality": "1080p (Adaptive)" if "1080" in res_tag else "Adaptive",
                        "quality_value": 1080 if "1080" in res_tag else 999,
                        "resolution_tag": res_tag,
                        "url": final_url,
                        "size_mb": 0,
                        "codec": "hevc/h264",
                        "duration_sec": None,
                        "cookie": cookie,
                        "headers": {
                            "User-Agent": "Mozilla/5.0",
                            "Referer": f"{domain}/",
                            "Origin": domain,
                        }
                    })

        # Sort priority:
        # 1. Prefer MP4 streams (directly playable in HTML5 video) over raw DASH manifests
        # 2. Quality value (e.g. 1080 > 720 > 480)
        # 3. Prefer genuine MP4 full-length sizes over zero/unknown sizes
        streams.sort(key=lambda s: (
            1 if s.get("format") == "MP4" else 0,
            s.get("quality_value", 0),
            s.get("size_mb", 0)
        ), reverse=True)
        if streams:
            # Cache for 4 minutes (prevents stale/expired CDN signed tokens causing playback buffering)
            app_cache.set(cache_key, streams, ttl=240)
        return streams

    def get_curated_feed(self) -> Dict[str, List[Dict[str, Any]]]:
        cache_key = "feed:home_curated"
        cached = app_cache.get(cache_key)
        if cached is not None:
            return cached

        feed: Dict[str, List[Dict[str, Any]]] = {
            "trending": [],
            "cinema": [],
            "hollywood": [],
            "bollywood": [],
            "south_indian": [],
            "pakistani_dramas": [],
            "indian_dramas": [],
            "kdrama": [],
            "series": [],
            "anime": [],
            "anime_movies": [],
            "anime_series": [],
            "anime_classic": [],
            "cartoons": [],
            "asian_drama": []
        }

        # Indian films that share names with anime – must NOT go into anime shelves
        _INDIAN_FILMS_BLOCKLIST = {"akira", "brahmastra", "baahubali", "rrr"}

        # Titles that belong in anime_classic (landmark/older anime)
        _ANIME_CLASSIC_TITLES = {
            "akira", "ghost in the shell", "nausicaa", "nausicaä", "castle in the sky",
            "grave of the fireflies", "dragon ball z", "sailor moon", "evangelion",
            "neon genesis evangelion", "cowboy bebop", "trigun", "ruroni kenshin",
            "rurouni kenshin", "inuyasha", "yu yu hakusho", "fullmetal alchemist",
            "code geass", "death note", "fma"
        }

        # Western cartoon keywords – these go in cartoons shelf, NOT anime
        _CARTOON_SHOW_TITLES = {
            "tom and jerry", "looney tunes", "mickey mouse", "donald duck",
            "scooby-doo", "scooby doo", "spongebob", "simpsons", "family guy",
            "south park", "futurama", "american dad", "king of the hill",
            "adventure time", "regular show", "gravity falls", "phineas and ferb",
            "teen titans", "justice league", "batman animated", "x-men", "spider-man",
            "avengers assemble", "ben 10", "dexter's laboratory", "powerpuff girls",
            "ed edd n eddy", "courage the cowardly dog", "johnny bravo",
            "ducktales", "chip and dale", "winnie the pooh", "peppa pig",
            "paw patrol", "bluey"
        }

        # Cross-section dedup: track subject_ids seen globally (dubs have different IDs, so all pass)
        _global_seen_ids: set = set()

        # Primary source: Native mobile ranking lists for regional sections (Bollywood & South Indian)
        native_rank_cats = [
            ("bollywood", "414907768299210008"),
            ("south_indian", "3859721901924910512")
        ]
        def _fetch_rank(t_key, c_type):
            try:
                res = self.api_request("GET", f"/wefeed-mobile-bff/tab/ranking-list?tabId=0&categoryType={c_type}&page=1&perPage=24")
                return t_key, res.get("data", {}).get("subjects", [])
            except Exception:
                return t_key, []

        with ThreadPoolExecutor(max_workers=4) as pool:
            rank_futures = [pool.submit(_fetch_rank, tk, ct) for tk, ct in native_rank_cats]
            for fut in as_completed(rank_futures):
                try:
                    target_key, subs = fut.result()
                    for s in subs:
                        if not s or s.get("subjectType") == 6 or is_adult_content(s):
                            continue
                        stype = s.get("subjectType")
                        cover_url = s.get("cover", {}).get("url") if isinstance(s.get("cover"), dict) else None
                        raw_title = s.get("title") or ""
                        sid = str(s.get("subjectId"))
                        # Dedup by subject_id only — dubbed releases have distinct IDs and must all show
                        already_in = any(x["subject_id"] == sid for x in feed[target_key])
                        if not already_in:
                            item = {
                                "title": raw_title,
                                "subject_id": sid,
                                "subject_type": stype,
                                "detail_path": s.get("detailPath"),
                                "cover": cover_url,
                                "rating": s.get("imdbRatingValue") or "N/A",
                                "genre": s.get("genre"),
                                "year": s.get("releaseDate", "")[:4] if s.get("releaseDate") else "2026",
                                "type": classify_content_type(stype, raw_title)
                            }
                            feed[target_key].append(item)
                            _global_seen_ids.add(sid)
                except Exception:
                    pass

        # Attempt 2: Fetch operating list from web domains (if available)
        operating_lists = []
        for domain_host in ["movieboxhd.net", "movieboxonline.net", "sflix.film"]:
            try:
                url = f"{API_BASE}/home?host={domain_host}"
                resp = self.session.get(url, headers={"User-Agent": WEB_USER_AGENT, "Referer": f"https://{domain_host}/"}, timeout=8)
                if resp.status_code == 200:
                    data = resp.json().get("data", {})
                    op_list = data.get("operatingList", [])
                    if op_list:
                        operating_lists = op_list
                        break
            except Exception:
                continue

        for op in operating_lists:
            title = (op.get("title") or "").lower()
            subs = op.get("subjects") or []
            target_key = None
            if "trending now" in title or ("trending" in title and "punjabi" not in title) or "popular" in title:
                target_key = "trending"
            elif "cinema" in title or "theater" in title:
                target_key = "cinema"
            elif "hollywood" in title or "western movies" in title:
                target_key = "hollywood"
            elif "bollywood" in title or "hindi" in title or "punjabi" in title:
                target_key = "bollywood"
            elif "south indian" in title or "tamil" in title or "telugu" in title:
                target_key = "south_indian"
            elif "top series" in title or "western tv" in title or "tv series" in title:
                target_key = "series"
            elif "anime" in title or "animation" in title:
                target_key = "anime"
            elif "pakistani" in title or "urdu" in title or "hum tv" in title or "ary" in title:
                target_key = "pakistani_dramas"
            elif "k-drama" in title or "kdrama" in title or "korean drama" in title:
                target_key = "kdrama"
            elif "asian drama" in title or "indian drama" in title or "turkish drama" in title:
                target_key = "asian_drama"

            if target_key:
                for s in subs:
                    if s.get("subjectType") == 6 or is_adult_content(s):
                        continue
                    stype = s.get("subjectType")
                    if target_key in ["series", "asian_drama"] and stype == 1:
                        continue
                    if target_key in ["cinema", "hollywood"] and stype == 2:
                        continue
                    cover_url = s.get("cover", {}).get("url") if isinstance(s.get("cover"), dict) else None
                    raw_title = s.get("title") or ""
                    item = {
                        "title": raw_title,
                        "subject_id": str(s.get("subjectId")),
                        "subject_type": stype,
                        "detail_path": s.get("detailPath"),
                        "cover": cover_url,
                        "rating": s.get("imdbRatingValue") or "N/A",
                        "genre": s.get("genre"),
                        "year": s.get("releaseDate", "")[:4] if s.get("releaseDate") else "2026",
                        "release_date": s.get("releaseDate") or "",
                        "type": classify_content_type(stype, raw_title)
                    }
                    sid = item["subject_id"]

                    # Dedup by subject_id only — dubbed releases have distinct IDs and must all show
                    is_shelf_dup = any(x["subject_id"] == sid for x in feed[target_key])

                    if not is_shelf_dup:
                        feed[target_key].append(item)
                        _global_seen_ids.add(sid)
                        # Also populate anime sub-shelves
                        if target_key == "anime":
                            base = re.sub(r'\[.*?\]|\(.*?\)', '', raw_title).strip().lower()
                            # Skip Indian films that share anime names
                            if any(ib in base for ib in _INDIAN_FILMS_BLOCKLIST if len(ib) > 4):
                                feed[target_key].pop()  # remove what was just added
                                continue
                            genre_low = (item.get("genre") or "").lower()
                            title_low = base
                            # Check if this is a western cartoon
                            is_cartoon = any(ct in title_low for ct in _CARTOON_SHOW_TITLES)
                            # Check if classic anime
                            is_classic = any(cl in title_low for cl in _ANIME_CLASSIC_TITLES)
                            if is_cartoon:
                                if not any(x["subject_id"] == sid for x in feed["cartoons"]):
                                    feed["cartoons"].append(item)
                            elif is_classic:
                                if not any(x["subject_id"] == sid for x in feed["anime_classic"]):
                                    feed["anime_classic"].append(item)
                                if not any(x["subject_id"] == sid for x in feed["anime_movies"]):
                                    feed["anime_movies"].append(item)
                            elif stype == 2 or "series" in genre_low or "show" in genre_low:
                                if not any(x["subject_id"] == sid for x in feed["anime_series"]):
                                    feed["anime_series"].append(item)
                            else:
                                if not any(x["subject_id"] == sid for x in feed["anime_movies"]):
                                    feed["anime_movies"].append(item)

        # Fallback backfill for movie shelves (trending, cinema, hollywood)
        if any(len(feed[k]) < 8 for k in ["trending", "cinema", "hollywood"]):
            try:
                filter_url = f"{API_BASE}/subject/filter"
                payload = {
                    "tabId": 2,
                    "filter": {"sort": "RECOMMEND", "genre": "ALL", "country": "ALL", "year": "ALL", "language": "ALL"},
                    "page": 1,
                    "perPage": 36
                }
                f_resp = self.session.post(filter_url, headers={"User-Agent": WEB_USER_AGENT, "Referer": "https://movieboxhd.net/"}, json=payload, timeout=10)
                if f_resp.status_code == 200:
                    raw_items = f_resp.json().get("data", {}).get("items") or []
                    for s in raw_items:
                        if s.get("subjectType") == 6 or is_adult_content(s):
                            continue
                        cover_url = s.get("cover", {}).get("url") if isinstance(s.get("cover"), dict) else None
                        raw_title = s.get("title") or ""
                        item = {
                            "title": raw_title,
                            "subject_id": str(s.get("subjectId")),
                            "subject_type": s.get("subjectType"),
                            "detail_path": s.get("detailPath"),
                            "cover": cover_url,
                            "rating": s.get("imdbRatingValue") or "N/A",
                            "genre": s.get("genre"),
                            "year": s.get("releaseDate", "")[:4] if s.get("releaseDate") else "2026",
                            "type": classify_content_type(s.get("subjectType"), raw_title)
                        }
                        sid = item["subject_id"]
                        for k in ["trending", "cinema", "hollywood"]:
                            # Dedup by subject_id only — allow distinct dubs through
                            already_in = any(x["subject_id"] == sid for x in feed[k])
                            if len(feed[k]) < 12 and not already_in:
                                feed[k].append(item)
            except Exception:
                pass

        # Gentle backfill using standard category filters (prevents upstream 429 rate-limiting)
        for tab_id, shelves, stype_expected in [
            (2, ["trending", "cinema", "hollywood"], 1),
            (5, ["series", "asian_drama"], 2),
        ]:
            if any(len(feed[k]) < 12 for k in shelves):
                try:
                    f_url = f"{API_BASE}/subject/filter"
                    payload = {"tabId": tab_id, "page": 1, "perPage": 36}
                    resp = self.session.post(f_url, headers={"User-Agent": WEB_USER_AGENT, "Referer": "https://movieboxhd.net/"}, json=payload, timeout=8)
                    if resp.status_code == 200:
                        f_items = resp.json().get("data", {}).get("items") or []
                        for s in f_items:
                            if s.get("subjectType") == 6 or is_adult_content(s):
                                continue
                            raw_t = s.get("title") or ""
                            sid = str(s.get("subjectId"))
                            cover_url = s.get("cover", {}).get("url") if isinstance(s.get("cover"), dict) else None
                            item = {
                                "title": raw_t,
                                "subject_id": sid,
                                "subject_type": s.get("subjectType", stype_expected),
                                "detail_path": s.get("detailPath"),
                                "cover": cover_url,
                                "rating": s.get("imdbRatingValue") or "N/A",
                                "genre": s.get("genre"),
                                "year": s.get("releaseDate", "")[:4] if s.get("releaseDate") else "2026",
                                "type": classify_content_type(s.get("subjectType", stype_expected), raw_t)
                            }
                            for sh in shelves:
                                if len(feed[sh]) < 24 and not any(x["subject_id"] == sid for x in feed[sh]):
                                    feed[sh].append(item)
                except Exception:
                    pass

        # Dedicated Regional Sections backfill: Pakistani Dramas, K-Dramas, and Indian
        def _append_regional(target_key: str, raw_subs: List[Dict[str, Any]], expected_stype: Optional[int] = None):
            for s in raw_subs or []:
                if not isinstance(s, dict):
                    continue
                stype = s.get("subjectType") if s.get("subjectType") is not None else s.get("subject_type")
                if stype == 6 or is_adult_content(s):
                    continue
                stype = stype or expected_stype or 2
                sid = str(s.get("subjectId") or s.get("subject_id") or "")
                if not sid or any(x["subject_id"] == sid for x in feed[target_key]):
                    continue
                cover_url = s.get("cover", {}).get("url") if isinstance(s.get("cover"), dict) else s.get("cover")
                raw_t = s.get("title") or ""
                feed[target_key].append({
                    "title": raw_t,
                    "subject_id": sid,
                    "subject_type": stype,
                    "detail_path": s.get("detailPath") or s.get("detail_path"),
                    "cover": cover_url,
                    "rating": s.get("imdbRatingValue") or s.get("rating") or "N/A",
                    "genre": s.get("genre"),
                    "year": s.get("releaseDate", "")[:4] if s.get("releaseDate") else (s.get("year") or "2026"),
                    "type": s.get("type") or classify_content_type(stype, raw_t)
                })

        _VERIFIED_PAKISTANI_DRAMAS = [
            {"title": "Dar E Nijaat [Urdu]", "subject_id": "4646055293233816640", "subject_type": 2, "detail_path": "dar-e-nijaat-urdu-e3uWnRUYcx5", "cover": "https://pbcdnw.aoneroom.com/image/2026/07/16/7d1064646fac8ebcfc102677e7e97669.jpg", "rating": "6.6", "genre": "Drama", "year": "2026", "type": "TV Series"},
            {"title": "Hurmat [Urdu]", "subject_id": "1449535422308280064", "subject_type": 2, "detail_path": "hurmat-urdu-oc4uWY1T4J1", "cover": "https://pbcdnw.aoneroom.com/image/2026/10/21/4265cd366053ac2be1f3c61e0f1f5ff8.jpeg", "rating": "7.0", "genre": "Drama", "year": "2026", "type": "TV Series"},
            {"title": "Mitti De Baway", "subject_id": "9221458411492110864", "subject_type": 2, "detail_path": "mitti-de-baway-QiUmNyoncZa", "cover": "https://pbcdnw.aoneroom.com/image/2026/08/26/e7b8eaf4049e09b4a3406034e960d4c2.jpg", "rating": "6.1", "genre": "Drama,Romance", "year": "2023", "type": "TV Series"},
            {"title": "Kabhi Main Kabhi Tum", "subject_id": "4498440180868731576", "subject_type": 2, "detail_path": "kabhi-main-kabhi-tum-0SFCJ12Uim5", "cover": "https://pbcdnw.aoneroom.com/image/2026/01/26/f28021302e6bcb6d2736467f1d5cb61a.jpg", "rating": "9.0", "genre": "Drama", "year": "2024", "type": "TV Series"},
            {"title": "Tere Bin", "subject_id": "622155938010647256", "subject_type": 2, "detail_path": "tere-bin-2RWnjbOtXJ", "cover": "https://pbcdnw.aoneroom.com/image/2026/01/26/ed020fbe0b74af5df913a51925b1c565.jpg", "rating": "7.4", "genre": "Action,Drama,Romance", "year": "2022", "type": "TV Series"},
            {"title": "Parizaad", "subject_id": "6782601940695433168", "subject_type": 2, "detail_path": "parizaad-KVFU1J6o258", "cover": "https://pbcdnw.aoneroom.com/image/2026/01/26/f0066fd0bb3c4dfd23f1aa655776fdb3.jpg", "rating": "9.1", "genre": "Drama,Romance", "year": "2021", "type": "TV Series"},
            {"title": "Ishq Murshid", "subject_id": "2564465962812588680", "subject_type": 2, "detail_path": "ishq-murshid-EQ45Enrhr33", "cover": "https://pbcdnw.aoneroom.com/image/2026/01/26/b8f14f2633833e14f65a7954f1f29803.jpg", "rating": "8.2", "genre": "Romance", "year": "2023", "type": "TV Series"},
            {"title": "Jaan Nisar", "subject_id": "5812915892472219440", "subject_type": 2, "detail_path": "jaan-nisar-yBSG14qdpV6", "cover": "https://pbcdnw.aoneroom.com/image/2026/01/26/5721a0b9b009635407cadb9d962030e7.jpg", "rating": "6.5", "genre": "Drama", "year": "2024", "type": "TV Series"},
            {"title": "Humsafar", "subject_id": "1764152695083910224", "subject_type": 2, "detail_path": "humsafar-kET47vXPj62", "cover": "https://pbcdnw.aoneroom.com/image/2026/01/27/20c878ba2421e73886b62b2c6b44ea31.jpg", "rating": "8.9", "genre": "Drama,Romance", "year": "2011", "type": "TV Series"},
            {"title": "Zindagi Gulzar Hai", "subject_id": "2551962397112188880", "subject_type": 2, "detail_path": "zindagi-gulzar-hai-eXeYU5V0w23", "cover": "https://pbcdnw.aoneroom.com/image/2026/01/27/b1133fb7451a8f719d3c7c0a264d4963.jpg", "rating": "8.9", "genre": "Romance", "year": "2012", "type": "TV Series"},
            {"title": "Suno Chanda S2", "subject_id": "220342356766245512", "subject_type": 2, "detail_path": "suno-chanda-4UzJNKyahg", "cover": "https://pbcdnw.aoneroom.com/image/2025/12/04/c287b73d3b5027deaf898bb124ac4ccd.jpg", "rating": "8.7", "genre": "Comedy,Drama,Romance", "year": "2019", "type": "TV Series"},
            {"title": "Hum Tum", "subject_id": "9166322258992841808", "subject_type": 2, "detail_path": "hum-tum-KbMRYFTQ7Va", "cover": "https://pbcdnw.aoneroom.com/image/2026/01/26/7ef1037ea0ac9bc14d0e93ede9180cf9.jpg", "rating": "8.6", "genre": "Comedy,Drama,Family", "year": "2022", "type": "TV Series"},
        ]
        _VERIFIED_INDIAN_DRAMAS = [
            {"title": "Mirzapur [Hindi] S1", "subject_id": "3729187177100706864", "subject_type": 2, "detail_path": "mirzapur-hindi-E0KUPvrItr4", "cover": "https://pbcdnw.aoneroom.com/image/2025/12/04/5799143f5827f849d4db55148bb6a76e.jpg", "rating": "8.4", "genre": "Action,Crime,Drama", "year": "2018", "type": "TV Series"},
            {"title": "The Family Man [Hindi] S1-S3", "subject_id": "8328189521447764088", "subject_type": 2, "detail_path": "the-family-man-hindi-oO7x1PacdV9", "cover": "https://pbcdnw.aoneroom.com/image/2026/01/26/f18c79ca98e0e4975f42071aaf53ca43.jpg", "rating": "8.7", "genre": "Action,Comedy,Drama", "year": "2019", "type": "TV Series"},
            {"title": "Farzi [Hindi]", "subject_id": "572586342836831120", "subject_type": 2, "detail_path": "farzi-hindi-qdIy1FZriG", "cover": "https://pbcdnw.aoneroom.com/image/2026/01/26/2ecbcde7be82f1a2d4a3d94d8e98d617.jpg", "rating": "8.3", "genre": "Crime,Drama,Thriller", "year": "2023", "type": "TV Series"},
            {"title": "Paatal Lok [Hindi] S2", "subject_id": "4040766782179869744", "subject_type": 2, "detail_path": "paatal-lok-hindi-ijPZIbNKuO4", "cover": "https://pbcdnw.aoneroom.com/image/2025/12/04/15bf9389f58c7ad8a89e7b6feba96cd7.jpg", "rating": "8.2", "genre": "Crime,Drama,Thriller", "year": "2025", "type": "TV Series"},
            {"title": "Sacred Games [Hindi] S2", "subject_id": "1267293364479821112", "subject_type": 2, "detail_path": "sacred-games-hindi-YK0H7msdCv1", "cover": "https://pbcdnw.aoneroom.com/image/2025/12/04/62cf713d0e965ba69bd124eb31800ed4.jpg", "rating": "8.5", "genre": "Action,Crime,Drama", "year": "2019", "type": "TV Series"},
            {"title": "Gullak S1-S5", "subject_id": "5757949793297391624", "subject_type": 2, "detail_path": "gullak-kuYO14dtlR6", "cover": "https://pbcdnw.aoneroom.com/image/2026/11/29/5e74590e8f6b50f77226843504323673.jpg", "rating": "9.0", "genre": "Comedy,Drama,Family", "year": "2019", "type": "TV Series"},
            {"title": "Kota Factory [Hindi] S3", "subject_id": "4758796253629219888", "subject_type": 2, "detail_path": "kota-factory-hindi-g4oJTGUkxF5", "cover": "https://pbcdnw.aoneroom.com/image/2025/12/04/a06e702b842560e9e09a31ec079296f5.jpg", "rating": "9.0", "genre": "Comedy,Drama", "year": "2024", "type": "TV Series"},
            {"title": "Scam 1992: The Harshad Mehta Story [Hindi]", "subject_id": "1195378328996381784", "subject_type": 2, "detail_path": "scam-1992-the-harshad-mehta-story-hindi-KjOLmPpQiq1", "cover": "https://pbcdnw.aoneroom.com/image/2026/01/26/878b8ed766eb0b25639bc0649856fee7.jpg", "rating": "9.2", "genre": "Biography,Crime,Drama", "year": "2020", "type": "TV Series"},
            {"title": "Asur: Welcome to Your Dark Side S1-S2", "subject_id": "1799121365325207248", "subject_type": 2, "detail_path": "asur-welcome-to-your-dark-side-I49XayGZT82", "cover": "https://pbcdnw.aoneroom.com/image/2026/01/26/a657fbde88edc9d69f5b712b6e2f238c.jpg", "rating": "8.5", "genre": "Crime,Drama,Mystery", "year": "2020", "type": "TV Series"},
            {"title": "Dahaad", "subject_id": "3736098461305951968", "subject_type": 2, "detail_path": "dahaad-IeadXxYmZr4", "cover": "https://pbcdnw.aoneroom.com/image/2026/01/26/f32f040567ac89d19524a1d54a6c7e1e.jpg", "rating": "7.6", "genre": "Crime,Drama,Mystery", "year": "2023", "type": "TV Series"},
        ]

        _append_regional("pakistani_dramas", _VERIFIED_PAKISTANI_DRAMAS, 2)
        _append_regional("indian_dramas", _VERIFIED_INDIAN_DRAMAS, 2)

        def _fetch_regional_h5(queries: List[str], limit: int = 14) -> List[Dict[str, Any]]:
            collected: List[Dict[str, Any]] = []
            seen_q: set = set()
            def _one(q: str):
                try:
                    return q, self.search_h5(q, page=1, per_page=4)
                except Exception:
                    return q, []
            with ThreadPoolExecutor(max_workers=4) as q_pool:
                for q, items in q_pool.map(_one, queries):
                    q_tok = q.lower().split()[0]
                    for raw_s in items or []:
                        s = raw_s.get("subject", raw_s) if isinstance(raw_s, dict) else None
                        if not isinstance(s, dict):
                            continue
                        if str(s.get("subjectType")) != "2":
                            continue
                        title_low = (s.get("title") or "").lower()
                        if q_tok and q_tok not in title_low:
                            continue
                        sid = str(s.get("subjectId") or "")
                        if sid and sid not in seen_q:
                            seen_q.add(sid)
                            collected.append(s)
                            if len(collected) >= limit:
                                return collected
            return collected

        if len(feed["kdrama"]) < 10:
            reg_cached = app_cache.get("feed:regional_shelves_v3")
            if isinstance(reg_cached, dict) and reg_cached.get("kdrama"):
                _append_regional("kdrama", reg_cached.get("kdrama") or [], 2)
            else:
                kr_res = _fetch_regional_h5(["Squid Game", "Queen of Tears", "Crash Landing on You", "Vincenzo", "My Demon", "All of Us Are Dead", "Goblin"], 14)
                _append_regional("kdrama", kr_res, 2)
                if kr_res:
                    app_cache.set("feed:regional_shelves_v3", {"kdrama": kr_res}, ttl=86400)

        # Derive rich genre and highlight shelves for complete site catalog
        all_collected = []
        seen_all = set()
        for k in ["trending", "cinema", "hollywood", "series", "bollywood", "south_indian", "pakistani_dramas", "indian_dramas", "kdrama", "asian_drama", "anime"]:
            for it in feed.get(k, []):
                if it["subject_id"] not in seen_all:
                    seen_all.add(it["subject_id"])
                    all_collected.append(it)

        def _parse_rating(val):
            try:
                return float(val)
            except Exception:
                return 0.0

        top_rated_sorted = sorted([x for x in all_collected if _parse_rating(x.get("rating")) >= 6.5], key=lambda x: _parse_rating(x.get("rating")), reverse=True)
        feed["top_rated"] = top_rated_sorted[:30]
        # Backfill newest 2026 blockbuster releases (e.g. Avengers: Doomsday) into new_releases & trending
        try:
            hot_new = self.search("2026", page=1, per_page=15)
            av_new = self.search("Avengers: Doomsday", page=1, per_page=3)
            for hx in (av_new + hot_new):
                h_sid = str(hx.get("subject_id") or "")
                if not h_sid or is_adult_content(hx):
                    continue
                if not any(x["subject_id"] == h_sid for x in all_collected):
                    all_collected.insert(0, hx)
                if "avengers: doomsday" in str(hx.get("title") or "").lower() and not any(x["subject_id"] == h_sid for x in feed["trending"]):
                    feed["trending"].insert(0, hx)
        except Exception:
            pass
        new_rel = [x for x in all_collected if str(x.get("year", "")) in ("2026", "2025")]
        new_rel.sort(key=lambda x: str(x.get("release_date") or x.get("year") or ""), reverse=True)
        feed["new_releases"] = new_rel[:30]
        # Genre shelves: deduplicate across genre sections so each title appears in only one genre shelf
        seen_genre = set()
        action_items, scifi_items, comedy_items, horror_items = [], [], [], []
        for x in all_collected:
            g = (x.get("genre") or "").lower()
            sid = x["subject_id"]
            if sid in seen_genre:
                continue
            if any(gk in g for gk in ["action", "thriller", "adventure"]):
                action_items.append(x); seen_genre.add(sid)
            elif any(gk in g for gk in ["sci-fi", "fantasy", "supernatural"]):
                scifi_items.append(x); seen_genre.add(sid)
            elif any(gk in g for gk in ["comedy", "romance", "family"]):
                comedy_items.append(x); seen_genre.add(sid)
            elif any(gk in g for gk in ["horror", "mystery", "crime"]):
                horror_items.append(x); seen_genre.add(sid)
        feed["action"] = action_items[:30]
        feed["scifi"] = scifi_items[:30]
        feed["comedy"] = comedy_items[:30]
        feed["horror"] = horror_items[:30]

        # Normalize all covers to /api/image if served from pbcdn and pre-cache detail_paths
        for s_key in feed:
            for item in feed[s_key]:
                if item.get("cover"):
                    item["cover"] = normalize_cover(item["cover"])
                sid = item.get("subject_id")
                dp = item.get("detail_path")
                if sid:
                    app_cache.set(f"card:{sid}", item, ttl=86400)
                    if dp:
                        app_cache.set(f"detail_path:{sid}", dp, ttl=86400)

        total_items = sum(len(v) for v in feed.values())
        if total_items >= 20:
            app_cache.set(cache_key, feed, ttl=1800)  # 30-min fresh cache
            app_cache.set(f"{cache_key}:stale", feed, ttl=86400)  # 24h stale-while-revalidate backup
        return feed


    def get_subtitles(self, subject_id: str, stream_id: Optional[str] = None, season: int = 0, episode: int = 0) -> List[Dict[str, Any]]:
        cache_key = f"subs:{subject_id}:{season}:{episode}"
        cached = app_cache.get(cache_key)
        if cached is not None and not stream_id:
            return cached

        subs: List[Dict[str, Any]] = []
        seen_urls = set()

        if not stream_id:
            try:
                native_url = f"/wefeed-mobile-bff/subject-api/play-info?subjectId={subject_id}&se={season}&ep={episode}"
                raw_streams = self.api_request("GET", native_url).get("data", {}).get("streams", [])
                if raw_streams and raw_streams[0].get("id"):
                    stream_id = str(raw_streams[0]["id"])
            except Exception:
                pass

        def _add_sub(item: Dict[str, Any]):
            u = item.get("url")
            if u and u not in seen_urls:
                seen_urls.add(u)
                subs.append({
                    "id": str(item.get("id", "")),
                    "language": item.get("lanName") or item.get("language") or "English",
                    "code": item.get("lan", ""),
                    "url": u,
                    "size": item.get("size")
                })

        if stream_id:
            try:
                url = f"/wefeed-mobile-bff/subject-api/get-stream-captions?subjectId={subject_id}&streamId={stream_id}"
                data = self.api_request("GET", url).get("data", {})
                captions = data if isinstance(data, list) else data.get("extCaptions") or data.get("captions") or []
                for s in captions:
                    if isinstance(s, dict):
                        _add_sub(s)
            except Exception:
                pass

        if stream_id and str(stream_id) != "0":
            try:
                url = f"/wefeed-mobile-bff/subject-api/get-ext-captions?subjectId={subject_id}&resourceId={stream_id}&episode={episode}"
                data = self.api_request("GET", url).get("data", {})
                ext = data if isinstance(data, list) else data.get("extCaptions") or data.get("captions") or []
                for s in ext:
                    if isinstance(s, dict):
                        _add_sub(s)
            except Exception:
                pass

        # Sibling Dub Fallback: If no subtitles were found for this subject, check sibling dubs
        if not subs:
            try:
                details = self.get_details(subject_id)
                dubs = details.get("dubs", [])
                for d in dubs:
                    dub_sid = str(d.get("subject_id") or "")
                    if not dub_sid or dub_sid == subject_id:
                        continue
                    try:
                        s_native_url = f"/wefeed-mobile-bff/subject-api/play-info?subjectId={dub_sid}&se={season}&ep={episode}"
                        s_raw = self.api_request("GET", s_native_url).get("data", {}).get("streams", [])
                        if s_raw and s_raw[0].get("id"):
                            s_stream_id = str(s_raw[0]["id"])
                            s_cap_url = f"/wefeed-mobile-bff/subject-api/get-stream-captions?subjectId={dub_sid}&streamId={s_stream_id}"
                            s_data = self.api_request("GET", s_cap_url).get("data", {})
                            s_caps = s_data if isinstance(s_data, list) else s_data.get("extCaptions") or s_data.get("captions") or []
                            for sc in s_caps:
                                if isinstance(sc, dict):
                                    _add_sub(sc)
                    except Exception:
                        pass
                    if subs:
                        break
            except Exception:
                pass

        if subs:
            app_cache.set(cache_key, subs, ttl=1800)
        return subs

engine = MovieBoxEngine.get_instance()

@app.get("/", response_class=HTMLResponse)
async def dashboard():
    index_path = os.path.join(STATIC_DIR, "index.html")
    if os.path.exists(index_path):
        return FileResponse(index_path)
    return HTMLResponse("<h1>MovieBox 1080p Engine Active</h1><p>Visit <a href='/docs'>/docs</a> for Swagger documentation.</p>")

_STREAM_PROXY_CLIENT: Optional[httpx.AsyncClient] = None

def get_stream_proxy_client() -> httpx.AsyncClient:
    global _STREAM_PROXY_CLIENT
    if _STREAM_PROXY_CLIENT is None or _STREAM_PROXY_CLIENT.is_closed:
        timeout = httpx.Timeout(connect=8.0, read=None, write=30.0, pool=30.0)
        limits = httpx.Limits(max_keepalive_connections=200, max_connections=500, keepalive_expiry=120.0)
        _STREAM_PROXY_CLIENT = httpx.AsyncClient(timeout=timeout, limits=limits, follow_redirects=True)
    return _STREAM_PROXY_CLIENT

_WORKING_REFERERS: Dict[str, str] = {
    "bcdnxw.hakunaymatata.com": "https://movie-box.co/",
    "hakunaymatata.com": "https://movie-box.co/"
}

# Cache of direct-accessible CDN URLs (tested in last 5 min)
_direct_url_cache = SimpleCache(maxsize=1000, default_ttl=300)

@app.get("/api/resolve-stream")
async def resolve_stream_url(url: str = Query(...), referer: Optional[str] = None):
    """
    Resolve a stream URL to its final CDN URL and return it so the browser
    can fetch directly (bypassing the VPS bandwidth bottleneck).
    Also tests if the URL is directly accessible from this server.
    Returns: {direct_url, headers_needed, can_direct_access}
    """
    url_domain = urlparse(url).netloc

    # Check cache (5 min TTL)
    cached = _direct_url_cache.get(url)
    if cached:
        return {"direct_url": cached, "referer": referer or _WORKING_REFERERS.get(url_domain, ""), "ok": True}

    best_ref = referer or _WORKING_REFERERS.get(url_domain) or "https://movie-box.co/"
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Referer": best_ref,
    }

    try:
        client = get_stream_proxy_client()
        # HEAD request to resolve final URL (follows redirects) and check accessibility
        req = client.build_request("HEAD", url, headers=headers)
        r = await client.send(req, stream=False)
        final_url = str(r.url)  # After redirect resolution
        await r.aclose() if hasattr(r, 'aclose') else None
        _direct_url_cache.set(url, final_url, ttl=300)
        return {"direct_url": final_url, "referer": best_ref, "ok": r.status_code < 400}
    except Exception as e:
        return {"direct_url": url, "referer": best_ref, "ok": False, "error": str(e)}

@app.api_route("/api/proxy/stream", methods=["GET", "HEAD", "OPTIONS"])
async def proxy_stream(request: Request, url: str = Query(...), referer: Optional[str] = None, download: bool = False, filename: Optional[str] = None, subject_id: Optional[str] = None):
    if request.method == "OPTIONS":
        return Response(status_code=204, headers={
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "*",
            "Access-Control-Max-Age": "86400"
        })

    # Fast local bypass when Mobile/TV APK wraps our own /api/torrent/stream/ URL inside /api/proxy/stream
    m_t2 = re.search(r"/api/torrent/stream/([a-fA-F0-9]{32,40}|[a-zA-Z2-7]{32})/(\d+)", url or "")
    if m_t2:
        return await proxy_torrent_stream(request, m_t2.group(1), int(m_t2.group(2)), remux=1 if "remux=1" in url else 0)

    if not is_safe_proxy_url(url):
        raise HTTPException(status_code=400, detail="Stream host not permitted or untrusted")

    url_domain = urlparse(url).netloc

    # Smart candidate referers to prevent 429 rate-limiting from hakunaymatata CDN
    candidate_refs = []
    # Prioritize previously successful referer for this domain
    if url_domain in _WORKING_REFERERS and _WORKING_REFERERS[url_domain] not in candidate_refs:
        candidate_refs.append(_WORKING_REFERERS[url_domain])

    if referer and "aoneroom.com" not in referer and referer not in candidate_refs:
        candidate_refs.append(referer)

    if "hakunaymatata.com" in url or "hakunaymatata.com" in url_domain:
        candidate_refs.extend(["https://movie-box.co/", "https://movieboxonline.net/", "https://sflix.film/", "https://123moviesfree.club/", "https://moviebox.ph/"])
    else:
        candidate_refs.extend(["https://movie-box.co/", "https://movieboxonline.net/", "https://sflix.film/", "https://api3.aoneroom.com/"])

    seen_refs = set()
    unique_refs = []
    for cr in candidate_refs:
        if cr not in seen_refs:
            seen_refs.add(cr)
            unique_refs.append(cr)

    range_header = request.headers.get("range")
    client = get_stream_proxy_client()
    resp = None

    for ref in unique_refs:
        origin = ref.rstrip("/")
        if "://" in origin:
            parts = origin.split("://", 1)
            origin = f"{parts[0]}://{parts[1].split('/', 1)[0]}"
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Referer": ref,
            "Origin": origin,
        }
        if range_header:
            headers["Range"] = range_header
        try:
            req_method = "HEAD" if request.method == "HEAD" else "GET"
            req = client.build_request(req_method, url, headers=headers)
            r = await client.send(req, stream=True)
            if r.status_code not in (429, 403):
                resp = r
                _WORKING_REFERERS[url_domain] = ref
                break
            else:
                await r.aclose()
        except Exception:
            continue

    if resp is None or resp.status_code in (429, 403):
        if subject_id:
            app_cache.delete_prefix(f"streams:{subject_id}:")
        # Return 503 with special header so the browser JS triggers stream URL re-resolution
        # (not 429 — browsers block retries on 429, but 503 fires the video 'error' event cleanly)
        err_msg = "Stream token expired — fresh URLs loaded, retrying automatically." if (resp and resp.status_code == 429) else "CDN blocked (403) — please try another server."
        return Response(
            content=json.dumps({"detail": err_msg}),
            status_code=503,
            headers={
                "Content-Type": "application/json",
                "X-Stream-Expired": "1",
                "Retry-After": "2",
                "Access-Control-Allow-Origin": "*",
                "Access-Control-Expose-Headers": "X-Stream-Expired",
            }
        )

    response_headers = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "*",
        "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges, Content-Type",
        "X-Accel-Buffering": "no",
        "Cache-Control": "no-cache, no-transform",
    }
    for h in ["content-range", "content-length", "content-type", "accept-ranges", "etag", "last-modified"]:
        if h in resp.headers:
            response_headers[h] = resp.headers[h]
    if "accept-ranges" not in response_headers:
        response_headers["accept-ranges"] = "bytes"
    if "content-type" not in response_headers:
        response_headers["content-type"] = "video/mp4"

    # Ensure clean, human-readable filename for downloads & browser saves
    raw_fn = filename or (re.sub(r'[^a-zA-Z0-9_\-\. ]', '_', subject_id or "Movie").strip())
    safe_fn = re.sub(r'[^a-zA-Z0-9_\-\. ]', '_', raw_fn).strip()
    if not safe_fn.lower().endswith(".mp4"):
        safe_fn += ".mp4"
    encoded_fn = quote(safe_fn)

    if download:
        response_headers["Content-Disposition"] = f'attachment; filename="{safe_fn}"; filename*=UTF-8\'\'{encoded_fn}'
    else:
        # Crucial: explicit inline disposition prevents playback stalls while providing clean filename on save
        response_headers["Content-Disposition"] = f'inline; filename="{safe_fn}"; filename*=UTF-8\'\'{encoded_fn}'

    if request.method == "HEAD":
        await resp.aclose()
        return Response(status_code=resp.status_code, headers=response_headers)

    async def content_iterator():
        try:
            # Yield 256KB chunks for smoother high-bitrate video delivery
            async for chunk in resp.aiter_bytes(chunk_size=262144):
                yield chunk
        except Exception:
            pass
        finally:
            try:
                await resp.aclose()
            except Exception:
                pass

    return StreamingResponse(content_iterator(), status_code=resp.status_code, headers=response_headers)

def clean_to_webvtt(content: str) -> str:
    content = content.replace("\ufeff", "").replace("\r\n", "\n").replace("\r", "\n")
    # Convert literal ASS/SSA newline markers (\N, \n) into real line breaks
    content = content.replace("\\N", "\n").replace("\\n", "\n")
    if content.strip().startswith("WEBVTT"):
        return content.strip() + "\n"
    def _fix_ts(m):
        hhmmss = m.group(1)
        ms = m.group(2).ljust(3, '0')[:3]
        return f"{hhmmss}.{ms}"
    converted = re.sub(r"(\d{1,2}:\d{2}:\d{2}),(\d{1,3})", _fix_ts, content)
    return "WEBVTT\n\n" + converted.strip() + "\n"

@app.get("/api/proxy/caption")
async def proxy_caption(url: str = Query(...), referer: Optional[str] = None):
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        "Referer": referer or "https://123moviesfree.club/",
    }
    try:
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
            r = await client.get(url, headers=headers)
            if r.status_code != 200:
                raise HTTPException(status_code=r.status_code, detail="Failed to fetch subtitle")
            content = r.text
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Failed to fetch subtitle: {str(e)}")

    content = clean_to_webvtt(content)
    return Response(content=content, media_type="text/vtt; charset=utf-8", headers={"Access-Control-Allow-Origin": "*"})

@app.get("/api/proxy/online-caption")
async def proxy_online_caption(url: str = Query(...)):
    headers = {"User-Agent": "TemporaryUserAgent"}
    try:
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
            r = await client.get(url, headers=headers)
            if r.status_code != 200:
                raise HTTPException(status_code=r.status_code, detail="Failed to fetch online subtitle")
            raw_bytes = r.content
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Failed to fetch online subtitle: {str(e)}")

    try:
        content = gzip.decompress(raw_bytes).decode("utf-8", errors="replace")
    except Exception:
        try:
            content = raw_bytes.decode("utf-8", errors="replace")
        except Exception:
            content = raw_bytes.decode("latin-1", errors="replace")

    content = clean_to_webvtt(content)
    return Response(content=content, media_type="text/vtt; charset=utf-8", headers={"Access-Control-Allow-Origin": "*"})

def _unwrap_proxy_url(cover: str) -> str:
    """Recursively unwrap nested /api/image?url= or /api/proxy/image?url= to get the real raw image URL."""
    for _ in range(5):  # max 5 unwrap iterations
        if cover.startswith("/api/image?url=") or cover.startswith("/api/proxy/image?url="):
            # Extract the url= query param value
            try:
                parsed = urlparse(cover if cover.startswith("http") else f"http://x{cover}")
                url_param = parse_qs(parsed.query).get("url", [None])[0]
                if url_param:
                    cover = urllib.parse.unquote(url_param)
                    continue
            except Exception:
                break
        elif "movieverse.click/api/image?url=" in cover or "movieverse.click/api/proxy/image?url=" in cover:
            try:
                parsed = urlparse(cover)
                url_param = parse_qs(parsed.query).get("url", [None])[0]
                if url_param:
                    cover = urllib.parse.unquote(url_param)
                    continue
            except Exception:
                break
        break
    return cover

def normalize_cover(cover: Optional[Any]) -> Optional[str]:
    """Force images from pbcdn.aoneroom.com through /api/image proxy. Unwraps any existing nesting first."""
    if not cover:
        return None
    if isinstance(cover, dict):
        cover = cover.get("url") or cover.get("link") or cover.get("uri")
    if not isinstance(cover, str):
        return None
    cover_clean = cover.strip()
    if not cover_clean or cover_clean.isdigit() or len(cover_clean) < 6 or not ("http" in cover_clean or cover_clean.startswith("/api/")):
        return None
    # First unwrap any existing nested proxy URL to get back the raw image URL
    real_cover = _unwrap_proxy_url(cover_clean)
    # Only wrap if the real URL points to a known CDN that needs proxying
    if real_cover.startswith("http") and ("pbcdn.aoneroom.com" in real_cover or "pbcdnw.aoneroom.com" in real_cover):
        return f"/api/image?url={urllib.parse.quote(real_cover, safe='')}"
    return real_cover

_IMAGE_PROXY_CLIENT: Optional[httpx.AsyncClient] = None

def get_image_proxy_client() -> httpx.AsyncClient:
    global _IMAGE_PROXY_CLIENT
    if _IMAGE_PROXY_CLIENT is None or _IMAGE_PROXY_CLIENT.is_closed:
        timeout = httpx.Timeout(connect=5.0, read=10.0, write=10.0, pool=10.0)
        limits = httpx.Limits(max_keepalive_connections=200, max_connections=400, keepalive_expiry=120.0)
        _IMAGE_PROXY_CLIENT = httpx.AsyncClient(timeout=timeout, limits=limits, follow_redirects=True)
    return _IMAGE_PROXY_CLIENT

@app.get("/api/image")
@app.get("/api/proxy/image")
async def proxy_image(url: str = Query(...)):
    """High-speed image proxy with CDN thumbnail resizing and 30-day immutable browser caching."""
    if not is_safe_proxy_url(url):
        raise HTTPException(status_code=400, detail="Image host not permitted or untrusted")

    # Request compact ~340px WebP/JPEG from upstream CDNs for fast scrolling
    fetch_url = url
    if "image.tmdb.org/t/p/" in fetch_url:
        fetch_url = re.sub(r"/t/p/(original|w780|w500)/", "/t/p/w342/", fetch_url)
    elif ("aoneroom.com" in fetch_url or "hakunaymatata.com" in fetch_url) and "x-oss-process=" not in fetch_url:
        sep = "&" if "?" in fetch_url else "?"
        fetch_url = f"{fetch_url}{sep}x-oss-process=image/resize,w_340,m_lfit/format,webp/quality,q_80"

    cache_key = f"img_v2:{hashlib.md5(fetch_url.encode()).hexdigest()}"
    cached_img = app_cache.get(cache_key)
    if cached_img:
        return Response(
            content=cached_img["data"],
            media_type=cached_img.get("media_type", "image/jpeg"),
            headers={
                "Access-Control-Allow-Origin": "*",
                "Cache-Control": "public, max-age=2592000, immutable",
            }
        )

    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Referer": "https://movieboxhd.net/",
    }
    try:
        client = get_image_proxy_client()
        r = await client.get(fetch_url, headers=headers)
        if r.status_code != 200 and fetch_url != url:
            r = await client.get(url, headers=headers)
        if r.status_code != 200:
            raise HTTPException(status_code=r.status_code, detail="Failed to fetch image")

        raw_bytes = r.content
        media_type = "image/jpeg"
        if raw_bytes.startswith(b"\x89PNG"):
            media_type = "image/png"
        elif raw_bytes.startswith(b"RIFF") and b"WEBP" in raw_bytes[:16]:
            media_type = "image/webp"
        elif raw_bytes.startswith(b"GIF8"):
            media_type = "image/gif"

        if len(raw_bytes) < 2 * 1024 * 1024:
            app_cache.set(cache_key, {"data": raw_bytes, "media_type": media_type}, ttl=259200)

        return Response(
            content=raw_bytes,
            media_type=media_type,
            headers={
                "Access-Control-Allow-Origin": "*",
                "Cache-Control": "public, max-age=2592000, immutable",
            }
        )
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Image proxy error: {str(e)}")

def _search_cinemeta_fallback(query: str, limit: int = 20) -> List[Dict[str, Any]]:
    clean_q = re.sub(r'\[.*?\]|\(.*?\)', '', query).strip()
    if not clean_q or len(clean_q) < 2:
        return []
    results = []
    seen_ids = set()
    encoded = urllib.parse.quote(clean_q)

    def _fetch_cat(cat: str):
        try:
            url = f"https://v3-cinemeta.strem.io/catalog/{cat}/top/search={encoded}.json"
            r = httpx.get(url, headers={"User-Agent": "Mozilla/5.0"}, timeout=3.5)
            if r.status_code == 200:
                return cat, (r.json().get("metas", []) or [])
        except Exception:
            pass
        return cat, []

    with ThreadPoolExecutor(max_workers=2) as pool:
        cat_batches = list(pool.map(_fetch_cat, ("movie", "series")))

    for cat, metas in cat_batches:
        try:
            for m in metas[:limit]:
                mid = m.get("id") or m.get("imdb_id")
                if not mid or mid in seen_ids:
                    continue
                raw_poster = m.get("poster")
                if not raw_poster:
                    continue
                seen_ids.add(mid)
                m_type = "TV Series" if (cat == "series" or m.get("type") == "series") else "Movie"
                m_subj_type = 2 if m_type == "TV Series" else 1
                y = str(m.get("year") or m.get("releaseInfo") or "")[:4]
                rating_str = str(m.get("imdbRating") or "").strip()
                g = m.get("genres", [])
                g_str = ", ".join(g) if isinstance(g, list) else str(m.get("genre", "") or "")
                results.append({
                    "subject_id": str(mid),
                    "title": m.get("name") or clean_q,
                    "type": m_type,
                    "subject_type": m_subj_type,
                    "release_date": y,
                    "coming_soon": False,
                    "imdb_rating": rating_str,
                    "genre": g_str,
                    "cover": normalize_cover(raw_poster),
                    "detail_path": None,
                    "language": None,
                    "imdb_id": str(mid)
                })
        except Exception:
            pass
    q_low = clean_q.lower()
    q_norm = q_low.rstrip('s')
    def _rank(item):
        t = (item.get("title") or "").lower().strip()
        if t == q_low or t.rstrip('s') == q_norm:
            return (0, len(t))
        if t.startswith(q_low) and ':' not in t:
            return (1, len(t))
        if t.startswith(q_low):
            return (2, len(t))
        return (3, len(t))
    results.sort(key=_rank)
    return results[:limit]

def _normalize_search_text(text: str) -> str:
    import unicodedata
    s = unicodedata.normalize("NFKD", str(text or ""))
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = s.lower()
    s = re.sub(r'\[.*?\]|\(.*?\)', ' ', s)
    s = re.sub(r"\b(1080p|720p|480p|2160p|4k|webrip|web-dl|bluray|hdrip|dvdrip|hdts|cam|dubbed|subbed)\b", ' ', s)
    s = re.sub(r"['’`:!?.,\-_/]+", ' ', s)
    return re.sub(r'\s+', ' ', s).strip()


def _unified_search_service(q: str, page: int = 1, limit: int = 20, force_refresh: bool = False, client_ip: Optional[str] = None) -> List[Dict[str, Any]]:
    import difflib
    q_clean = _normalize_search_text(q)
    if not q_clean:
        return []
    _typo_fixes = {
        "driysham": "drishyam",
        "dirshyam": "drishyam",
        "drishym": "drishyam",
        "drisyam": "drishyam",
        "dhrishyam": "drishyam",
        "dhamal": "dhamaal",
        "avangers": "avengers",
        "exorsist": "exorcist",
        "exorscist": "exorcist",
        "mitti de bawa": "mitti de baway",
    }
    q_fixed = q_clean
    for bad, good in _typo_fixes.items():
        if bad in q_fixed:
            q_fixed = q_fixed.replace(bad, good)
    if q_fixed != q_clean:
        q_clean = q_fixed
        q = q_fixed
    safe_limit = min(max(1, int(limit or 20)), 20)
    cache_key = f"search_v4:{q_clean}:{page}"
    if not force_refresh:
        cached = app_cache.get(cache_key)
        if isinstance(cached, list) and cached:
            return cached[:safe_limit]

    _music_kw = ("8d audio", "full video", "music video", "lyric", "official audio", "official mv", "ambient music", "video song", "audio song", "amapiano", "ft.", "feat.")

    def _is_music_junk(r: Dict[str, Any]) -> bool:
        try:
            if int(r.get("subject_type") or 0) == 6:
                return True
        except Exception:
            pass
        t_low = (r.get("title") or "").lower().strip()
        return any(k in t_low for k in _music_kw)

    def _base_norm(t: Optional[str]) -> str:
        return _normalize_search_text(t or "")

    # Strip (YYYY) / [...] from upstream query when present (e.g. "the exorcist (1973)" -> "the exorcist")
    mb_query = q_clean if ("(" in q or "[" in q) else q.strip()
    try:
        results = engine.search(mb_query, page=page, per_page=20, force_refresh=force_refresh, client_ip=client_ip)
    except Exception as e:
        print(f"[search] engine.search error for '{mb_query}': {e}", flush=True)
        results = []

    results = [r for r in results if not _is_music_junk(r) and not is_adult_content(r)]
    for r in results:
        if r.get("cover"):
            r["cover"] = normalize_cover(r["cover"])

    def _sim(t: Optional[str]) -> float:
        bn = _base_norm(t)
        return difflib.SequenceMatcher(None, q_clean, bn).ratio() if bn else 0.0

    q_seq = _extract_sequel_token(q_clean)

    def _is_strong_hit(r: Dict[str, Any]) -> bool:
        t = r.get("title") or ""
        if q_seq and _extract_sequel_token(t) != q_seq:
            return False
        bn = _base_norm(t)
        return bn == q_clean or _sim(t) >= 0.85

    # Edition/extra-word trimming (e.g. "avengers endgame encore" -> "avengers endgame")
    has_strong_hit = any(_is_strong_hit(r) for r in results)
    if not has_strong_hit:
        _noise_words = {"encore", "extended", "unrated", "remastered", "uncut", "special", "edition", "cut", "hd", "4k", "full", "movie", "film", "official", "rerelease", "re-release"}
        q_words = q_clean.split()
        trimmed_words = [w for w in q_words if w not in _noise_words]
        cand_queries = []
        if trimmed_words and " ".join(trimmed_words) != q_clean:
            cand_queries.append(" ".join(trimmed_words))
        if len(q_words) >= 3:
            drop_last = " ".join(q_words[:-1])
            if drop_last not in cand_queries and drop_last != q_clean:
                cand_queries.append(drop_last)
        for cq in cand_queries[:2]:
            try:
                extra = engine.search(cq, page=1, per_page=20, client_ip=client_ip)
                extra = [r for r in extra if not _is_music_junk(r) and not is_adult_content(r)]
                for r in extra:
                    if r.get("cover"):
                        r["cover"] = normalize_cover(r["cover"])
                if extra:
                    results = extra + results
                    if any(_base_norm(r.get("title")) == cq or _sim(r.get("title")) >= 0.72 for r in extra):
                        break
            except Exception:
                pass

    # Typo recovery & missing sequel recovery when no strong sequel-matched hit exists
    has_strong_hit = any(_is_strong_hit(r) for r in results)
    if not has_strong_hit:
        # Try explicit Hindi-tagged search if sequel query didn't surface on page 1
        if q_seq and "hindi" not in q_clean:
            try:
                extra_hits = engine.search(f"{q_clean} hindi", page=1, per_page=20, client_ip=client_ip)
                for r in extra_hits:
                    if not _is_music_junk(r) and not is_adult_content(r):
                        if r.get("cover"):
                            r["cover"] = normalize_cover(r["cover"])
                        results.append(r)
            except Exception:
                pass
        best_typo_match = None
        best_typo_score = 0.68
        q_base_no_seq = re.sub(r'\b\d{1,2}\b', ' ', q_clean).strip() if q_seq else q_clean
        try:
            cached_feed = app_cache.get("feed:home_v2") or app_cache.get("feed:all") or {}
            pool = []
            if isinstance(cached_feed, dict):
                for v in cached_feed.values():
                    if isinstance(v, list):
                        pool.extend(v)
            for c in pool:
                ct = c.get("title") or ""
                bn_ct = _base_norm(ct)
                if not bn_ct:
                    continue
                if q_seq and _extract_sequel_token(ct) == q_seq:
                    sc = _sim(ct)
                    cand_q = bn_ct
                elif q_seq and not _extract_sequel_token(ct) and q_base_no_seq:
                    sc = difflib.SequenceMatcher(None, q_base_no_seq, bn_ct).ratio()
                    cand_q = f"{bn_ct} {q_seq}".strip()
                elif not q_seq and not _extract_sequel_token(ct):
                    sc = _sim(ct)
                    cand_q = bn_ct
                else:
                    continue
                if sc > best_typo_score:
                    best_typo_score = sc
                    best_typo_match = cand_q
        except Exception:
            pass
        if best_typo_match and best_typo_match != q_clean:
            try:
                rescued = engine.search(best_typo_match, page=1, per_page=20, client_ip=client_ip)
                rescued = [r for r in rescued if not _is_music_junk(r) and not is_adult_content(r)]
                for r in rescued:
                    if r.get("cover"):
                        r["cover"] = normalize_cover(r["cover"])
                results = rescued + results
            except Exception:
                pass

    has_strong_hit = any(_is_strong_hit(r) for r in results)
    cm_results = _search_cinemeta_fallback(mb_query, 20) if (not results or not has_strong_hit) else []

    # If Cinemeta found a clean spelling (e.g. "Mitti De Bawe" for misspelled "mitti de baway"),
    # query MovieBox with that clean title so we return the playable MovieBox subject instead of a broken tt* card.
    if cm_results and not has_strong_hit:
        cm_top = _base_norm(cm_results[0].get("title"))
        if cm_top and cm_top != q_clean:
            try:
                rescued_mb = engine.search(cm_top, page=1, per_page=15, client_ip=client_ip)
                rescued_mb = [r for r in rescued_mb if not _is_music_junk(r) and not is_adult_content(r)]
                for r in rescued_mb:
                    if r.get("cover"):
                        r["cover"] = normalize_cover(r["cover"])
                if rescued_mb:
                    results = rescued_mb + results
            except Exception:
                pass

    # Solution #1 + #3: Collapse duplicate same-title/same-type/same-language/same-era cards into one
    # (preferring proven working MovieBox entries over known-dead or tt* entries) and store sibling_ids for auto-failover.
    def _item_health_score(it: Dict[str, Any]) -> tuple:
        sid_s = str(it.get("subject_id") or "")
        is_dead = 1 if app_cache.get(f"preferred_sibling:{sid_s}") else 0
        is_mb = 1 if (sid_s and not sid_s.startswith("tt")) else 0
        has_dpath = 1 if it.get("detail_path") else 0
        not_cs = 0 if it.get("coming_soon") else 1
        has_cov = 1 if it.get("cover") else 0
        return (-is_dead, is_mb, not_cs, has_dpath, has_cov)

    raw_pool = sorted(
        [it for it in (results + cm_results) if not _is_music_junk(it) and not is_adult_content(it)],
        key=_item_health_score,
        reverse=True,
    )
    groups: List[Dict[str, Any]] = []
    seen_sids_merge = set()
    for item in raw_pool:
        sid_s = str(item.get("subject_id") or "")
        if not sid_s or sid_s in seen_sids_merge:
            continue
        seen_sids_merge.add(sid_s)
        bn = _base_norm(item.get("title"))
        i_type = item.get("type") or ""
        i_seq = _extract_sequel_token(item.get("title") or "")
        i_lang = _audio_label_from_title(item.get("title") or "") or ""
        i_year = str(item.get("release_date") or "")[:4]

        matched_group = None
        for g in groups:
            prim = g["primary"]
            if (prim.get("type") or "") != i_type:
                continue
            if _base_norm(prim.get("title")) != bn:
                continue
            if _extract_sequel_token(prim.get("title") or "") != i_seq:
                continue
            if (_audio_label_from_title(prim.get("title") or "") or "") != i_lang:
                continue
            p_year = str(prim.get("release_date") or "")[:4]
            if i_year.isdigit() and p_year.isdigit() and abs(int(i_year) - int(p_year)) > 2:
                continue
            matched_group = g
            break

        if matched_group is None:
            groups.append({"primary": dict(item), "alts": []})
        else:
            prim = matched_group["primary"]
            matched_group["alts"].append(item)
            if not prim.get("cover") and item.get("cover"):
                prim["cover"] = item["cover"]
            if not prim.get("imdb_id") and item.get("imdb_id"):
                prim["imdb_id"] = item["imdb_id"]
            if not prim.get("detail_path") and item.get("detail_path"):
                prim["detail_path"] = item["detail_path"]

    merged: List[Dict[str, Any]] = []
    for g in groups:
        prim = g["primary"]
        p_sid = str(prim.get("subject_id") or "")
        alt_sids = [str(a.get("subject_id")) for a in g["alts"] if a.get("subject_id")]
        # If primary was previously recorded as dead and points to a working sibling, promote that sibling
        learned = app_cache.get(f"preferred_sibling:{p_sid}")
        if learned and learned in alt_sids:
            promoted = next((dict(a) for a in g["alts"] if str(a.get("subject_id")) == str(learned)), None)
            if promoted:
                if not promoted.get("cover") and prim.get("cover"):
                    promoted["cover"] = prim["cover"]
                if not promoted.get("imdb_id") and prim.get("imdb_id"):
                    promoted["imdb_id"] = prim["imdb_id"]
                alt_sids = [s for s in ([p_sid] + alt_sids) if s != str(learned)]
                prim = promoted
                p_sid = str(learned)
        if alt_sids:
            app_cache.set(f"sibling_ids:{p_sid}", alt_sids, ttl=86400)
            for asid in alt_sids:
                app_cache.set(f"sibling_ids:{asid}", [p_sid] + [x for x in alt_sids if x != asid], ttl=86400)
        merged.append(prim)

    alpha_words = [w for w in re.sub(r'[^a-z ]', ' ', q_clean).split() if len(w) >= 2]
    digit_words = [w for w in re.sub(r'[^0-9 ]', ' ', q_clean).split() if w]
    q_has_digits = bool(digit_words)

    def _rank_key(item: Dict[str, Any]):
        t_l = _base_norm(item.get("title"))
        exact = 1 if (t_l == q_clean or t_l.rstrip('s') == q_clean.rstrip('s')) else 0
        starts = 1 if t_l.startswith(q_clean) else 0
        a_hits = sum(1 for w in alpha_words if w in t_l)
        d_hits = sum(1 for w in digit_words if re.search(rf'\b{re.escape(w)}\b', t_l))
        # Keep Dhamaal and Dhamaal 4 distinct: penalize trailing numbers if query had no numbers, or missing numbers if query had them
        t_digits = re.findall(r'\b\d+\b', t_l)
        sequel_mismatch = 1 if (not q_has_digits and t_digits) or (q_has_digits and d_hits < len(digit_words)) else 0
        sim = difflib.SequenceMatcher(None, q_clean, t_l).ratio() if t_l else 0.0
        has_cover = 1 if item.get("cover") else 0
        playable = 1 if not str(item.get("subject_id", "")).startswith("tt") else 0
        return (-exact, sequel_mismatch, -starts, -(a_hits * 10 + d_hits * 5), -round(sim, 3), -playable, -has_cover, len(t_l))

    merged.sort(key=_rank_key)
    good_matches = [
        it for it in merged
        if sum(1 for w in alpha_words if w in _base_norm(it.get("title"))) > 0
        or difflib.SequenceMatcher(None, q_clean, _base_norm(it.get("title"))).ratio() >= 0.58
    ]
    if good_matches:
        merged = good_matches

    print(f"[search_v2] q={q!r} norm={q_clean!r} mb={len(results)} cm={len(cm_results)} final={len(merged)} top={[x.get('title') for x in merged[:3]]}", flush=True)
    app_cache.set(cache_key, merged[:20], ttl=600)
    return merged[:safe_limit]


@app.get("/search")
def search(request: Request, response: Response, q: str = Query(..., min_length=1), page: int = 1, per_page: int = 20, _bust: Optional[str] = Query(None)):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    if is_adult_query(q):
        return {"query": q, "page": page, "results": []}
    safe_per_page = min(max(1, int(per_page or 20)), 20)
    client_ip = (
        request.headers.get("cf-connecting-ip")
        or request.headers.get("x-real-ip")
        or request.headers.get("x-forwarded-for", "").split(",")[0].strip()
        or (request.client.host if request.client else None)
    ) or _VPS_IP
    if _bust:
        app_cache.delete(f"search_v4:{_normalize_search_text(q)}:{page}")
        app_cache.delete(f"search_v3:{_normalize_search_text(q)}:{page}")
        app_cache.delete_prefix(f"search:{q}")
    results = _unified_search_service(q, page=page, limit=safe_per_page, force_refresh=bool(_bust), client_ip=client_ip)
    return {"query": q, "page": page, "results": results}

@app.get("/search/suggest")
def search_suggest(response: Response, q: str = Query(..., min_length=1)):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    if is_adult_query(q):
        return {"suggestions": []}
    real_results = _unified_search_service(q, page=1, limit=8)
    suggestions = []
    seen_ids = set()
    for item in real_results:
        sid = str(item.get("subject_id") or "")
        if sid and sid != "None" and sid not in seen_ids:
            seen_ids.add(sid)
            suggestions.append({
                "title": item.get("title"),
                "slug": item.get("detail_path"),
                "subject_id": sid,
                "cover": item.get("cover"),
                "type": item.get("type", "Movie"),
                "coming_soon": bool(item.get("coming_soon")),
                "rating": item.get("imdb_rating") or item.get("rating"),
                "year": str(item.get("release_date") or "")[:4]
            })
    return {"suggestions": suggestions}

def _format_runtime(dur_val: Any) -> Optional[str]:
    if not dur_val:
        return None
    try:
        val = int(dur_val)
        mins = round(val / 60) if val > 500 else val
        h = mins // 60
        m = mins % 60
        return f"{h}h {m}m" if h > 0 else f"{m}m"
    except Exception:
        s = str(dur_val).strip()
        return s if ("h" in s or "m" in s) else None

@app.get("/detail/{subject_id}")
@app.get("/api/detail/{subject_id}")
def get_detail(subject_id: str, response: Response, title: Optional[str] = Query(None), _bust: Optional[str] = Query(None)):
    add_cache_headers(response, max_age=600, stale_while_revalidate=120)
    if not subject_id or subject_id == "None":
        raise HTTPException(status_code=400, detail="Invalid subject ID")
    if _bust:
        app_cache.delete(f"details:{subject_id}")
    try:
        res = engine.get_details(subject_id)
    except Exception as e:
        print(f"[get_detail] upstream failed for {subject_id}: {e}")
        res = None

    if not res or not res.get("title"):
        if subject_id.startswith("tt"):
            for cat in ("movie", "series"):
                try:
                    c_url = f"https://v3-cinemeta.strem.io/meta/{cat}/{subject_id}.json"
                    c_resp = httpx.get(c_url, headers={"User-Agent": "Mozilla/5.0"}, timeout=5)
                    if c_resp.status_code == 200:
                        c_meta = c_resp.json().get("meta", {})
                        if c_meta and c_meta.get("name"):
                            m_is_ser = (cat == "series" or c_meta.get("type") == "series")
                            c_genres = c_meta.get("genres", [])
                            res = {
                                "subject_id": subject_id,
                                "original_subject_id": subject_id,
                                "imdb_id": subject_id,
                                "title": c_meta.get("name"),
                                "subject_type": 2 if m_is_ser else 1,
                                "type": "TV Series" if m_is_ser else "Movie",
                                "description": c_meta.get("description") or f"Watch {c_meta.get('name')} in HD online streaming.",
                                "release_date": str(c_meta.get("year") or c_meta.get("releaseInfo") or "2026")[:4],
                                "coming_soon": False,
                                "duration": c_meta.get("runtime", "2h"),
                                "duration_formatted": c_meta.get("runtime", "2h"),
                                "imdb_rating": str(c_meta.get("imdbRating") or "7.5"),
                                "content_rating": c_meta.get("certification") or c_meta.get("ageRating") or c_meta.get("rated"),
                                "genre": ", ".join(c_genres) if isinstance(c_genres, list) else str(c_meta.get("genre", "Drama")),
                                "cover": normalize_cover(c_meta.get("poster")),
                                "backdrop": normalize_cover(c_meta.get("background") or c_meta.get("poster")),
                                "detail_path": None,
                                "dubs": [],
                                "seasons": []
                            }
                            # Also harvest any available dubs for this title from MovieBox
                            try:
                                mbox_hits = engine.search(c_meta.get("name"), per_page=10)
                                tt_dubs = []
                                for hit in mbox_hits:
                                    h_sid = str(hit.get("subject_id") or "")
                                    if not h_sid or h_sid.startswith("tt"):
                                        continue
                                    d_list = engine.discover_all_audio_versions(h_sid, data=hit, detail_path=hit.get("detail_path"))
                                    if d_list and len(d_list) > len(tt_dubs):
                                        tt_dubs = d_list
                                        if hit.get("detail_path"):
                                            res["detail_path"] = hit.get("detail_path")
                                        break
                                if tt_dubs:
                                    res["dubs"] = tt_dubs
                            except Exception:
                                pass
                            app_cache.set(f"details:{subject_id}", res, ttl=86400)
                            break
                except Exception:
                    pass

    if not res or not res.get("title"):
        # Graceful fallback to feed card cache or client-provided title
        card = app_cache.get(f"card:{subject_id}")
        t = title or (card.get("title") if card else None)
        if t:
            cov = card.get("cover") if card else None
            res = {
                "subject_id": subject_id,
                "original_subject_id": subject_id,
                "title": t,
                "subject_type": card.get("subject_type") if card else 1,
                "type": (card.get("type") if card else None) or "Movie",
                "description": f"Watch {t} in HD online streaming on MovieVerse.",
                "release_date": (card.get("year") if card else None) or "2026",
                "coming_soon": False,
                "duration": "2h",
                "duration_formatted": "2h",
                "imdb_rating": card.get("rating") if card else "7.8",
                "genre": card.get("genre") if card else "Action, Adventure",
                "cover": normalize_cover(cov) if cov else None,
                "backdrop": normalize_cover(cov) if cov else None,
                "detail_path": card.get("detail_path") if card else None,
                "dubs": [],
                "seasons": []
            }
            app_cache.set(f"details:{subject_id}", res, ttl=3600)

    if not res or not res.get("title") or is_adult_content(res):
        raise HTTPException(status_code=404, detail="Title not found")
    
    # If Endgame, present Encore Edition
    if subject_id == "4191963760367656968" or res.get("title") == "Avengers: Endgame":
        res["title"] = "Avengers: Endgame (Encore Edition)"
        res["edition"] = "Encore Edition (Includes Stan Lee Tribute & Bonus Deleted Scenes)"

    # Ensure duration is formatted cleanly for both web and mobile
    dur_raw = res.get("duration") or res.get("duration_seconds")
    formatted_dur = _format_runtime(dur_raw)
    if formatted_dur:
        res["duration_formatted"] = formatted_dur
        # If duration was numeric or missing standard format, provide readable string
        if not isinstance(res.get("duration"), str) or not ("h" in res.get("duration", "") or "m" in res.get("duration", "")):
            res["duration"] = formatted_dur

    # Mark pre-release titles as "Coming Soon" based on release date only
    release_date = res.get("release_date") or ""
    coming_soon = bool(res.get("coming_soon"))
    if coming_soon and release_date:
        res["coming_soon_date"] = release_date[:10]

    # For coming-soon movies, check stream availability in background to avoid blocking.
    # First check if a previous bg probe already confirmed streams exist.
    if coming_soon and res.get("type") == "Movie":
        override = app_cache.get(f"cs_override:{subject_id}")
        if override is not None:
            coming_soon = bool(override)
        else:
            # Fire background probe; don't block the response
            def _bg_cs_check():
                try:
                    if engine.get_streams(subject_id, season=0, episode=0):
                        app_cache.set(f"cs_override:{subject_id}", False, ttl=1800)
                except Exception:
                    pass
            _bg_executor.submit(_bg_cs_check)

    res["coming_soon"] = coming_soon
    if res.get("cover"):
        res["cover"] = normalize_cover(res["cover"])
    if res.get("backdrop"):
        res["backdrop"] = normalize_cover(res["backdrop"])
    if res.get("seasons") and (res.get("type") in ("Series", "TV Series") or res.get("subject_type") == 2):
        res["seasons"] = _enrich_seasons_with_thumbs(
            res["seasons"],
            title=res.get("title"),
            release_date=res.get("release_date"),
            imdb_id=res.get("imdb_id"),
        )
    return res

def _enrich_seasons_with_thumbs(season_list: List[Dict[str, Any]], title: Optional[str] = None, release_date: Optional[str] = None, imdb_id: Optional[str] = None) -> List[Dict[str, Any]]:
    if not season_list:
        return season_list
    try:
        ep_imdb = imdb_id if (imdb_id and str(imdb_id).startswith("tt")) else None
        if not ep_imdb and title:
            ep_imdb = resolve_imdb_id(title, year=str(release_date or "")[:4] or None, is_series=True)
        if not ep_imdb or not str(ep_imdb).startswith("tt"):
            return season_list
        thumb_cache_key = f"ep_thumbs:{ep_imdb}"
        thumb_map = app_cache.get(thumb_cache_key)
        if thumb_map is None:
            thumb_map = {}
            cr = httpx.get(f"https://v3-cinemeta.strem.io/meta/series/{ep_imdb}.json", headers={"User-Agent": "Mozilla/5.0"}, timeout=5)
            if cr.status_code == 200:
                for v in (cr.json().get("meta", {}).get("videos") or []):
                    se_n = int(v.get("season") or 0)
                    ep_n = int(v.get("episode") or 0)
                    th = normalize_cover(v.get("thumbnail"))
                    if se_n > 0 and ep_n > 0 and th:
                        thumb_map[f"{se_n}:{ep_n}"] = {
                            "thumbnail": th,
                            "title": v.get("name") or v.get("title") or "",
                        }
            app_cache.set(thumb_cache_key, thumb_map, ttl=86400)
        if not thumb_map:
            return season_list
        enriched = []
        for s_obj in season_list:
            s_copy = dict(s_obj)
            se_num = int(s_copy.get("season") or s_copy.get("season_number") or 1)
            raw_eps = s_obj.get("episodes") or []
            if not raw_eps and int(s_obj.get("episode_count") or 0) > 0:
                raw_eps = [
                    {"season": se_num, "episode": ep_i, "title": f"Episode {ep_i}"}
                    for ep_i in range(1, int(s_obj["episode_count"]) + 1)
                ]
            new_eps = []
            for ep_obj in raw_eps:
                e_copy = dict(ep_obj)
                ep_num = int(e_copy.get("episode") or 0)
                meta_ep = thumb_map.get(f"{e_copy.get('season', se_num)}:{ep_num}")
                if meta_ep:
                    e_copy["thumbnail"] = meta_ep["thumbnail"]
                    if meta_ep.get("title") and str(e_copy.get("title", "")).startswith("Episode "):
                        e_copy["title"] = meta_ep["title"]
                new_eps.append(e_copy)
            s_copy["episodes"] = new_eps
            enriched.append(s_copy)
        return enriched
    except Exception:
        return season_list

@app.get("/episodes/{subject_id}")
def get_episodes(subject_id: str):
    if not subject_id or subject_id == "None":
        return {"subject_id": subject_id, "seasons": []}
    if subject_id.startswith("tt"):
        cache_key = f"episodes:{subject_id}"
        cached = app_cache.get(cache_key)
        if cached is not None:
            return {"subject_id": subject_id, "seasons": cached}
        try:
            r = httpx.get(f"https://v3-cinemeta.strem.io/meta/series/{subject_id}.json", headers={"User-Agent": "Mozilla/5.0"}, timeout=6)
            if r.status_code == 200:
                videos = r.json().get("meta", {}).get("videos") or []
                by_season: Dict[int, List[Dict[str, Any]]] = {}
                for v in videos:
                    se_num = int(v.get("season") or 0)
                    ep_num = int(v.get("episode") or 0)
                    if se_num <= 0 or ep_num <= 0:
                        continue
                    by_season.setdefault(se_num, []).append({
                        "season": se_num,
                        "season_number": se_num,
                        "episode": ep_num,
                        "title": v.get("name") or v.get("title") or f"Episode {ep_num}",
                        "thumbnail": normalize_cover(v.get("thumbnail")) or "",
                    })
                season_list = []
                for se_num in sorted(by_season.keys()):
                    eps = sorted(by_season[se_num], key=lambda x: x["episode"])
                    season_list.append({
                        "season": se_num,
                        "season_number": se_num,
                        "episode_count": len(eps),
                        "episodes": eps,
                        "resolutions": [],
                    })
                if season_list:
                    app_cache.set(cache_key, season_list, ttl=86400)
                return {"subject_id": subject_id, "seasons": season_list}
        except Exception:
            pass
        return {"subject_id": subject_id, "seasons": []}
    season_list = engine.get_episodes(subject_id)
    if season_list:
        det_cached = app_cache.get(f"details:{subject_id}") or app_cache.get(f"card:{subject_id}") or {}
        season_list = _enrich_seasons_with_thumbs(
            season_list,
            title=det_cached.get("title"),
            release_date=det_cached.get("release_date"),
            imdb_id=det_cached.get("imdb_id"),
        )
    return {"subject_id": subject_id, "seasons": season_list}

def _normalize_title_str(s: str) -> str:
    return re.sub(r'[^a-z0-9]', '', (s or "").lower())

def is_title_match(target_title: str, candidate_title: str) -> bool:
    if not target_title or not candidate_title:
        return False
    n_target = _normalize_title_str(target_title)
    n_cand = _normalize_title_str(candidate_title)
    if n_target == n_cand:
        return True
    if n_target in n_cand or n_cand in n_target:
        if min(len(n_target), len(n_cand)) / max(len(n_target), len(n_cand)) >= 0.7:
            return True
    w_target = set(re.sub(r'[^a-z0-9 ]', '', target_title.lower()).split())
    w_cand = set(re.sub(r'[^a-z0-9 ]', '', candidate_title.lower()).split())
    if not w_target or not w_cand:
        return False
    intersection = w_target & w_cand
    union = w_target | w_cand
    jaccard = len(intersection) / len(union)
    if jaccard >= 0.5:
        return True
    if w_target.issubset(w_cand) and len(w_target) / len(w_cand) >= 0.6:
        return True
    return False

def resolve_imdb_id(title: str, year: Optional[str] = None, is_series: bool = False) -> Optional[str]:
    if not title:
        return None
    clean_title = re.sub(r'\[.*?\]|\(.*?\)', '', title).strip()
    cache_key = f"imdb_id:{clean_title}:{year or ''}:{is_series}"
    cached = app_cache.get(cache_key)
    if cached is not None:
        return cached

    # Attempt 1: Official IMDb Suggestion API with strict title matching (higher accuracy than Cinemeta)
    try:
        q_slug = re.sub(r'[^a-zA-Z0-9 ]', '', clean_title).strip().lower()
        if q_slug:
            first_letter = q_slug[0]
            imdb_url = f"https://v3.sg.media-imdb.com/suggestion/{first_letter}/{urllib.parse.quote(q_slug)}.json"
            r = httpx.get(imdb_url, headers={"User-Agent": "Mozilla/5.0"}, timeout=5)
            data = r.json().get("d", [])
            for item in data:
                it_id = item.get("id")
                it_title = item.get("l") or ""
                if it_id and it_id.startswith("tt") and is_title_match(clean_title, it_title):
                    it_year = str(item.get("y", ""))
                    if year and it_year and year != it_year and len(data) > 1:
                        continue
                    app_cache.set(cache_key, it_id, ttl=86400)
                    return it_id
            # Second pass: check without year filter if title matches
            for item in data:
                it_id = item.get("id")
                it_title = item.get("l") or ""
                if it_id and it_id.startswith("tt") and is_title_match(clean_title, it_title):
                    app_cache.set(cache_key, it_id, ttl=86400)
                    return it_id
    except Exception:
        pass

    # Attempt 2: Cinemeta with title verification
    cat = "series" if is_series else "movie"
    try:
        url = f"https://v3-cinemeta.strem.io/catalog/{cat}/top/search={urllib.parse.quote(clean_title)}.json"
        r = httpx.get(url, headers={"User-Agent": "Mozilla/5.0"}, timeout=5)
        metas = r.json().get("metas", [])
        if metas:
            matching_metas = [m for m in metas if is_title_match(clean_title, m.get("name") or "")]
            if matching_metas:
                if year:
                    for m in matching_metas:
                        m_year = str(m.get("year") or m.get("releaseInfo") or "")
                        if year in m_year:
                            imdb_id = m.get("imdb_id") or m.get("id")
                            if imdb_id:
                                app_cache.set(cache_key, imdb_id, ttl=86400)
                                return imdb_id
                imdb_id = matching_metas[0].get("imdb_id") or matching_metas[0].get("id")
                if imdb_id:
                    app_cache.set(cache_key, imdb_id, ttl=86400)
                    return imdb_id
    except Exception:
        pass

    return None

def get_backup_servers(imdb_id: str, is_series: bool = False, season: int = 0, episode: int = 0) -> List[Dict[str, str]]:
    """Iframe backup servers (Cloud S2/S3 VidSrc/MultiEmbed) removed; Tier-2 plays directly via S1."""
    return []

@app.get("/api/fallback-sources")
def get_fallback_sources(
    title: str = Query(...),
    year: Optional[str] = Query(None),
    is_series: bool = Query(False),
    season: int = Query(0),
    episode: int = Query(0),
    subject_id: Optional[str] = Query(None)
):
    imdb_id = subject_id if (subject_id and subject_id.startswith("tt")) else resolve_imdb_id(title, year=year, is_series=is_series)
    if not imdb_id:
        return {"title": title, "servers": []}
    return {"title": title, "imdb_id": imdb_id, "servers": get_backup_servers(imdb_id, is_series=is_series, season=season, episode=episode)}

@app.get("/api/probe-servers")
async def probe_stream_servers(
    subject_id: Optional[str] = Query(None),
    title: Optional[str] = Query(None),
    year: Optional[str] = Query(None),
    is_series: bool = Query(False),
    season: int = Query(0),
    episode: int = Query(0)
):
    """
    Direct Server 1 health test. Server 2-6 removed.
    """
    candidates = []
    loop = asyncio.get_event_loop()

    if subject_id and subject_id != "None":
        try:
            streams = await loop.run_in_executor(_bg_executor, lambda: engine.get_streams(subject_id, season=season, episode=episode))
            if streams:
                playable = [s for s in streams if s.get("format") != "DASH" and ".mpd" not in s.get("url", "")]
                best_direct = playable[0] if playable else streams[0]
                candidates.append({
                    "id": "direct",
                    "name": "Server 1 (Direct 1080p)",
                    "type": "direct",
                    "url": best_direct.get("url"),
                    "stream_meta": best_direct,
                    "status": "healthy"
                })
        except Exception:
            pass

    best = candidates[0] if candidates else None
    return {
        "title": title,
        "subject_id": subject_id,
        "best_server_id": best.get("id") if best else None,
        "best_server": best,
        "servers": candidates
    }


TORRENT_BRIDGE_URL = os.getenv("TORRENT_BRIDGE_URL", "http://127.0.0.1:4001")
LIVE_SPORTS_URL = os.getenv("LIVE_SPORTS_URL", "https://nuviosports.xyz").rstrip("/")
LOCAL_LIVE_SPORTS_URL = "http://127.0.0.1:7000"


def _strip_nuvio_origin(url_str: str) -> Optional[str]:
    u = str(url_str or "").strip()
    if u.startswith(LIVE_SPORTS_URL):
        return u[len(LIVE_SPORTS_URL):] or "/"
    m = re.match(r"^https?://(?:127\.0\.0\.1|localhost|172\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+):7000(/.*)?$", u)
    if m:
        return m.group(1) or "/"
    return None


def _rewrite_sports_m3u8(text: str, base_upstream_url: str = "", ref: str = "", ua: str = "", origin: str = "") -> str:
    text = re.sub(r"https?://(?:127\.0\.0\.1|localhost|172\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+):7000/", "/api/sports/nuvio/", text)
    text = text.replace("https://nuviosports.xyz/", "/api/sports/nuvio/")
    text = text.replace('"/api/hlschunk', '"/api/sports/nuvio/api/hlschunk')
    text = text.replace('"/api/fastmp4', '"/api/sports/nuvio/api/fastmp4')
    text = text.replace('"/api/mp4proxy', '"/api/sports/nuvio/api/mp4proxy')
    text = text.replace('"/proxy/', '"/api/sports/proxy/')
    text = text.replace("'/proxy/", "'/api/sports/proxy/")
    extra_qs = ""
    if ref or ua or origin:
        extra_qs = "&" + urllib.parse.urlencode({"ref": ref, "ua": ua, "origin": origin})
    lines = []
    for line in text.splitlines():
        s = line.strip()
        if s and not s.startswith("#"):
            if s.startswith("/api/hlschunk") or s.startswith("/api/fastmp4") or s.startswith("/api/mp4proxy") or s.startswith("/api/manifest") or s.startswith("/hls/"):
                lines.append("/api/sports/nuvio" + s)
            elif s.startswith("/proxy/"):
                lines.append("/api/sports" + s)
            elif base_upstream_url and (s.startswith("http://") or s.startswith("https://")):
                lines.append(f"/api/sports/hls?url={urllib.parse.quote(s, safe='')}{extra_qs}")
            elif s.startswith("http://"):
                lines.append(f"/api/sports/hls?url={urllib.parse.quote(s, safe='')}{extra_qs}")
            elif base_upstream_url and not s.startswith("/"):
                abs_u = urllib.parse.urljoin(base_upstream_url, s)
                lines.append(f"/api/sports/hls?url={urllib.parse.quote(abs_u, safe='')}{extra_qs}")
            else:
                lines.append(line)
        else:
            lines.append(line)
    return "\n".join(lines) + ("\n" if text.endswith("\n") else "")


async def _proxy_sports_upstream(request: Request, target_url: str, extra_headers: Optional[Dict[str, str]] = None, rewrite_external: bool = False):
    fwd_headers = dict(extra_headers or {})
    if request.headers.get("range"):
        fwd_headers["Range"] = request.headers["range"]
    if request.headers.get("user-agent") and "User-Agent" not in fwd_headers:
        fwd_headers["User-Agent"] = request.headers["user-agent"]

    client = get_stream_proxy_client()
    sports_timeout = httpx.Timeout(connect=6.0, read=12.0, write=10.0, pool=10.0)
    upstream = None
    last_exc = None
    for attempt in range(3):
        try:
            req = client.build_request("GET", target_url, headers=fwd_headers, timeout=sports_timeout)
            upstream = await client.send(req, stream=True)
            if upstream.status_code in (502, 503, 504) and attempt < 2:
                await upstream.aclose()
                await asyncio.sleep(0.8 if "nuviosports.xyz" not in target_url else 1.2)
                continue
            break
        except Exception as exc:
            last_exc = exc
            if attempt < 2:
                await asyncio.sleep(0.6)
                continue
            raise HTTPException(status_code=502, detail=f"Live sports stream unavailable: {exc}")
    if upstream is None:
        raise HTTPException(status_code=502, detail=f"Live sports stream unavailable: {last_exc}")

    ctype = (upstream.headers.get("content-type") or "").lower()
    is_m3u8 = ("mpegurl" in ctype) or target_url.split("?")[0].endswith(".m3u8") or "/stream/" in target_url.split("?")[0]
    if is_m3u8 and upstream.status_code == 200:
        try:
            body_bytes = await upstream.aread()
        finally:
            await upstream.aclose()
        q_ref = request.query_params.get("referer") or request.query_params.get("ref") or ""
        q_ua = request.query_params.get("ua") or request.query_params.get("user-agent") or ""
        q_origin = request.query_params.get("origin") or ""
        rewritten = _rewrite_sports_m3u8(
            body_bytes.decode("utf-8", errors="replace"),
            base_upstream_url=str(upstream.url) if rewrite_external else "",
            ref=(extra_headers or {}).get("Referer", "") or q_ref,
            ua=(extra_headers or {}).get("User-Agent", "") or q_ua,
            origin=(extra_headers or {}).get("Origin", "") or q_origin,
        )
        return Response(
            content=rewritten,
            status_code=200,
            media_type="application/vnd.apple.mpegurl",
            headers={"Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", "X-Accel-Buffering": "no"},
        )

    resp_headers = {"Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", "X-Accel-Buffering": "no"}
    for h in ("content-range", "accept-ranges", "content-length"):
        if upstream.headers.get(h):
            resp_headers[h.title()] = upstream.headers[h]
    media_type = upstream.headers.get("content-type") or "video/mp2t"

    async def _iter():
        try:
            async for chunk in upstream.aiter_bytes(chunk_size=128 * 1024):
                yield chunk
        finally:
            await upstream.aclose()

    return StreamingResponse(_iter(), status_code=upstream.status_code, media_type=media_type, headers=resp_headers)


def _rewrite_nuvio_poster(raw_poster: Optional[str]) -> str:
    p = str(raw_poster or "").strip()
    if not p:
        return ""
    stripped = _strip_nuvio_origin(p)
    if stripped is not None:
        p = stripped
    if p.startswith("/"):
        return f"/api/sports/asset{p}"
    return p


_SPORTS_BLOCKLIST_RE = re.compile(
    r"\b(draw|show|highlights|preview|press\s+conference|replay|morning\s+football|breakdown|analysis|israel|israeli|ligat\s+ha'?al|hapoel|maccabi|otef\s+darom|elitzur)\b",
    re.IGNORECASE,
)


def _parse_iso_ts(val: Optional[str]) -> Optional[float]:
    if not val:
        return None
    try:
        s = str(val).strip()
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        return datetime.fromisoformat(s).timestamp()
    except Exception:
        return None


def _extract_match_meta(
    raw_poster: Optional[str],
    name: str,
    genres: List[str],
    is_live: bool,
    is_upcoming: bool,
    released: Optional[str] = None,
) -> Dict[str, Any]:
    clean_name = re.sub(r"^[🔴⏱️📺\s]*(LIVE|UPCOMING)\s*:\s*", "", name, flags=re.IGNORECASE).strip()
    team1, team2, logo1, logo2, league, league_logo, match_time, channel_name = "", "", "", "", "", "", "", ""
    p = str(raw_poster or "").strip()
    if "/img/match" in p and "?" in p:
        qs = urllib.parse.parse_qs(p.split("?", 1)[1])
        team1 = (qs.get("t1") or [""])[0].strip()
        team2 = (qs.get("t2") or [""])[0].strip()
        logo1 = (qs.get("b1") or [""])[0].strip()
        logo2 = (qs.get("b2") or [""])[0].strip()
        league = (qs.get("lg") or [""])[0].strip()
        league_logo = (qs.get("lb") or [""])[0].strip()
        match_time = (qs.get("tm") or [""])[0].strip()
        channel_name = (qs.get("ch") or [""])[0].strip()
    if not team1 and " vs " in clean_name.lower():
        parts = re.split(r"\s+vs\.?\s+", clean_name, maxsplit=1, flags=re.IGNORECASE)
        if len(parts) == 2:
            team1, team2 = parts[0].strip(), parts[1].strip()
    sport = str(genres[0]).strip() if genres else ("24/7 TV" if not (is_live or is_upcoming) else "Sports")

    kickoff_ts = _parse_iso_ts(released)
    now_ts = time.time()
    derived_status = "live" if is_live else ("upcoming" if is_upcoming else "channel")
    derived_time = match_time

    if (is_live or is_upcoming) and kickoff_ts is not None:
        delta_min = (now_ts - kickoff_ts) / 60.0
        sport_u = sport.upper()
        meta_text_u = f"{clean_name} {league}".upper()
        if "CRICKET" in sport_u:
            is_long_cricket = any(k in meta_text_u for k in ("TEST", "ODI", "ONE DAY", "50 OVER", "SHEFFIELD", "COUNTY"))
            max_live_min = 420.0 if is_long_cricket else 230.0
        elif "FOOTBALL" in sport_u or "SOCCER" in sport_u:
            max_live_min = 130.0
        else:
            max_live_min = 150.0
        if -5.0 <= delta_min <= max_live_min:
            derived_status = "live"
            if delta_min < 0:
                derived_time = "Starting now"
            else:
                mins_in = int(delta_min)
                derived_time = f"{mins_in // 60}h {mins_in % 60}m" if mins_in >= 60 else f"{mins_in}m"
        elif delta_min < -5.0:
            derived_status = "upcoming"
            mins_until = int(abs(delta_min))
            if mins_until < 60:
                derived_time = f"Starts in {mins_until}m"
            elif mins_until < 1440:
                derived_time = f"Starts in {mins_until // 60}h {mins_until % 60}m"
        else:
            derived_status = "ended"
            derived_time = "Ended"

    return {
        "clean_name": clean_name,
        "sport": sport,
        "team1": team1,
        "team2": team2,
        "logo1": logo1,
        "logo2": logo2,
        "league": league or sport,
        "league_logo": league_logo,
        "match_time": derived_time,
        "channel_name": channel_name,
        "status": derived_status,
        "kickoff_ts": kickoff_ts,
        "has_both_crests": bool(team1 and team2 and logo1 and logo2),
        "is_blocked_title": bool(_SPORTS_BLOCKLIST_RE.search(f"{clean_name} {league}")),
    }


@app.get("/api/sports/channels")
async def get_live_sports_channels(response: Response):
    response.headers["Cache-Control"] = "no-store"
    cached = app_cache.get("sports:nuvio_catalog_v2")
    if isinstance(cached, dict):
        return cached

    try:
        async with httpx.AsyncClient(timeout=10.0, follow_redirects=True) as client:
            r_live, r_up = await asyncio.gather(
                client.get(f"{LIVE_SPORTS_URL}/catalog/tv/nuvio_sports_live.json"),
                client.get(f"{LIVE_SPORTS_URL}/catalog/tv/nuvio_sports_upcoming.json"),
                return_exceptions=True,
            )
    except Exception as exc:
        return {"available": False, "channels": [], "categories": [], "error": str(exc)}

    def _parse_metas(resp_obj) -> List[Dict[str, Any]]:
        if isinstance(resp_obj, Exception) or getattr(resp_obj, "status_code", 0) != 200:
            return []
        try:
            return resp_obj.json().get("metas") or []
        except Exception:
            return []

    live_metas = _parse_metas(r_live)
    up_metas = _parse_metas(r_up)
    if not (live_metas or up_metas) and LIVE_SPORTS_URL != LOCAL_LIVE_SPORTS_URL:
        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                r_live, r_up = await asyncio.gather(
                    client.get(f"{LOCAL_LIVE_SPORTS_URL}/catalog/tv/nuvio_sports_live.json"),
                    client.get(f"{LOCAL_LIVE_SPORTS_URL}/catalog/tv/nuvio_sports_upcoming.json"),
                    return_exceptions=True,
                )
            live_metas = _parse_metas(r_live)
            up_metas = _parse_metas(r_up)
        except Exception:
            pass
    if not (live_metas or up_metas):
        return {"available": False, "channels": [], "categories": [], "error": "Nuvio Live Sports returned empty catalog"}

    channels: List[Dict[str, Any]] = []
    seen_ids = set()
    categories_set: List[str] = []

    def _add_metas(metas: List[Dict[str, Any]], is_live: bool, is_upcoming: bool, default_group: str):
        for m in metas:
            if not isinstance(m, dict):
                continue
            mid = str(m.get("id") or "").strip()
            name = str(m.get("name") or "").strip()
            if not mid or not name or mid in seen_ids:
                continue
            seen_ids.add(mid)
            genres = m.get("genres") or []
            raw_poster = m.get("poster") or m.get("background") or m.get("logo")
            poster_url = _rewrite_nuvio_poster(raw_poster)
            meta = _extract_match_meta(raw_poster, name, genres, is_live, is_upcoming, m.get("released"))
            if is_live or is_upcoming:
                # Strict match filter: require two teams + both crests, block non-match shows, drop ended
                if not meta["has_both_crests"] or meta["is_blocked_title"] or meta["status"] == "ended":
                    continue
            eff_live = meta["status"] == "live"
            eff_upcoming = meta["status"] == "upcoming"
            sport_genre = meta["sport"]
            group = sport_genre if (eff_live or eff_upcoming) else default_group
            if group not in categories_set:
                categories_set.append(group)
            desc = str(m.get("releaseInfo") or m.get("description") or meta["league"]).strip()
            channels.append({
                "id": mid,
                "name": meta["clean_name"],
                "raw_name": name,
                "group": group,
                "sport": meta["sport"],
                "status": meta["status"],
                "team1": meta["team1"],
                "team2": meta["team2"],
                "logo1": meta["logo1"],
                "logo2": meta["logo2"],
                "league": meta["league"],
                "league_logo": meta["league_logo"],
                "match_time": meta["match_time"],
                "kickoff_ts": meta["kickoff_ts"] or 0,
                "channel_name": meta["channel_name"],
                "match": desc[:90],
                "logo": poster_url,
                "poster": poster_url,
                "is_live_event": eff_live,
                "is_upcoming": eff_upcoming,
                "stream_url": f"/api/sports/resolve/{urllib.parse.quote(mid, safe='')}",
                "servers": [{"id": "direct", "name": "S1 · Auto Best HD", "stream_url": f"/api/sports/resolve/{urllib.parse.quote(mid, safe='')}"}],
            })

    _add_metas(live_metas, True, False, "Live Sports")
    _add_metas(up_metas, False, True, "Upcoming Matches")

    # Sort Live matches by major sport priority (Cricket/Football first), then freshest kickoff
    now_ts = time.time()
    priority_sports = {"CRICKET": 0, "FOOTBALL": 1, "MOTORSPORT": 2, "MMA": 3, "BASKETBALL": 4, "TENNIS": 5}
    live_list = [c for c in channels if c.get("is_live_event")]
    live_list.sort(key=lambda c: (
        priority_sports.get(str(c.get("sport", "")).upper(), 9),
        abs(now_ts - (c.get("kickoff_ts") or 0)) if c.get("kickoff_ts") else 999999,
    ))
    non_live = [c for c in channels if not c.get("is_live_event")]

    channels = live_list + non_live

    res = {
        "available": True,
        "provider": "nuviosports+iptv-org",
        "count": len(channels),
        "categories": categories_set,
        "channels": channels,
    }
    app_cache.set("sports:nuvio_catalog_v2", res, ttl=60)
    return res


async def _get_iptv_org_sports_channels() -> List[Dict[str, Any]]:
    cached = app_cache.get("sports:iptv_org_list")
    if isinstance(cached, list):
        return cached

    m3u_url = "https://iptv-org.github.io/iptv/categories/sports.m3u"
    try:
        async with httpx.AsyncClient(timeout=8.0, follow_redirects=True) as client:
            r = await client.get(m3u_url, headers={"User-Agent": "Mozilla/5.0"})
            if r.status_code != 200:
                return []
            text = r.text
    except Exception:
        return []

    priority_kw = (
        "bein", "dubai", "abu dhabi", "ksa", "saudi", "alkass", "red bull",
        "fifa", "cricket", "football", "soccer", "trt spor", "a spor",
        "supersport", "olympic", "5gold", "5live", "5sport", "5plus", "arena",
        "motorsport", "racing", "tennis", "golf", "nhl", "nba",
    )
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    out: List[Dict[str, Any]] = []
    url_map: Dict[str, str] = {}
    for idx in range(len(lines) - 1):
        if not lines[idx].startswith("#EXTINF"):
            continue
        stream_u = lines[idx + 1]
        if not stream_u.startswith("https://"):
            continue
        info_line = lines[idx]
        name = info_line.split(",", 1)[-1].strip() if "," in info_line else "Sports TV"
        if not any(k in name.lower() for k in priority_kw):
            continue
        logo_m = re.search(r'tvg-logo="([^"]+)"', info_line)
        logo = logo_m.group(1).strip() if logo_m else ""
        cid = f"iptv_sports_{len(out) + 1}_{re.sub(r'[^a-z0-9]+', '_', name.lower()).strip('_')[:32]}"
        url_map[cid] = stream_u
        out.append({
            "id": cid,
            "name": f"📺 {name}",
            "raw_name": name,
            "group": "24/7 Sports TV",
            "sport": "24/7 Sports TV",
            "status": "channel",
            "team1": "",
            "team2": "",
            "logo1": "",
            "logo2": "",
            "league": "24/7 Live Sports TV",
            "league_logo": logo,
            "match_time": "24/7 LIVE",
            "channel_name": name,
            "match": "24/7 Direct HD Feed",
            "logo": logo,
            "poster": logo,
            "is_live_event": False,
            "is_upcoming": False,
            "stream_url": f"/api/sports/resolve/{cid}",
            "servers": [{"id": "direct", "name": "S1 · Direct CDN", "stream_url": f"/api/sports/resolve/{cid}"}],
        })
        if len(out) >= 60:
            break

    app_cache.set("sports:iptv_org_urls", url_map, ttl=3600)
    app_cache.set("sports:iptv_org_list", out, ttl=3600)
    return out


@app.get("/api/sports/resolve/{channel_id}")
async def resolve_live_sports_streams(channel_id: str, response: Response):
    response.headers["Cache-Control"] = "no-store"

    # Direct 24/7 Sports TV channel from iptv-org
    if channel_id.startswith("iptv_sports_"):
        url_map = app_cache.get("sports:iptv_org_urls")
        if not isinstance(url_map, dict):
            await _get_iptv_org_sports_channels()
            url_map = app_cache.get("sports:iptv_org_urls") or {}
        direct_u = url_map.get(channel_id)
        if not direct_u:
            return {"streams": [], "error": "Channel not found"}
        qs = urllib.parse.urlencode({"url": direct_u})
        return {
            "channel_id": channel_id,
            "count": 2,
            "streams": [
                {
                    "id": "direct",
                    "name": "S1 · Proxy Relay (HD Live)",
                    "source": "S1 · Proxy Relay (HD Live)",
                    "url": f"/api/sports/hls?{qs}",
                    "format": "HLS",
                    "quality": "1080p Live",
                    "quality_value": 1080,
                    "isLive": True,
                },
                {
                    "id": "direct_2",
                    "name": "S2 · Direct CDN",
                    "source": "S2 · Direct CDN",
                    "url": direct_u,
                    "format": "HLS",
                    "quality": "HD Live",
                    "quality_value": 720,
                    "isLive": True,
                },
            ],
        }

    cache_key = f"sports:resolve:{channel_id}"
    cached_res = app_cache.get(cache_key)
    if isinstance(cached_res, dict) and cached_res.get("streams"):
        return cached_res

    target = f"{LIVE_SPORTS_URL}/stream/tv/{urllib.parse.quote(channel_id, safe='')}.json"
    raw_streams = []
    try:
        async with httpx.AsyncClient(timeout=18.0, follow_redirects=True) as client:
            r = await client.get(target)
            if r.status_code == 200:
                raw_streams = r.json().get("streams") or []
    except Exception:
        raw_streams = []

    if not raw_streams and LIVE_SPORTS_URL != LOCAL_LIVE_SPORTS_URL:
        try:
            fb_target = f"{LOCAL_LIVE_SPORTS_URL}/stream/tv/{urllib.parse.quote(channel_id, safe='')}.json"
            async with httpx.AsyncClient(timeout=10.0) as client:
                r2 = await client.get(fb_target)
                if r2.status_code == 200:
                    raw_streams = r2.json().get("streams") or []
        except Exception:
            pass

    if not raw_streams:
        return {"streams": [], "error": "No streams available"}

    # Sort clean digital event-only feeds (FanCode/Tapmad/SonyLIV/Sktech) BEFORE 24/7 TV channels with commercials
    def _stream_sort_key(st: Dict[str, Any]) -> tuple:
        title_s = str(st.get("title") or st.get("name") or "").upper()
        url_s = str(st.get("url") or "").lower()
        is_hevc = 1 if ("HEVC" in title_s or "H265" in title_s or "265" in title_s) else 0
        is_digital_event = 0 if any(k in title_s or k in url_s for k in (
            "FANCODE", "SKTECH", "TAPMAD", "SONYLIV", "HOTSTAR", "WILLOW", "CRICBUZZ", "EVENT"
        )) else 1
        is_dedicated = 0 if any(k in title_s for k in (
            "CRICKET", "WILLOW", "ASTRO", "FOX CRICKET", "STAR SPORTS", "TEN SPORTS",
            "PTV", "A SPORTS", "SUPERSPORT CRICKET", "LALIGA", "PREMIER LEAGUE", "BEIN", "SKY SPORTS+"
        )) else 1
        is_1080 = 0 if "1080" in title_s else (1 if "720" in title_s else 2)
        is_direct = 0 if url_s.startswith("https://stream.nuviosports.xyz") else 1
        return (is_hevc, is_digital_event, is_dedicated, is_direct, is_1080)

    # Filter out channels explicitly marked Ended / No event / Next when active channels exist
    active_raw = [
        s for s in raw_streams
        if isinstance(s, dict) and s.get("url")
        and not re.search(r"·\s*(ended|no event|next)\b", str(s.get("title") or s.get("name") or ""), re.IGNORECASE)
    ]
    if active_raw:
        raw_streams = active_raw
    raw_streams = sorted([s for s in raw_streams if isinstance(s, dict) and s.get("url")], key=_stream_sort_key)

    def _extract_channel_label(raw_title: str, idx: int) -> str:
        # e.g. "⚡ Direct Stream | ⚽ Kaizu | 📺 SKY SPORTS CRICKET UK · Feed 1 🇬🇧" -> "SKY SPORTS CRICKET UK"
        parts = [p.strip() for p in raw_title.split("|") if p.strip()]
        for p in parts:
            if "📺" in p and "Quality:" not in p:
                lbl = re.sub(r"[📺⚽🏏🏎️🏀🥊🎾◉🇬🇧🇺🇸🇪🇸🇩🇰🇸🇪🇳🇱🇫🇷🇵🇹]+", "", p).strip()
                lbl = re.split(r"\s*·\s*Feed\s*\d*", lbl, flags=re.IGNORECASE)[0].strip()
                if lbl:
                    return lbl[:30]
        return f"Feed {idx}"

    def _channel_dedup_key(label: str) -> str:
        s = re.sub(r"\b(hd|uhd|fhd|sd|vip|uk|us|es|se|dk|nl|fr|pt|hevc|h264|live|tv|feed\s*\d*)\b", " ", label.lower())
        return re.sub(r"[^a-z0-9]+", "", s)

    # Deduplicate repeated broadcast channels while keeping up to 6 distinct feeds
    deduped_streams = []
    seen_ch_keys = set()
    for st in raw_streams:
        raw_t = str(st.get("title") or st.get("name") or "").replace("\n", " | ").strip()
        ch_lbl = _extract_channel_label(raw_t, len(deduped_streams) + 1)
        dkey = _channel_dedup_key(ch_lbl) or raw_t[:24].lower()
        if dkey in seen_ch_keys:
            continue
        seen_ch_keys.add(dkey)
        deduped_streams.append((st, raw_t, ch_lbl))
        if len(deduped_streams) >= 6:
            break

    async def _prewarm_and_classify(raw_u: str, ref: str, ua: str, origin_h: str = "") -> tuple:
        """Pre-warm manifest (retry 503 twice) and return (healthy_bool, 'direct'|'proxy')."""
        stripped_u = _strip_nuvio_origin(raw_u)
        probe_u = f"{LIVE_SPORTS_URL}{stripped_u}" if stripped_u is not None else (
            f"{LIVE_SPORTS_URL}{raw_u}" if raw_u.startswith("/") else raw_u
        )
        if not probe_u.startswith("http"):
            return (True, "proxy")
        hdrs = {"User-Agent": ua or "Mozilla/5.0"}
        if ref:
            hdrs["Referer"] = ref
        if origin_h:
            hdrs["Origin"] = origin_h
        try:
            async with httpx.AsyncClient(timeout=8.0, follow_redirects=True) as pw_client:
                for attempt in range(2):
                    resp = await pw_client.get(probe_u, headers=hdrs)
                    if resp.status_code == 503 and attempt < 1:
                        await asyncio.sleep(0.6)
                        continue
                    if resp.status_code == 200:
                        body = resp.text
                        if "#EXTM3U" not in body:
                            return (False, "proxy")
                        if re.search(r'CODECS="[^"]*(hvc1|hev1)', body, re.IGNORECASE) and "avc1" not in body.lower():
                            return (False, "proxy")
                        base_m3u8_u = str(resp.url)
                        segs = [ln.strip() for ln in body.splitlines() if ln.strip() and not ln.startswith("#")]
                        # Follow 1-hop nested master playlist (e.g. index.m3u8 -> tracks-v1a1/mono.m3u8)
                        if segs and (".m3u8" in segs[0].lower() or "/manifest" in segs[0].lower()):
                            sub_u = urllib.parse.urljoin(base_m3u8_u, segs[0])
                            sub_r = await pw_client.get(sub_u, headers=hdrs, timeout=4.0)
                            if sub_r.status_code != 200 or "#EXTM3U" not in sub_r.text:
                                return (False, "proxy")
                            base_m3u8_u = str(sub_r.url)
                            segs = [ln.strip() for ln in sub_r.text.splitlines() if ln.strip() and not ln.startswith("#")]
                        if not segs:
                            return (False, "proxy")
                        latest_seg = urllib.parse.urljoin(base_m3u8_u, segs[-1])
                        # Verify at least the latest segment (HTTP or HTTPS) actually streams bytes (catches 403/timeout hosts)
                        seg_hdrs = {"User-Agent": ua or "Mozilla/5.0", "Range": "bytes=0-1023"}
                        if ref:
                            seg_hdrs["Referer"] = ref
                        if origin_h:
                            seg_hdrs["Origin"] = origin_h
                        try:
                            async with pw_client.stream("GET", latest_seg, headers=seg_hdrs, timeout=3.5) as seg_r:
                                if seg_r.status_code >= 400:
                                    return (False, "proxy")
                                got_chunk = False
                                async for chunk in seg_r.aiter_bytes(chunk_size=512):
                                    if chunk and not chunk[:32].lstrip().lower().startswith((b"<html", b"<!doctype", b"{")):
                                        got_chunk = True
                                        break
                                if not got_chunk:
                                    return (False, "proxy")
                        except Exception:
                            return (False, "proxy")
                        if not ref and not ua and all(sg.startswith("https://") and "stream.nuviosports.xyz" not in sg for sg in segs[:4]):
                            return (True, "direct")
                        return (True, "proxy")
                    return (False, "proxy")
        except Exception:
            pass
        return (False, "proxy")

    # Pre-warm all candidate streams in parallel so dead 503/403 feeds are demoted behind healthy 200 feeds
    warm_results = await asyncio.gather(*[
        _prewarm_and_classify(
            str(st.get("url") or "").strip(),
            ((st.get("behaviorHints") or {}).get("proxyHeaders") or {}).get("request", {}).get("Referer", "")
            or ((st.get("behaviorHints") or {}).get("proxyHeaders") or {}).get("request", {}).get("referer", ""),
            ((st.get("behaviorHints") or {}).get("proxyHeaders") or {}).get("request", {}).get("User-Agent", "")
            or ((st.get("behaviorHints") or {}).get("proxyHeaders") or {}).get("request", {}).get("user-agent", ""),
            ((st.get("behaviorHints") or {}).get("proxyHeaders") or {}).get("request", {}).get("Origin", "")
            or ((st.get("behaviorHints") or {}).get("proxyHeaders") or {}).get("request", {}).get("origin", ""),
        )
        for st, _, _ in deduped_streams
    ])

    ordered_pairs = [
        (idx, deduped_streams[idx], warm_results[idx])
        for idx in range(len(deduped_streams))
    ]
    # Keep only verified healthy streams so the player never stalls 60s on dead 503/403 feeds
    healthy_pairs = [p for p in ordered_pairs if p[2][0]]
    if not healthy_pairs and LIVE_SPORTS_URL != LOCAL_LIVE_SPORTS_URL:
        try:
            fb_target = f"{LOCAL_LIVE_SPORTS_URL}/stream/tv/{urllib.parse.quote(channel_id, safe='')}.json"
            async with httpx.AsyncClient(timeout=8.0) as client:
                r2 = await client.get(fb_target)
                if r2.status_code == 200:
                    fb_raw = [s for s in (r2.json().get("streams") or []) if isinstance(s, dict) and s.get("url")]
                    fb_raw.sort(key=_stream_sort_key)
                    if fb_raw:
                        fb_dedup = [(fb_raw[0], str(fb_raw[0].get("title") or fb_raw[0].get("name") or ""), _extract_channel_label(str(fb_raw[0].get("title") or fb_raw[0].get("name") or ""), 1))]
                        fb_warm = await _prewarm_and_classify(str(fb_dedup[0][0].get("url") or "").strip(), "", "")
                        if fb_warm[0]:
                            healthy_pairs = [(0, fb_dedup[0], fb_warm)]
        except Exception:
            pass

    if not healthy_pairs:
        return {"channel_id": channel_id, "count": 0, "streams": [], "error": "This match stream is offline or at full capacity right now."}

    ordered_pairs = sorted(healthy_pairs, key=lambda item: item[0])

    out = []
    for _, (st, title, ch_lbl), (is_healthy, route_mode) in ordered_pairs:
        raw_url = str(st.get("url") or "").strip()
        bh = st.get("behaviorHints") or {}
        req_hdrs = (bh.get("proxyHeaders") or {}).get("request") or {}
        ref = req_hdrs.get("Referer") or req_hdrs.get("referer") or ""
        ua = req_hdrs.get("User-Agent") or req_hdrs.get("user-agent") or ""
        origin_h = req_hdrs.get("Origin") or req_hdrs.get("origin") or ""
        stripped = _strip_nuvio_origin(raw_url)
        if stripped is not None:
            play_url = f"/api/sports/nuvio{stripped}"
            if ua and "ua=" not in play_url:
                play_url += ("&" if "?" in play_url else "?") + urllib.parse.urlencode({"ua": ua})
            if origin_h and "origin=" not in play_url:
                play_url += ("&" if "?" in play_url else "?") + urllib.parse.urlencode({"origin": origin_h})
        elif raw_url.startswith("/"):
            play_url = f"/api/sports/nuvio{raw_url}"
            if ua and "ua=" not in play_url:
                play_url += ("&" if "?" in play_url else "?") + urllib.parse.urlencode({"ua": ua})
            if origin_h and "origin=" not in play_url:
                play_url += ("&" if "?" in play_url else "?") + urllib.parse.urlencode({"origin": origin_h})
        elif route_mode == "direct":
            play_url = raw_url
        else:
            qs = urllib.parse.urlencode({"url": raw_url, "ref": ref, "ua": ua, "origin": origin_h})
            play_url = f"/api/sports/hls?{qs}"

        s_num = len(out) + 1
        is_mp4 = ".mp4" in raw_url.lower() or "fastmp4" in raw_url.lower() or "mp4proxy" in raw_url.lower()
        q_label = "1080p Live" if "1080" in title else ("720p Live" if "720" in title else "HD Live")
        q_val = 1080 if "1080" in title else (720 if "720" in title else 1080)
        out.append({
            "id": "direct" if s_num == 1 else f"direct_{s_num}",
            "name": f"S{s_num} · {ch_lbl}",
            "source": f"S{s_num} · {ch_lbl}",
            "channel_name": ch_lbl,
            "is_primary_feed": s_num == 1,
            "healthy": is_healthy,
            "url": play_url,
            "direct_url": raw_url if raw_url.startswith("http") else "",
            "headers": {k: v for k, v in (("Referer", ref), ("User-Agent", ua), ("Origin", origin_h)) if v},
            "format": "MP4" if is_mp4 else "HLS",
            "quality": q_label,
            "quality_value": q_val,
            "isLive": True,
        })

    # If upstream returned only 1 HLS master playlist, extract quality-locked server options
    # (e.g. Fast Low-Data 360p / Smooth HD) so users can switch away from buffering 1080p immediately.
    if len(out) == 1 and out[0].get("format") == "HLS" and raw_streams:
        try:
            first_raw = str(raw_streams[0].get("url") or "").strip()
            if _is_safe_public_sports_url(first_raw):
                bh0 = raw_streams[0].get("behaviorHints") or {}
                hdr0 = (bh0.get("proxyHeaders") or {}).get("request") or {}
                fetch_hdrs = {
                    "User-Agent": hdr0.get("User-Agent") or hdr0.get("user-agent") or "Mozilla/5.0",
                }
                ref0 = hdr0.get("Referer") or hdr0.get("referer") or ""
                if ref0:
                    fetch_hdrs["Referer"] = ref0
                ua0 = hdr0.get("User-Agent") or hdr0.get("user-agent") or ""
                async with httpx.AsyncClient(timeout=3.5, follow_redirects=True) as client:
                    mr = await client.get(first_raw, headers=fetch_hdrs)
                if mr.status_code == 200 and "#EXT-X-STREAM-INF" in mr.text:
                    variants = []
                    lines = mr.text.splitlines()
                    for idx, ln in enumerate(lines):
                        if ln.startswith("#EXT-X-STREAM-INF"):
                            bw = 0
                            res_label = ""
                            m_bw = re.search(r"BANDWIDTH=(\d+)", ln)
                            if m_bw:
                                bw = int(m_bw.group(1))
                            m_res = re.search(r"RESOLUTION=\d+x(\d+)", ln)
                            if m_res:
                                res_label = f"{m_res.group(1)}p"
                            # Find next non-comment line
                            for j in range(idx + 1, len(lines)):
                                cand = lines[j].strip()
                                if cand and not cand.startswith("#"):
                                    abs_u = urllib.parse.urljoin(str(mr.url), cand)
                                    if _is_safe_public_sports_url(abs_u):
                                        variants.append((bw, res_label or "SD", abs_u))
                                    break
                    if len(variants) >= 2:
                        variants.sort(key=lambda x: x[0])
                        low_bw, low_lbl, low_u = variants[min(1, len(variants) - 2)]
                        mid_bw, mid_lbl, mid_u = variants[len(variants) // 2]
                        picks = [("Fast Low-Data", low_lbl, low_u)]
                        if mid_u != low_u:
                            picks.append(("Smooth HD", mid_lbl, mid_u))
                        for tag, qlbl, qu in picks:
                            s_num = len(out) + 1
                            qs_v = urllib.parse.urlencode({"url": qu, "ref": ref0, "ua": ua0})
                            out.append({
                                "id": f"direct_{s_num}",
                                "name": f"S{s_num} · {tag} ({qlbl})",
                                "source": f"S{s_num} · {tag} ({qlbl})",
                                "url": f"/api/sports/hls?{qs_v}",
                                "format": "HLS",
                                "quality": f"{qlbl} Live",
                                "quality_value": int(qlbl.rstrip("p")) if qlbl.rstrip("p").isdigit() else 480,
                                "isLive": True,
                            })
        except Exception:
            pass

    # If still < 2 servers, append Proxy Relay backup for the primary stream so auto-failover always has a backup
    if len(out) == 1 and out[0].get("url"):
        u0 = out[0]["url"]
        backup_u = ""
        if u0.startswith("http://") or u0.startswith("https://"):
            qs_b = urllib.parse.urlencode({"url": u0})
            backup_u = f"/api/sports/hls?{qs_b}"
        elif "/api/sports/nuvio/api/manifest.m3u8?" in u0 and "rck=" not in u0:
            q_parts = urllib.parse.parse_qs(u0.split("?", 1)[1])
            inner_u = (q_parts.get("url") or [""])[0]
            inner_ref = (q_parts.get("referer") or q_parts.get("ref") or [""])[0]
            if _is_safe_public_sports_url(inner_u):
                qs_b = urllib.parse.urlencode({"url": inner_u, "ref": inner_ref})
                backup_u = f"/api/sports/hls?{qs_b}"
        if backup_u:
            out.append({
                "id": "direct_2",
                "name": "S2 · Direct HLS Relay (Backup)",
                "source": "S2 · Direct HLS Relay (Backup)",
                "url": backup_u,
                "format": out[0].get("format", "HLS"),
                "quality": "HD Live",
                "quality_value": 720,
                "isLive": True,
            })

    res_payload = {"channel_id": channel_id, "count": len(out), "streams": out}
    if out:
        app_cache.set(cache_key, res_payload, ttl=25)
    return res_payload


def _is_safe_public_sports_url(url: str) -> bool:
    if not url or not (url.startswith("http://") or url.startswith("https://")):
        return False
    try:
        parsed = urllib.parse.urlsplit(url)
        hostname = (parsed.hostname or "").lower().strip()
        if not hostname or hostname in ("localhost", "127.0.0.1", "0.0.0.0", "::1"):
            return False
        addr_info = socket.getaddrinfo(hostname, None)
        for entry in addr_info:
            ip = ipaddress.ip_address(entry[4][0])
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
                return False
        return True
    except Exception:
        return False


@app.get("/api/sports/hls")
async def proxy_live_sports_hls(request: Request, url: str = Query(...), ref: str = "", ua: str = "", origin: str = ""):
    stripped = _strip_nuvio_origin(url)
    if stripped is not None:
        target = f"{LIVE_SPORTS_URL}{stripped}"
        return await _proxy_sports_upstream(request, target)
    if not _is_safe_public_sports_url(url):
        raise HTTPException(status_code=400, detail="Unsafe URL")
    hdrs: Dict[str, str] = {}
    if ref:
        hdrs["Referer"] = ref
    if ua:
        hdrs["User-Agent"] = ua
    if origin:
        hdrs["Origin"] = origin
    return await _proxy_sports_upstream(request, url, extra_headers=hdrs, rewrite_external=True)


@app.get("/api/sports/nuvio/{subpath:path}")
async def proxy_nuvio_sports_path(request: Request, subpath: str):
    qs = f"?{request.url.query}" if request.url.query else ""
    target = f"{LIVE_SPORTS_URL}/{subpath.lstrip('/')}{qs}"
    return await _proxy_sports_upstream(request, target, rewrite_external=("manifest" in subpath or ".m3u8" in subpath))


@app.get("/api/sports/asset/{subpath:path}")
async def proxy_nuvio_sports_asset(request: Request, subpath: str):
    qs = f"?{request.url.query}" if request.url.query else ""
    target = f"{LIVE_SPORTS_URL}/{subpath.lstrip('/')}{qs}"
    try:
        async with httpx.AsyncClient(timeout=8.0, follow_redirects=True) as client:
            r = await client.get(target)
            if r.status_code == 200:
                return Response(
                    content=r.content,
                    media_type=r.headers.get("content-type") or "image/png",
                    headers={"Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*"},
                )
    except Exception:
        pass
    raise HTTPException(status_code=404, detail="Asset not found")


@app.get("/api/sports/stream/{channel_id}")
async def proxy_live_sports_stream(request: Request, channel_id: str):
    qs = f"?{request.url.query}" if request.url.query else ""
    target = f"{LIVE_SPORTS_URL}/stream/{urllib.parse.quote(channel_id, safe='')}{qs}"
    return await _proxy_sports_upstream(request, target)


@app.get("/api/sports/proxy/{subpath:path}")
async def proxy_live_sports_asset(request: Request, subpath: str):
    qs = f"?{request.url.query}" if request.url.query else ""
    target = f"{LIVE_SPORTS_URL}/proxy/{subpath}{qs}"
    return await _proxy_sports_upstream(request, target)


@app.get("/api/sports/poster/{poster_name}")
async def proxy_live_sports_poster(poster_name: str):
    target = f"{LIVE_SPORTS_URL}/poster/{urllib.parse.quote(poster_name, safe='')}"
    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            r = await client.get(target)
            if r.status_code == 200:
                return Response(
                    content=r.content,
                    status_code=200,
                    media_type=r.headers.get("content-type") or "image/svg+xml",
                    headers={"Cache-Control": "public, max-age=3600"},
                )
    except Exception:
        pass
    raise HTTPException(status_code=404, detail="Poster not found")


async def _resolve_torrent_streams(
    title: str,
    year: Optional[str],
    is_series: bool,
    season: int,
    episode: int,
    imdb_id: Optional[str],
    base_url: str,
    parent_subject_id: str = "",
    preferred_lang: Optional[str] = None,
) -> tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Tier-2 fallback: query local torrent-bridge for playable MP4/MKV HTTP streams + dubbed versions."""
    if not title:
        return [], []
    lang_key = (preferred_lang or "").strip().lower()
    cache_key = f"torrent_resolve_v8:{title.lower().strip()}:{year or ''}:{int(is_series)}:{season}:{episode}:{lang_key}"
    cached = app_cache.get(cache_key)
    if cached is not None:
        return cached.get("streams", []), cached.get("dubs", [])

    payload = {
        "title": title,
        "year": year,
        "type": "series" if is_series else "movie",
        "season": season if is_series else 0,
        "episode": episode if is_series else 0,
        "imdbId": imdb_id,
        "preferredLang": preferred_lang,
        "timeoutMs": 48000,
    }
    try:
        async with httpx.AsyncClient(timeout=50.0) as client:
            resp = await client.post(f"{TORRENT_BRIDGE_URL}/resolve", json=payload)
            if resp.status_code != 200:
                return [], []
            data = resp.json()
    except Exception:
        return [], []

    def _to_stream_list(raw_list):
        items: List[Dict[str, Any]] = []
        for item in raw_list or []:
            info_hash = item.get("infoHash")
            file_idx = item.get("fileIndex")
            if not info_hash or file_idx is None:
                continue
            q_str = str(item.get("quality") or "720p")
            q_val = 1080 if "1080" in q_str else (720 if "720" in q_str else 480)
            playback_mode = item.get("playbackMode") or ("hls_remux" if item.get("needsRemux") else "direct")
            raw_tracks = item.get("audioTracks") or []
            primary_idx = item.get("primaryAudioIndex")
            if primary_idx is None:
                primary_idx = int(raw_tracks[0]["index"]) if raw_tracks else 1
            if playback_mode == "hls_remux":
                stream_url = f"{base_url}/api/torrent/hls/{info_hash}/{file_idx}/{int(primary_idx)}/index.m3u8"
                fmt_str = "HLS"
            else:
                stream_url = f"{base_url}/api/torrent/stream/{info_hash}/{file_idx}"
                fmt_str = "MP4"
            items.append({
                "source": f"Cloud P2P ({item.get('source', 'Torrent')})",
                "format": fmt_str,
                "playback_mode": playback_mode,
                "quality": q_str,
                "quality_value": q_val,
                "resolution_tag": q_str,
                "url": stream_url,
                "info_hash": str(info_hash).lower(),
                "file_index": int(file_idx),
                "size_mb": round((item.get("size") or 0) / (1024 * 1024), 1),
                "codec": f"{item.get('videoCodec') or 'h264'}/{'aac' if playback_mode == 'hls_remux' else (item.get('audioCodec') or 'aac')}",
                "duration_sec": int(item.get("durationSec") or 0),
                "detected_language": item.get("detectedLanguage") or "unknown",
                "verification_status": "verified",
                "headers": {},
            })
        return items

    raw_streams = data.get("streams") or []
    out = _to_stream_list(raw_streams)
    raw_dubs = data.get("dubs") or []
    t2_dubs: List[Dict[str, Any]] = []
    if out and parent_subject_id:
        primary_raw = raw_streams[0] if raw_streams else {}
        primary_hash = str(primary_raw.get("infoHash") or "").lower()
        primary_lang = str(primary_raw.get("detectedLanguage") or "Original Audio")
        if primary_hash:
            orig_t2m_sid = f"t2m:{parent_subject_id}:{primary_hash}:{season if is_series else 0}:{episode if is_series else 0}"
            app_cache.set(f"t2magnet:{primary_hash}", {
                "magnet": primary_raw.get("magnet") or "",
                "quality": primary_raw.get("quality") or "720p",
                "language": primary_lang,
                "title": title,
                "year": year,
                "is_series": is_series,
                "season": season if is_series else 0,
                "episode": episode if is_series else 0,
                "imdb_id": imdb_id,
                "parent_subject_id": parent_subject_id,
                "is_original": True,
            }, ttl=21600)
        else:
            orig_t2m_sid = parent_subject_id

        # Stable Original Audio entry so user can switch back to exact original Tier-2 stream
        t2_dubs.append({
            "subject_id": orig_t2m_sid,
            "language": primary_lang,
            "lang_name": "Original Audio",
            "original": True,
            "source_kind": "t2m_torrent",
            "verification_status": "verified",
            "detail_path": "",
        })
        for d in raw_dubs:
            # Only publish dubs verified by Node's decode + language verification pipeline
            if d.get("verification_status") != "verified":
                continue
            d_hash = str(d.get("infoHash") or "").lower()
            d_lang = d.get("language")
            if not d_hash or not d_lang or d_hash == primary_hash:
                continue
            dub_sid = f"t2m:{parent_subject_id}:{d_hash}:{season if is_series else 0}:{episode if is_series else 0}"
            app_cache.set(f"t2magnet:{d_hash}", {
                "magnet": d.get("magnet"),
                "quality": d.get("quality") or "720p",
                "language": d_lang,
                "title": title,
                "year": year,
                "is_series": is_series,
                "season": season if is_series else 0,
                "episode": episode if is_series else 0,
                "imdb_id": imdb_id,
                "parent_subject_id": parent_subject_id,
                "is_original": False,
            }, ttl=21600)
            t2_dubs.append({
                "subject_id": dub_sid,
                "language": d_lang,
                "lang_name": _dub_display_label(d_lang) or f"{d_lang} Dub",
                "original": False,
                "source_kind": "t2m_torrent",
                "verification_status": "verified",
                "detail_path": "",
            })
        app_cache.set(f"t2dubs_v3:{parent_subject_id}:{season}:{episode}", t2_dubs, ttl=21600)

    if out:
        # Use shorter TTL when background dubs haven't populated yet so subsequent requests pick up verified Tier-2 dubs
        cache_ttl = 1800 if len(t2_dubs) > 1 else 120
        app_cache.set(cache_key, {"streams": out, "dubs": t2_dubs}, ttl=cache_ttl)
    return out, t2_dubs


@app.api_route("/api/torrent/hls/{info_hash}/{file_index}/{audio_index}/{file_name:path}", methods=["GET", "HEAD", "DELETE"])
async def proxy_torrent_hls(request: Request, info_hash: str, file_index: int, audio_index: int, file_name: str):
    """Proxy seekable VOD HLS playlists and segments from torrent-bridge."""
    if not re.fullmatch(r"[a-fA-F0-9]{32,40}|[a-zA-Z2-7]{32}", info_hash):
        raise HTTPException(status_code=400, detail="Invalid infoHash")
    if request.method == "DELETE":
        async with httpx.AsyncClient(timeout=5.0) as client:
            await client.delete(f"{TORRENT_BRIDGE_URL}/hls/{info_hash.lower()}_{file_index}")
        return {"ok": True}

    upstream_url = f"{TORRENT_BRIDGE_URL}/hls/{info_hash.lower()}/{file_index}/{audio_index}/{file_name}"
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.request(request.method, upstream_url)
            if resp.status_code != 200:
                raise HTTPException(status_code=resp.status_code, detail="HLS segment unavailable")
            ctype = "application/vnd.apple.mpegurl" if file_name.endswith(".m3u8") else "video/mp2t"
            return Response(
                content=resp.content,
                status_code=200,
                media_type=ctype,
                headers={"Cache-Control": "no-cache", "Access-Control-Allow-Origin": "*"},
            )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Torrent HLS proxy error: {exc}")


@app.api_route("/api/torrent/stream/{info_hash}/{file_index}", methods=["GET", "HEAD"])
async def proxy_torrent_stream(request: Request, info_hash: str, file_index: int, remux: int = 0):
    """Stream HTTP Range bytes from the local torrent-bridge microservice."""
    if not re.fullmatch(r"[a-fA-F0-9]{32,40}|[a-zA-Z2-7]{32}", info_hash):
        raise HTTPException(status_code=400, detail="Invalid infoHash")

    upstream_url = f"{TORRENT_BRIDGE_URL}/stream/{info_hash.lower()}/{file_index}"
    if remux:
        upstream_url += "?remux=1"

    req_headers = {}
    if "range" in request.headers:
        req_headers["Range"] = request.headers["range"]

    client = httpx.AsyncClient(timeout=httpx.Timeout(connect=5.0, read=60.0, write=10.0, pool=5.0))
    try:
        upstream_req = client.build_request(request.method, upstream_url, headers=req_headers)
        upstream_resp = await client.send(upstream_req, stream=True)
    except Exception as exc:
        await client.aclose()
        raise HTTPException(status_code=502, detail=f"Torrent bridge unavailable: {exc}")

    fwd_headers = {}
    for h in ("content-type", "content-length", "content-range", "accept-ranges", "cache-control"):
        if h in upstream_resp.headers:
            fwd_headers[h.title()] = upstream_resp.headers[h]

    async def _iter_bytes():
        try:
            async for chunk in upstream_resp.aiter_bytes(chunk_size=65536):
                yield chunk
        finally:
            await upstream_resp.aclose()
            await client.aclose()

    if request.method == "HEAD":
        await upstream_resp.aclose()
        await client.aclose()
        return Response(status_code=upstream_resp.status_code, headers=fwd_headers)

    return StreamingResponse(
        _iter_bytes(),
        status_code=upstream_resp.status_code,
        headers=fwd_headers,
    )


@app.get("/api/dubs/{subject_id}")
async def get_background_dubs(
    subject_id: str,
    title: str = "",
    year: str = "",
    se: int = 0,
    ep: int = 0,
    type: str = "movie",
):
    is_ser = (type.lower() in ("series", "tv series")) or se > 0 or ep > 0
    s_num = se or (1 if is_ser else 0)
    e_num = ep or (1 if is_ser else 0)
    existing = list(app_cache.get(f"t2dubs_v3:{subject_id}:{s_num}:{e_num}") or [])
    if len(existing) > 1:
        return {"subject_id": subject_id, "dubs": existing}
    if not title:
        meta = app_cache.get(f"details:{subject_id}") or app_cache.get(f"card:{subject_id}") or {}
        title = meta.get("title") or ""
        year = year or str(meta.get("release_date") or "")[:4]
    if not title:
        return {"subject_id": subject_id, "dubs": existing}
    try:
        async with httpx.AsyncClient(timeout=18.0) as client:
            r = await client.get(f"{TORRENT_BRIDGE_URL}/dubs", params={
                "title": title,
                "year": year,
                "type": "series" if is_ser else "movie",
                "season": s_num if is_ser else 0,
                "episode": e_num if is_ser else 0,
            })
            raw_dubs = r.json().get("dubs", []) if r.status_code == 200 else []
    except Exception:
        raw_dubs = []

    seen_sids = {str(d.get("subject_id")) for d in existing if d.get("subject_id")}
    seen_langs = {str(d.get("language", "")).lower() for d in existing if d.get("language")}
    for d in raw_dubs:
        if d.get("verification_status") != "verified":
            continue
        d_hash = str(d.get("infoHash") or "").lower()
        d_lang = str(d.get("language") or "").strip()
        if not d_hash or not d_lang or d_lang.lower() in seen_langs:
            continue
        dub_sid = f"t2m:{subject_id}:{d_hash}:{s_num if is_ser else 0}:{e_num if is_ser else 0}"
        if dub_sid in seen_sids:
            continue
        app_cache.set(f"t2magnet:{d_hash}", {
            "magnet": d.get("magnet"),
            "quality": d.get("quality") or "720p",
            "language": d_lang,
            "title": title,
            "year": year,
            "is_series": is_ser,
            "season": s_num if is_ser else 0,
            "episode": e_num if is_ser else 0,
            "parent_subject_id": subject_id,
            "is_original": False,
        }, ttl=21600)
        existing.append({
            "subject_id": dub_sid,
            "language": d_lang,
            "lang_name": _dub_display_label(d_lang) or f"{d_lang} Dub",
            "original": False,
            "source_kind": "t2m_torrent",
            "verification_status": "verified",
            "detail_path": "",
        })
        seen_sids.add(dub_sid)
        seen_langs.add(d_lang.lower())
    if existing:
        app_cache.set(f"t2dubs_v3:{subject_id}:{s_num}:{e_num}", existing, ttl=21600)
    return {"subject_id": subject_id, "dubs": existing}


@app.get("/api/stream/{subject_id}")
async def get_streams(request: Request, subject_id: str, response: Response, se: int = 0, ep: int = 0, detail_path: Optional[str] = None, _bust: Optional[str] = None, strict: int = 0, prefer_tier2: int = 0):
    if not subject_id or subject_id == "None":
        raise HTTPException(status_code=400, detail="Invalid subject ID")

    # Fast path for Tier-2 Torrent Dub selection (t2m:{parent_sid}:{info_hash}:{se}:{ep})
    if subject_id.startswith("t2m:"):
        parts = subject_id.split(":")
        if len(parts) < 5:
            raise HTTPException(status_code=400, detail="Malformed t2m subject ID")
        parent_sid, d_hash = parts[1], parts[2].lower()
        d_se, d_ep = int(parts[3] or 0), int(parts[4] or 0)
        # Allow caller se/ep override when switching episodes on a series
        if se > 0 or ep > 0:
            d_se, d_ep = se, ep
        meta = app_cache.get(f"t2magnet:{d_hash}") or {}
        proto = request.headers.get("x-forwarded-proto") or request.url.scheme or "https"
        host = request.headers.get("host") or "movieverse.click"
        req_base_url = f"{proto}://{host}"
        pref_lang_val = None if meta.get("is_original") else meta.get("language")
        try:
            async with httpx.AsyncClient(timeout=40.0) as client:
                r = await client.post(f"{TORRENT_BRIDGE_URL}/resolve-magnet", json={
                    "magnet": meta.get("magnet"),
                    "infoHash": d_hash,
                    "season": d_se,
                    "episode": d_ep,
                    "isSeries": bool(meta.get("is_series") or d_se > 0 or d_ep > 0),
                    "preferredLang": pref_lang_val,
                    "quality": meta.get("quality") or "720p",
                    "source": f"Dub ({meta.get('language', 'Torrent')})",
                    "timeoutMs": 35000,
                })
                rdata = r.json() if r.status_code == 200 else {}
        except Exception as exc:
            rdata = {"ok": False, "reason": f"bridge_error:{exc}", "streams": []}
        dub_streams = []
        for item in rdata.get("streams") or []:
            ih = item.get("infoHash")
            fi = item.get("fileIndex")
            if not ih or fi is None:
                continue
            q_str = str(item.get("quality") or "720p")
            playback_mode = item.get("playbackMode") or ("hls_remux" if item.get("needsRemux") else "direct")
            raw_tracks = item.get("audioTracks") or []
            first_idx = item.get("primaryAudioIndex")
            if first_idx is None:
                first_idx = int(raw_tracks[0]["index"]) if raw_tracks else 1
            if playback_mode == "hls_remux":
                d_url = f"{req_base_url}/api/torrent/hls/{ih}/{fi}/{int(first_idx)}/index.m3u8"
                fmt_str = "HLS"
            else:
                d_url = f"{req_base_url}/api/torrent/stream/{ih}/{fi}"
                fmt_str = "MP4"
            dub_streams.append({
                "source": f"Cloud P2P ({meta.get('language', 'Dub')})",
                "format": fmt_str,
                "playback_mode": playback_mode,
                "quality": q_str,
                "quality_value": 1080 if "1080" in q_str else 720,
                "resolution_tag": q_str,
                "url": d_url,
                "info_hash": str(ih).lower(),
                "file_index": int(fi),
                "size_mb": round((item.get("size") or 0) / (1024 * 1024), 1),
                "codec": "h264/aac",
                "duration_sec": int(item.get("durationSec") or 0),
                "verification_status": "verified",
                "headers": {},
            })
        cached_dubs = app_cache.get(f"t2dubs_v3:{parent_sid}:{d_se}:{d_ep}") or []
        return {
            "subject_id": subject_id,
            "requested_subject_id": subject_id,
            "resolved_subject_id": subject_id if dub_streams else None,
            "strict_mode": True,
            "season": d_se,
            "episode": d_ep,
            "count": len(dub_streams),
            "streams": dub_streams,
            "dubs": cached_dubs,
            "verification_status": "verified" if dub_streams else "unavailable",
            "reason": rdata.get("reason") or ("media_successfully_verified" if dub_streams else "requested_language_unavailable"),
            "title": meta.get("title"),
            "cover": None,
            "coming_soon": False,
            "trailer_url": None,
            "imdb_id": meta.get("imdb_id"),
            "fallback_servers": [],
            "token": "",
            "detail_path": "",
        }

    response.headers["Cache-Control"] = "public, max-age=60"

    try:
        # If cache-bust requested, delete cached streams so we get fresh signed URLs
        if _bust:
            app_cache.delete_prefix(f"streams:{subject_id}:")

        client_ip = request.headers.get("cf-connecting-ip") or request.headers.get("x-forwarded-for") or (request.client.host if request.client else None)
        if client_ip and "," in client_ip:
            client_ip = client_ip.split(",")[0].strip()
        server_ip_env = os.getenv("SERVER_IP", "")
        if not client_ip or client_ip in ("127.0.0.1", "localhost", server_ip_env) or client_ip.startswith("10.") or client_ip.startswith("192.168."):
            client_ip = "154.208.51.69"

        loop = asyncio.get_event_loop()
        # Concurrently fetch streams and details in thread pool for 2x faster stream load time
        # For details: first check the card cache (populated by feed), only hit upstream if cache miss
        def _get_details_with_card_fallback(sid: str):
            # Check details cache first (fastest path)
            cached_det = app_cache.get(f"details:{sid}")
            if cached_det and cached_det.get("title"):
                return cached_det
            # For IMDb tt* IDs (Cinemeta search results on geo-blocked VPS),
            # skip the native API (which returns 400 for non-numeric subject IDs)
            # and go straight to Cinemeta for metadata.
            if sid.startswith("tt"):
                for cat in ("movie", "series"):
                    try:
                        c_url = f"https://v3-cinemeta.strem.io/meta/{cat}/{sid}.json"
                        c_resp = httpx.get(c_url, headers={"User-Agent": "Mozilla/5.0"}, timeout=5)
                        if c_resp.status_code == 200:
                            c_meta = c_resp.json().get("meta", {})
                            if c_meta and c_meta.get("name"):
                                m_is_ser = (cat == "series" or c_meta.get("type") == "series")
                                c_genres = c_meta.get("genres", [])
                                det = {
                                    "subject_id": sid,
                                    "original_subject_id": sid,
                                    "imdb_id": sid,
                                    "title": c_meta.get("name"),
                                    "subject_type": 2 if m_is_ser else 1,
                                    "type": "TV Series" if m_is_ser else "Movie",
                                    "description": c_meta.get("description") or f"Watch {c_meta.get('name')} in HD online streaming.",
                                    "release_date": str(c_meta.get("year") or c_meta.get("releaseInfo") or "2026")[:4],
                                    "coming_soon": False,
                                    "duration": c_meta.get("runtime", "2h"),
                                    "duration_formatted": c_meta.get("runtime", "2h"),
                                    "imdb_rating": str(c_meta.get("imdbRating") or "7.5"),
                                    "genre": ", ".join(c_genres) if isinstance(c_genres, list) else str(c_meta.get("genre", "Drama")),
                                    "cover": normalize_cover(c_meta.get("poster")),
                                    "backdrop": normalize_cover(c_meta.get("background") or c_meta.get("poster")),
                                    "detail_path": None,
                                    "dubs": [],
                                    "seasons": []
                                }
                                # Also harvest any available dubs for this title from MovieBox
                                try:
                                    mbox_hits = engine.search(c_meta.get("name"), per_page=10)
                                    tt_dubs = []
                                    matched_sid = None
                                    matched_dpath = None
                                    for hit in mbox_hits:
                                        h_sid = str(hit.get("subject_id") or "")
                                        if not h_sid or h_sid.startswith("tt"):
                                            continue
                                        if not matched_sid and _is_sibling_title_match(c_meta.get("name") or "", hit.get("title") or ""):
                                            matched_sid = h_sid
                                            matched_dpath = hit.get("detail_path")
                                        for hd in hit.get("dubs", []):
                                            if not any(x.get("subject_id") == hd.get("subject_id") for x in tt_dubs):
                                                tt_dubs.append(hd)
                                        h_tag = _audio_label_from_title(hit.get("title") or "")
                                        if h_tag and not any(x.get("subject_id") == h_sid for x in tt_dubs):
                                            _append_dub(tt_dubs, h_sid, h_tag)
                                    if matched_sid:
                                        det["matched_subject_id"] = matched_sid
                                        if matched_dpath:
                                            det["detail_path"] = matched_dpath
                                    if tt_dubs:
                                        det["dubs"] = tt_dubs
                                except Exception:
                                    pass
                                app_cache.set(f"details:{sid}", det, ttl=86400)
                                return det
                    except Exception:
                        pass
                return app_cache.get(f"card:{sid}") or None
            try:
                det = engine.get_details(sid)
                if det and det.get("title"):
                    return det
            except Exception:
                pass
            return app_cache.get(f"card:{sid}") or None

        # Fast path: if cached card/details already shows this is a TV series and se/ep=0, start directly at S1E1
        init_se, init_ep = se, ep
        if init_se == 0 and init_ep == 0:
            known_meta = app_cache.get(f"details:{subject_id}") or app_cache.get(f"card:{subject_id}")
            if known_meta and (known_meta.get("subject_type") == 2 or known_meta.get("type") in ("Series", "TV Series")):
                init_se, init_ep = 1, 1

        streams_fut = loop.run_in_executor(_bg_executor, lambda: engine.get_streams(subject_id, season=init_se, episode=init_ep, detail_path=detail_path, client_ip=client_ip))
        details_fut = loop.run_in_executor(_bg_executor, lambda: _get_details_with_card_fallback(subject_id))
        streams_res, details_res = await asyncio.gather(streams_fut, details_fut, return_exceptions=True)

        streams = streams_res if isinstance(streams_res, list) else []
        details = details_res if isinstance(details_res, dict) else None

        # If se=0 and ep=0 returned no streams, check if this subject is a TV series (Season 1 Episode 1)
        local_se, local_ep = init_se, init_ep
        if not streams and init_se == 0 and init_ep == 0:
            try:
                s1_streams = await loop.run_in_executor(_bg_executor, lambda: engine.get_streams(subject_id, season=1, episode=1, detail_path=detail_path, client_ip=client_ip))
                if s1_streams:
                    streams = s1_streams
                    local_se = 1
                    local_ep = 1
            except Exception:
                pass
        else:
            local_se, local_ep = se, ep

        try:
            if details and is_adult_content(details):
                raise HTTPException(status_code=404, detail="Title not found")
            dubs = details.get("dubs", []) if details else []

            # KEY FIX: if this subject_id is a dub child of another subject,
            # the details/dubs list from get_details() will only have itself
            # (or at most the siblings it discovered for itself).  Look up the
            # parent's unified dubs list which was built when the original title
            # was first opened, and return that instead.
            parent_id = app_cache.get(f"dub_parent_v2:{subject_id}") or app_cache.get(f"dub_parent:{subject_id}")
            if parent_id and parent_id != subject_id:
                parent_dubs = app_cache.get(f"unified_dubs_v2:{parent_id}") or app_cache.get(f"unified_dubs_v2:{subject_id}")
                if parent_dubs and len(parent_dubs) > len(dubs):
                    dubs = parent_dubs
                elif not parent_dubs:
                    try:
                        p_det = engine.get_details(parent_id)
                        if p_det and p_det.get("dubs") and len(p_det["dubs"]) > len(dubs):
                            dubs = p_det["dubs"]
                    except Exception:
                        pass

            if not dubs or (len(dubs) <= 1 and not app_cache.get(f"unified_dubs_done_v2:{subject_id}")):
                cached_unified = app_cache.get(f"unified_dubs_v2:{subject_id}")
                if cached_unified and len(cached_unified) > len(dubs):
                    dubs = cached_unified
                elif not details or not details.get("dubs"):
                    cached_unified = app_cache.get(f"unified_dubs_v2:{subject_id}")
                    if cached_unified and len(cached_unified) > len(dubs):
                        dubs = cached_unified
                    else:
                        # Warm audio dubs in background so /api/stream never blocks playback startup
                        d_path = detail_path or (details and details.get("detail_path")) or app_cache.get(f"detail_path:{subject_id}")
                        _bg_executor.submit(engine.discover_all_audio_versions, subject_id, details, d_path)
            title = details.get("title") if details else None
            cover = details.get("cover") if details else None
            is_coming_soon = bool(details and details.get("coming_soon") and len(streams) == 0)
            trailer_url = details.get("trailer_url") if details else None
            det_type = details.get("type", "") if details else ""
            det_release = str(details.get("release_date") or "")[:4] or None if details else None
        except HTTPException:
            raise
        except Exception:
            dubs = []
            title = None
            cover = None
            is_coming_soon = False
            trailer_url = None
            det_type = ""
            det_release = None

        # If details unavailable (upstream 406/block), fall back to card cache
        if not title:
            card = app_cache.get(f"card:{subject_id}")
            if card:
                title = card.get("title")
                cover = cover or card.get("cover")
                det_type = det_type or card.get("type") or "Movie"
                det_release = det_release or str(card.get("year") or "")[:4] or None

        # Check cache for IMDB/fallback servers first (avoids the slow 13s Cinemeta call)
        imdb_id = None
        fallback_servers = []
        if details and (details.get("subject_type") == 1 or det_type == "Movie"):
            local_se = 0
            local_ep = 0
            is_ser = False
        else:
            is_ser = bool(det_type in ("Series", "TV Series") or (details and details.get("subject_type") == 2) or local_se > 0 or local_ep > 0)
            if is_ser and se == 0 and ep == 0 and not (local_se == 1 and local_ep == 1 and streams):
                local_se, local_ep = 1, 1
                try:
                    s1_streams = await loop.run_in_executor(_bg_executor, lambda: engine.get_streams(subject_id, season=1, episode=1, detail_path=detail_path, client_ip=client_ip))
                    if s1_streams:
                        streams = s1_streams
                except Exception:
                    pass

        # Auto-Failover across MovieBox Audio Versions (e.g., Coolie / Drishyam -> Drishyam [Hindi])
        # ONLY when NOT in strict version-selection mode (strict=1 forbids substituting another language).
        strict_mode = bool(strict)
        requested_subject_id = subject_id
        resolved_subject_id = subject_id if streams else None
        resolved_language = None
        if len(streams) == 0 and not is_coming_soon and not strict_mode:
            if not dubs or len(dubs) <= 1:
                try:
                    d_path = detail_path or (details and details.get("detail_path")) or app_cache.get(f"detail_path:{subject_id}")
                    discovered = await asyncio.wait_for(
                        loop.run_in_executor(
                            _bg_executor,
                            lambda: engine.discover_all_audio_versions(subject_id, details, d_path)
                        ),
                        timeout=6.0,
                    )
                    if discovered:
                        dubs = discovered
                except Exception:
                    pass

            candidate_dubs = [
                d for d in (dubs or [])
                if d.get("subject_id")
                and str(d.get("subject_id")) != str(subject_id)
                and not str(d.get("subject_id")).startswith("t2m:")
            ]
            if candidate_dubs:
                def _dub_prio(d: Dict[str, Any]) -> int:
                    lang = f"{d.get('language', '')} {d.get('lang_name', '')}".lower()
                    if "english" in lang or lang.strip() == "en":
                        return 0
                    if "hindi" in lang or lang.strip() == "hi":
                        return 1
                    if "urdu" in lang or lang.strip() == "ur":
                        return 2
                    return 3

                candidate_dubs.sort(key=_dub_prio)
                probe_list = candidate_dubs[:6]
                probe_futs = [
                    loop.run_in_executor(
                        _bg_executor,
                        lambda d_sid=str(d["subject_id"]): engine.get_streams(
                            d_sid, season=local_se, episode=local_ep, client_ip=client_ip
                        )
                    )
                    for d in probe_list
                ]
                try:
                    probe_results = await asyncio.wait_for(
                        asyncio.gather(*probe_futs, return_exceptions=True),
                        timeout=6.0,
                    )
                except Exception:
                    probe_results = []
                for d, res in zip(probe_list, probe_results):
                    if isinstance(res, list) and len(res) > 0:
                        streams = res
                        resolved_subject_id = str(d["subject_id"])
                        resolved_language = str(d.get("lang_name") or d.get("language") or "Alternate Audio").strip()
                        app_cache.set(f"resolved_dub:{subject_id}", resolved_subject_id, ttl=3600)
                        break

        # If current subject (tt* OR a broken/empty MovieBox entry like a misspelled/dead duplicate) has 0 direct streams,
        # auto-switch to a working sibling MovieBox subject (first checking learned preferred_sibling + stored sibling_ids).
        if len(streams) == 0 and title and (not is_coming_soon or subject_id.startswith("tt")) and not strict_mode:
            try:
                import difflib as _dl
                clean_q_title = _normalize_search_text(title)
                q_seq_tok = _extract_sequel_token(clean_q_title)
                pre_sid = details.get("matched_subject_id") if details else None
                pre_dpath = details.get("detail_path") if details else None

                # 1. Fast failover via learned preferred_sibling & stored sibling_ids from search
                fast_cands: List[str] = []
                learned_sib = app_cache.get(f"preferred_sibling:{subject_id}")
                if learned_sib and str(learned_sib) != str(subject_id):
                    fast_cands.append(str(learned_sib))
                for s_id in (app_cache.get(f"sibling_ids:{subject_id}") or []):
                    if s_id and str(s_id) != str(subject_id) and str(s_id) not in fast_cands:
                        fast_cands.append(str(s_id))
                if pre_sid and str(pre_sid) != str(subject_id) and str(pre_sid) not in fast_cands:
                    fast_cands.append(str(pre_sid))

                for cand_sid in fast_cands[:3]:
                    if str(cand_sid).startswith("tt"):
                        continue
                    c_dpath = (pre_dpath if str(cand_sid) == str(pre_sid) else None) or app_cache.get(f"detail_path:{cand_sid}")
                    if not resolved_subject_id or str(resolved_subject_id).startswith("tt"):
                        resolved_subject_id = str(cand_sid)
                        if c_dpath and not detail_path:
                            detail_path = c_dpath
                    h_streams = await asyncio.wait_for(
                        loop.run_in_executor(
                            _bg_executor,
                            lambda sid_val=str(cand_sid), dpath_val=c_dpath: engine.get_streams(
                                sid_val, season=local_se, episode=local_ep, detail_path=dpath_val, client_ip=client_ip
                            )
                        ),
                        timeout=8.0,
                    )
                    if h_streams:
                        streams = h_streams
                        resolved_subject_id = str(cand_sid)
                        if c_dpath:
                            detail_path = c_dpath
                        app_cache.set(f"preferred_sibling:{subject_id}", str(cand_sid), ttl=86400)
                        break

                if not streams:
                    mb_hits = await asyncio.wait_for(
                        loop.run_in_executor(
                            _bg_executor,
                            lambda: engine.search(clean_q_title or title, page=1, per_page=12, client_ip=client_ip)
                        ),
                        timeout=8.0,
                    )
                    for h in (mb_hits or [])[:5]:
                        h_sid = str(h.get("subject_id") or "")
                        h_title = h.get("title") or ""
                        if not h_sid or h_sid.startswith("tt") or h_sid == str(subject_id) or h_sid in fast_cands:
                            continue
                        h_norm = _normalize_search_text(h_title)
                        if q_seq_tok and _extract_sequel_token(h_norm) != q_seq_tok:
                            continue
                        # Never cross-match remakes/different-decade movies (e.g. The Exorcist 1973 vs The Exorcists 2023)
                        h_year = str(h.get("release_date") or "")[:4]
                        if det_release and det_release.isdigit() and h_year.isdigit():
                            if abs(int(det_release) - int(h_year)) > 3:
                                continue
                        # For tt* IMDb entries, require _is_sibling_title_match (no plural-mismatch like Exorcist -> Exorcists)
                        if subject_id.startswith("tt"):
                            is_match = _is_sibling_title_match(title, h_title)
                        else:
                            is_match = _is_sibling_title_match(title, h_title) or (
                                bool(clean_q_title) and bool(h_norm) and _dl.SequenceMatcher(None, clean_q_title, h_norm).ratio() >= 0.82
                            )
                        if not is_match:
                            continue
                        if not resolved_subject_id or str(resolved_subject_id).startswith("tt"):
                            resolved_subject_id = h_sid
                            if h.get("detail_path") and not detail_path:
                                detail_path = h.get("detail_path")
                        h_streams = await asyncio.wait_for(
                            loop.run_in_executor(
                                _bg_executor,
                                lambda sid_val=h_sid, dpath_val=h.get("detail_path"): engine.get_streams(
                                    sid_val, season=local_se, episode=local_ep, detail_path=dpath_val, client_ip=client_ip
                                )
                            ),
                            timeout=8.0,
                        )
                        if h_streams:
                            streams = h_streams
                            resolved_subject_id = h_sid
                            if h.get("detail_path"):
                                detail_path = h.get("detail_path")
                            app_cache.set(f"preferred_sibling:{subject_id}", h_sid, ttl=86400)
                            break
            except Exception:
                pass

        # Tier-2 Unified Fallback: if MovieBox returned 0 streams (or prefer_tier2=1), try local torrent-bridge
        if (len(streams) == 0 or prefer_tier2) and title and not is_coming_soon and not strict_mode:
            if prefer_tier2:
                streams = []
            proto = request.headers.get("x-forwarded-proto") or request.url.scheme or "https"
            host = request.headers.get("host") or "movieverse.click"
            req_base_url = f"{proto}://{host}"
            t2_imdb = imdb_id or (subject_id if subject_id.startswith("tt") else None) or (details.get("imdb_id") if details else None)
            m_tag = re.search(r"\[([^\]]+)\]", str(title or ""))
            pref_lang = m_tag.group(1).strip() if m_tag else None
            if pref_lang and str(pref_lang).lower() in ("original", "original audio", "english", "dual", "dual audio"):
                pref_lang = None
            torrent_streams, t2_dubs = await _resolve_torrent_streams(
                title=title,
                year=det_release,
                is_series=is_ser,
                season=local_se or 1,
                episode=local_ep or 1,
                imdb_id=t2_imdb,
                base_url=req_base_url,
                parent_subject_id=subject_id,
                preferred_lang=pref_lang,
            )
            if torrent_streams:
                streams.extend(torrent_streams)
            if t2_dubs:
                existing_langs = {str(d.get("language", "")).lower() for d in dubs}
                for td in t2_dubs:
                    if td["language"].lower() not in existing_langs:
                        dubs.append(td)

        # Cloud S2/S3 iframe fallback servers disabled; all playback routes through S1 Direct + Tier-2
        imdb_id = (
            (subject_id if subject_id.startswith("tt") else None)
            or (details.get("imdb_id") if details and str(details.get("imdb_id", "")).startswith("tt") else None)
        )
        fallback_servers = []

        resolved_detail_path = detail_path or app_cache.get(f"detail_path:{subject_id}")
        if not resolved_detail_path:
            card = app_cache.get(f"card:{subject_id}")
            if card and card.get("detail_path"):
                resolved_detail_path = card["detail_path"]

        token_str = ""
        try:
            token_str = engine.bootstrap_web_token() or DEFAULT_WEB_TOKEN
        except Exception:
            token_str = DEFAULT_WEB_TOKEN

        if not streams:
            response.headers["Cache-Control"] = "no-store"

        # Deduplicate dubs ONLY by subject_id so all distinct audio versions (Original + Dubs) appear
        if dubs:
            _LANG_NAMES = {
                "hi": "Hindi", "ur": "Urdu", "en": "English", "ta": "Tamil",
                "te": "Telugu", "ml": "Malayalam", "bn": "Bengali", "pa": "Punjabi",
                "ko": "Korean", "ja": "Japanese", "zh": "Chinese", "es": "Spanish",
                "fr": "French", "de": "German", "ar": "Arabic", "ru": "Russian",
                "pt": "Portuguese", "ptbr": "Portuguese (Brazil)", "id": "Indonesian",
            }
            clean_dubs = []
            seen_dub_sids = set()
            for d in dubs:
                d_sid = str(d.get("subject_id") or "")
                if not d_sid or d_sid in seen_dub_sids:
                    continue
                d_code = str(d.get("language") or "").lower().strip()
                d_name = str(d.get("lang_name") or d.get("language") or "Audio").strip()
                if d.get("original") and d_code in _LANG_NAMES and d_name.lower() in ("original", "original audio"):
                    d_name = f"{_LANG_NAMES[d_code]} (Original)"
                seen_dub_sids.add(d_sid)
                d_copy = dict(d)
                d_copy["lang_name"] = d_name
                if not d_copy.get("language"):
                    d_copy["language"] = d_name
                clean_dubs.append(d_copy)
            dubs = clean_dubs

        return {
            "subject_id": subject_id,
            "requested_subject_id": requested_subject_id,
            "resolved_subject_id": resolved_subject_id,
            "resolved_language": resolved_language,
            "strict_mode": strict_mode,
            "verification_status": "verified" if streams else "unavailable",
            "reason": ("media_successfully_verified" if streams else ("requested_version_unavailable" if strict_mode else "no_streams_available")),
            "season": local_se,
            "episode": local_ep,
            "count": len(streams),
            "streams": streams,
            "dubs": dubs,
            "title": title,
            "cover": cover,
            "coming_soon": is_coming_soon,
            "trailer_url": trailer_url,
            "imdb_id": imdb_id,
            "fallback_servers": fallback_servers,
            "token": token_str,
            "detail_path": resolved_detail_path or ""
        }
    except HTTPException:
        raise
    except Exception as exc:
        import traceback
        traceback.print_exc()
        token_str = ""
        try:
            token_str = engine.bootstrap_web_token() or DEFAULT_WEB_TOKEN
        except Exception:
            token_str = DEFAULT_WEB_TOKEN

        if not streams:
            response.headers["Cache-Control"] = "no-store"
        return {
            "subject_id": subject_id,
            "season": se,
            "episode": ep,
            "count": 0,
            "streams": [],
            "dubs": [],
            "title": None,
            "cover": None,
            "coming_soon": False,
            "trailer_url": None,
            "imdb_id": None,
            "fallback_servers": [],
            "token": token_str,
            "detail_path": detail_path or app_cache.get(f"detail_path:{subject_id}") or "",
            "error": str(exc),
        }

@app.get("/api/token")
def get_engine_token():
    try:
        return {"token": engine.bootstrap_token(), "ok": True}
    except Exception as e:
        return {"token": "", "ok": False, "error": str(e)}

@app.get("/api/stream/{subject_id}/captions")
async def get_captions(response: Response, subject_id: str, se: int = 0, ep: int = 0, stream_id: Optional[str] = None):
    add_cache_headers(response, max_age=86400, stale_while_revalidate=3600)
    cache_key = f"captions:{subject_id}:{se}:{ep}"
    cached = app_cache.get(cache_key)
    if cached is not None and isinstance(cached, dict) and cached.get("count", 0) > 0:
        return cached

    loop = asyncio.get_event_loop()
    subs = []
    try:
        raw_subs = await asyncio.wait_for(
            loop.run_in_executor(_bg_executor, lambda: engine.get_subtitles(subject_id, stream_id=stream_id, season=se, episode=ep)),
            timeout=4.0
        )
        for s in (raw_subs or []):
            u = s.get("url") or ""
            if "/other/" in u or "aa348f2541d13ffe" in u:
                continue
            try:
                sz = int(s.get("size") or 0)
                if 0 < sz < 500:
                    continue
            except Exception:
                pass
            subs.append(s)
    except Exception:
        pass

    def is_genuine_eng(s):
        lang = (s.get("language") or "").lower()
        code = (s.get("code") or "").lower()
        if "pk" in lang or "notice" in lang:
            return False
        return "eng" in lang or (code == "en" and "pk" not in lang)

    has_english = any(is_genuine_eng(s) for s in subs)
    if not has_english:
        try:
            cached_det = app_cache.get(f"details:{subject_id}")
            title = (cached_det.get("title") if cached_det else None)
            year = str(cached_det.get("release_date") or "")[:4] if cached_det and cached_det.get("release_date") else None
            imdb_id = cached_det.get("imdb_id") if cached_det else None

            if not title:
                details = await asyncio.wait_for(
                    loop.run_in_executor(_bg_executor, lambda: engine.get_details(subject_id)),
                    timeout=3.0
                )
                if details:
                    title = details.get("title")
                    year = str(details.get("release_date") or "")[:4] or None
                    imdb_id = details.get("imdb_id")

            if title:
                online_res = await asyncio.wait_for(
                    loop.run_in_executor(_bg_executor, lambda: search_online_subtitles(title=title, year=year, imdb_id=imdb_id, se=se, ep=ep, lang="en")),
                    timeout=8.0
                )
                online_subs = (online_res or {}).get("subtitles") or []
                if online_subs:
                    best = online_subs[0]
                    subs.insert(0, {
                        "id": f"online_{best['id']}",
                        "language": "English (Auto-Matched)",
                        "code": "en",
                        "url": best["proxy_url"],
                        "filename": best.get("filename", "English.srt")
                    })
        except Exception:
            pass

    # Deduplicate subtitles by URL and normalized language so "English" never repeats 5x
    deduped_subs = []
    seen_sub_urls = set()
    seen_sub_langs = set()
    for s in subs:
        u = (s.get("url") or "").strip()
        if not u or u in seen_sub_urls:
            continue
        raw_lang = (s.get("language") or s.get("code") or "Unknown").strip()
        norm_lang = re.sub(r'\s*\(.*?\)', '', raw_lang).strip().lower()
        if norm_lang in seen_sub_langs:
            continue
        seen_sub_urls.add(u)
        seen_sub_langs.add(norm_lang)
        deduped_subs.append(s)
    subs = deduped_subs

    res = {
        "subject_id": subject_id,
        "season": se,
        "episode": ep,
        "count": len(subs),
        "captions": subs
    }
    if len(subs) > 0:
        app_cache.set(cache_key, res, ttl=86400)
    return res

@app.get("/api/subtitles/online")
def search_online_subtitles(title: str = Query(..., min_length=1), year: Optional[str] = None, imdb_id: Optional[str] = None, se: int = 0, ep: int = 0, lang: Optional[str] = None):
    headers = {"User-Agent": "TemporaryUserAgent"}
    
    # Strip dub annotations like [Hindi], (Dubbed), "Hindi dubbed", etc. from title for accurate subtitle matching
    clean_title = re.sub(r'[\[\(].*?[\]\)]', '', title).strip()
    clean_title = re.sub(r'\b(?:hindi|tamil|telugu|kannada|malayalam|bengali|marathi|punjabi|urdu|korean|japanese|spanish|french|german|italian|chinese|russian|arabic|portuguese|english|dual audio|multi audio)\s*(?:dub|dubbed|audio)?\b', '', clean_title, flags=re.I).strip()
    clean_title = re.sub(r'\b(?:dubbed|dub|subbed|sub)\b', '', clean_title, flags=re.I).strip()
    clean_title = re.sub(r'\s+', ' ', clean_title).strip()
    
    # Auto-resolve exact IMDb ID using Title + Year if not provided
    if not imdb_id and clean_title:
        try:
            resolved = resolve_imdb_id(clean_title, year=year, is_series=(se > 0 or ep > 0))
            if resolved:
                imdb_id = resolved
        except Exception:
            pass

    url = None
    if imdb_id:
        num = imdb_id.lower().replace("tt", "").strip()
        if num.isdigit():
            if se > 0 and ep > 0:
                url = f"https://rest.opensubtitles.org/search/episode-{ep}/imdbid-{num}/season-{se}/sublanguageid-all"
            else:
                url = f"https://rest.opensubtitles.org/search/imdbid-{num}/sublanguageid-all"
    if not url:
        query_str = f"{clean_title} {year}".strip() if year else clean_title
        safe_q = urllib.parse.quote(query_str)
        url = f"https://rest.opensubtitles.org/search/query-{safe_q}/sublanguageid-all"

    results = []
    seen = set()

    def _parse_items(items):
        for item in items:
            dl = item.get("SubDownloadLink")
            if not dl or dl in seen:
                continue
            seen.add(dl)
            lan_name = item.get("LanguageName") or "English"
            lan_code = item.get("SubLanguageID") or "en"
            if lang and lang.lower() != "all" and lan_code.lower() != lang.lower() and lang.lower() not in lan_name.lower():
                continue
            
            try:
                dl_count = int(item.get("SubDownloadsCnt") or 0)
            except Exception:
                dl_count = 0
            try:
                rating_val = float(item.get("SubRating") or 0)
            except Exception:
                rating_val = 0.0

            results.append({
                "id": str(item.get("IDSubtitleFile") or len(results) + 1),
                "language": lan_name,
                "code": lan_code,
                "filename": item.get("SubFileName") or f"{clean_title}.srt",
                "downloads": str(dl_count),
                "downloads_num": dl_count,
                "rating": str(item.get("SubRating") or "0"),
                "rating_num": rating_val,
                "download_url": dl,
                "proxy_url": f"/api/proxy/online-caption?url={urllib.parse.quote(dl)}"
            })

    try:
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=10) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
            if isinstance(data, list):
                _parse_items(data)
    except Exception:
        pass

    # If imdb_id search returned no results, retry with clean title query
    if not results and imdb_id and clean_title:
        try:
            query_str = f"{clean_title} {year}".strip() if year else clean_title
            safe_q = urllib.parse.quote(query_str)
            fallback_url = f"https://rest.opensubtitles.org/search/query-{safe_q}/sublanguageid-all"
            req = urllib.request.Request(fallback_url, headers=headers)
            with urllib.request.urlopen(req, timeout=10) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
                if isinstance(data, list):
                    _parse_items(data)
        except Exception:
            pass

    # Sort subtitles by rating and download count so top match is always highest quality
    results.sort(key=lambda x: (x.get("rating_num", 0), x.get("downloads_num", 0)), reverse=True)

    return {
        "title": title,
        "imdb_id": imdb_id,
        "season": se,
        "episode": ep,
        "count": len(results),
        "subtitles": results[:40]
    }

def _detect_region_profile(request: Request, country_override: Optional[str] = None) -> Dict[str, Any]:
    raw_cc = (
        country_override
        or request.headers.get("cf-ipcountry")
        or request.headers.get("x-vercel-ip-country")
        or request.headers.get("x-country-code")
        or "US"
    )
    cc = str(raw_cc).strip().upper()[:2]
    if not cc or cc in ("XX", "T1"):
        cc = "US"

    if cc == "PK":
        return {
            "country": cc,
            "region": "pk",
            "label": "Pakistan",
            "hero_cats": ["pakistani_dramas", "bollywood", "trending", "south_indian", "hollywood"],
        }
    if cc == "IN":
        return {
            "country": cc,
            "region": "in",
            "label": "India",
            "hero_cats": ["bollywood", "south_indian", "trending", "new_releases", "hollywood"],
        }
    if cc in ("KR", "JP", "TH", "PH", "ID", "VN", "TW"):
        return {
            "country": cc,
            "region": "kr",
            "label": "Asia / Korea",
            "hero_cats": ["kdrama", "asian_drama", "trending", "anime_series", "hollywood"],
        }
    if cc in ("AE", "SA", "QA", "KW", "OM", "BH"):
        return {
            "country": cc,
            "region": "me",
            "label": "Middle East",
            "hero_cats": ["bollywood", "trending", "pakistani_dramas", "hollywood", "south_indian"],
        }
    return {
        "country": cc,
        "region": "global",
        "label": "Global",
        "hero_cats": ["trending", "new_releases", "hollywood", "bollywood", "kdrama"],
    }


@app.get("/api/notifications/latest")
def get_latest_release_notifications(response: Response):
    """Returns newest movies & series for in-app / local push notifications."""
    response.headers["Cache-Control"] = "public, max-age=300"
    feed = engine.get_curated_feed()
    pool = (feed.get("new_releases") or [])[:6] + (feed.get("trending") or [])[:6]
    seen = set()
    items = []
    for it in pool:
        sid = str(it.get("subject_id") or "")
        title = str(it.get("title") or "").strip()
        if not sid or not title or sid in seen:
            continue
        seen.add(sid)
        mtype = it.get("type") or "Movie"
        items.append({
            "id": sid,
            "title": title,
            "type": mtype,
            "cover": it.get("cover") or "",
            "year": it.get("year") or "2026",
            "message": f"Now streaming in HD: {title} ({mtype})",
        })
        if len(items) >= 6:
            break
    return {"items": items}


@app.get("/api/feed")
@app.get("/api/feed/home-curated")
def get_home_curated(request: Request, response: Response, country: Optional[str] = None, _bust: Optional[str] = None):
    add_cache_headers(response, max_age=300, stale_while_revalidate=60)
    profile = _detect_region_profile(request, country)
    if _bust:
        app_cache.delete("feed:home_curated")
        app_cache.delete("feed:home_curated:stale")
    fresh = app_cache.get("feed:home_curated")
    if fresh is not None:
        return {**fresh, "geo": profile}
    stale = app_cache.get("feed:home_curated:stale")
    if stale is not None and stale.get("pakistani_dramas") and stale.get("indian_dramas"):
        # Serve stale immediately (<5ms) and refresh in background
        if not app_cache.get("feed:home_curated:refreshing"):
            app_cache.set("feed:home_curated:refreshing", True, ttl=60)
            def _bg_refresh():
                try:
                    engine.get_curated_feed()
                finally:
                    app_cache.delete("feed:home_curated:refreshing")
            _bg_executor.submit(_bg_refresh)
        return {**stale, "geo": profile}
    feed = engine.get_curated_feed()
    return {**feed, "geo": profile}

@admin_router.post("/deploy")
async def trigger_server_deploy(request: Request):
    global _last_deploy_time
    with _deploy_lock:
        now = time.time()
        if now - _last_deploy_time < 20:
            raise HTTPException(status_code=429, detail="Deploy rate limit exceeded. Please wait 20s between deployments.")
        _last_deploy_time = now

    def _pull_and_restart():
        import subprocess
        log_lines = []
        app_dir = os.getenv("APP_DIR", "/home/ubuntu/MovieBox")
        try:
            r1 = subprocess.run(["git", "fetch", "origin", "main"], cwd=app_dir, capture_output=True, text=True, timeout=30)
            log_lines.append(f"fetch: {r1.stdout.strip()} {r1.stderr.strip()}")
            r2 = subprocess.run(["git", "reset", "--hard", "origin/main"], cwd=app_dir, capture_output=True, text=True, timeout=30)
            log_lines.append(f"reset: {r2.stdout.strip()} {r2.stderr.strip()}")
            r3 = subprocess.run(["./venv/bin/pip", "install", "-r", "requirements.txt"], cwd=app_dir, capture_output=True, text=True, timeout=60)
            log_lines.append(f"pip: {r3.stdout.strip()} {r3.stderr.strip()}")
            # Schedule service restart cleanly
            pid = os.getpid()
            subprocess.Popen(["bash", "-c", f"sleep 1 && (sudo -n systemctl restart moviebox || kill -9 {pid})"])
            log_lines.append(f"Service restart scheduled (pid: {pid})")
        except Exception as e:
            log_lines.append(f"error: {str(e)}")
        return "\n".join(log_lines)

    loop = asyncio.get_event_loop()
    res = await loop.run_in_executor(_bg_executor, _pull_and_restart)
    app_cache.delete("feed:home_curated")
    app_cache.delete("feed:hero_daily_trending")
    app_cache.delete_prefix("feed:")
    app_cache.delete_prefix("streams:")
    app_cache.delete_prefix("details:")
    app_cache.delete_prefix("search:")
    app_cache.delete_prefix("movies:")
    app_cache.delete_prefix("tv:")
    return {"status": "success", "message": "Deployed latest GitHub commit", "log": res}


@admin_router.get("/journal")
async def get_journal(lines: int = 60):
    import subprocess
    lines_safe = min(max(1, lines), 500)
    try:
        r = subprocess.run(["journalctl", "-u", "moviebox", "-n", str(lines_safe), "--no-pager"], capture_output=True, text=True, timeout=10)
        return PlainTextResponse(r.stdout + "\n" + r.stderr)
    except Exception as e:
        return PlainTextResponse(f"Error: {e}")


@admin_router.get("/debug-upstream")
def debug_upstream(
    request: Request,
    subject_id: Optional[str] = Query(None),
    detail_path: Optional[str] = Query(None),
):
    diag = {}
    sid = subject_id or "5196212192642848184"
    dpath = detail_path or "premada-oorali-hindi-8u7eMAPHQb6"
    client_ip = request.headers.get("cf-connecting-ip") or request.headers.get("x-forwarded-for") or (request.client.host if request.client else "154.208.51.69")
    if "," in client_ip:
        client_ip = client_ip.split(",")[0].strip()
    diag["client_ip"] = client_ip
    diag["sid"] = sid
    diag["dpath"] = dpath
    
    # 1. Test token
    try:
        t = engine.bootstrap_token()
        diag["token_len"] = len(t) if t else 0
        diag["token_prefix"] = t[:20] if t else None
    except Exception as te:
        diag["token_error"] = str(te)
        t = None

    # 2. Test get_streams
    try:
        st = engine.get_streams(sid, 0, 0, dpath, client_ip=client_ip)
        diag["get_streams_count"] = len(st)
        diag["get_streams"] = [{"quality": s.get("quality"), "source": s.get("source"), "url": s.get("url", "")[:50]} for s in st]
    except Exception as se:
        diag["get_streams_error"] = str(se)

    # 2.5 Test get_details
    try:
        det = engine.get_details(sid)
        diag["get_details"] = {
            "title": det.get("title"),
            "detail_path": det.get("detail_path"),
            "type": det.get("type"),
        }
    except Exception as de:
        diag["get_details_error"] = str(de)

    # 2.6 Test search
    try:
        raw_s = engine.api_request("POST", "/wefeed-mobile-bff/subject-api/search", body_dict={"keyword": "Avatar", "page": 1, "perPage": 10})
        diag["raw_search_code"] = raw_s.get("code")
        diag["raw_search_msg"] = raw_s.get("message")
        diag["raw_search_items_len"] = len((raw_s.get("data") or {}).get("items") or [])
    except Exception as s_err:
        diag["search_error"] = str(s_err)

    # 2.7 Test H5 web token and search
    try:
        diag["h5_token"] = bool(engine.bootstrap_web_token())
        token = engine.bootstrap_web_token() or DEFAULT_WEB_TOKEN
        h5_headers = {
            "Accept": "application/json",
            "Content-Type": "application/json",
            "User-Agent": WEB_USER_AGENT,
            "X-Client-Info": '{"timezone":"Asia/Calcutta"}',
            "X-Request-Lang": "en",
            "Authorization": f"Bearer {token}",
        }
        h5_body = {"keyword": "Avatar", "page": 1, "perPage": 5, "subjectType": 0}
        h5_resps = {}
        for ep in ["https://h5-api.aoneroom.com/wefeed-h5api-bff/subject/search", "https://movie-box.co/wefeed-h5api-bff/subject/search"]:
            try:
                r = engine.session.post(ep, headers=h5_headers, json=h5_body, timeout=8)
                h5_resps[ep] = {"status": r.status_code, "text": r.text[:200]}
            except Exception as e:
                h5_resps[ep] = {"error": str(e)}
        diag["h5_endpoints"] = h5_resps
        h5_items = engine.search_h5("Avatar", page=1, per_page=5)
        diag["h5_items_len"] = len(h5_items)
        if h5_items:
            diag["h5_first_title"] = (h5_items[0].get("subject") or h5_items[0]).get("title")
    except Exception as h5e:
        diag["h5_error"] = str(h5e)

    # 3. Test direct web domains using engine.session (httpx) WITH token, WITHOUT token, and WITH X-Forwarded-For
    web_httpx = {}
    web_httpx_notoken = {}
    web_httpx_xff = {}
    domains = [
        "https://123moviesfree.club",
        "https://movie-box.co",
        "https://movieboxonline.net",
        "https://sflix.film",
        "https://h5-api.aoneroom.com"
    ]
    for dom in domains:
        play_url = (
            f"{dom}/wefeed-h5api-bff/subject/play?"
            f"subjectId={sid}&se=0&ep=0&detailPath={dpath}&"
            f"streamSignType=1&supportCodecs%5Bhevc%5D=1&supportCodecs%5Bh264%5D=1"
        )
        referer = f"{dom}/movies/{dpath}?id={sid}&type=/movie/detail&detailSe=&detailEp=&lang=en"
        headers_notok = {
            "User-Agent": WEB_USER_AGENT,
            "Referer": referer,
            "Accept": "application/json",
            "x-client-info": '{"timezone":"Asia/Calcutta"}',
            "x-request-lang": "en",
            "x-source": "moviebox",
        }
        try:
            r0 = engine.session.get(play_url, headers=headers_notok, timeout=5)
            data0 = r0.json() if r0.status_code == 200 else {}
            st0 = (data0.get("data") or {}).get("streams", [])
            web_httpx_notoken[dom] = {
                "status": r0.status_code,
                "streams": len(st0),
                "body_preview": r0.text[:150]
            }
        except Exception as e0:
            web_httpx_notoken[dom] = {"error": str(e0)}

        # Test with X-Forwarded-For (client residential IP)
        headers_xff = dict(headers_notok)
        headers_xff["X-Forwarded-For"] = client_ip
        headers_xff["X-Real-IP"] = client_ip
        try:
            r_xff = engine.session.get(play_url, headers=headers_xff, timeout=5)
            data_xff = r_xff.json() if r_xff.status_code == 200 else {}
            st_xff = (data_xff.get("data") or {}).get("streams", [])
            web_httpx_xff[dom] = {
                "status": r_xff.status_code,
                "streams": len(st_xff),
                "body_preview": r_xff.text[:150]
            }
        except Exception as e_xff:
            web_httpx_xff[dom] = {"error": str(e_xff)}

        headers = dict(headers_notok)
        if t:
            headers["Authorization"] = f"Bearer {t}"
        t0 = time.time()
        try:
            r = engine.session.get(play_url, headers=headers, timeout=5)
            dt = round(time.time() - t0, 3)
            data = r.json() if r.status_code == 200 else {}
            st_list = (data.get("data") or {}).get("streams", [])
            web_httpx[dom] = {
                "status": r.status_code,
                "elapsed": dt,
                "streams": len(st_list),
                "body_preview": r.text[:150]
            }
        except Exception as he:
            web_httpx[dom] = {"error": str(he), "elapsed": round(time.time() - t0, 3)}
    diag["web_httpx"] = web_httpx
    diag["web_httpx_notoken"] = web_httpx_notoken
    diag["web_httpx_xff"] = web_httpx_xff

    # 4. Test with curl_cffi if available
    if cr:
        web_cffi = {}
        for dom in domains:
            play_url = (
                f"{dom}/wefeed-h5api-bff/subject/play?"
                f"subjectId={sid}&se=0&ep=0&detailPath={dpath}&"
                f"streamSignType=1&supportCodecs%5Bhevc%5D=1&supportCodecs%5Bh264%5D=1"
            )
            referer = f"{dom}/movies/{dpath}?id={sid}&type=/movie/detail&detailSe=&detailEp=&lang=en"
            headers = {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
                "Referer": referer,
                "Accept": "application/json",
                "x-client-info": '{"timezone":"Asia/Calcutta"}',
                "x-request-lang": "en",
                "x-source": "moviebox",
            }
            if t:
                headers["Authorization"] = f"Bearer {t}"
            t0 = time.time()
            try:
                rc = cr.get(play_url, headers=headers, timeout=5, impersonate="chrome120")
                dt = round(time.time() - t0, 3)
                data = rc.json() if rc.status_code == 200 else {}
                st_list = (data.get("data") or {}).get("streams", [])
                web_cffi[dom] = {
                    "status": rc.status_code,
                    "elapsed": dt,
                    "streams": len(st_list),
                    "body_preview": rc.text[:150]
                }
            except Exception as ce:
                web_cffi[dom] = {"error": str(ce), "elapsed": round(time.time() - t0, 3)}
        diag["web_cffi"] = web_cffi

    return diag


@admin_router.post("/setup-ssl")
async def trigger_setup_ssl(
    domain: str = Query("movieverse.click"),
    email: Optional[str] = Query(None)
):

    def _execute_ssl_setup():
        import subprocess
        log_lines = []
        try:
            cmd = ["sudo", "bash", "setup-ssl.sh", domain]
            if email:
                cmd.append(email)
            log_lines.append(f"Executing: {' '.join(cmd)}")
            res = subprocess.run(
                cmd,
                cwd="/home/ubuntu/MovieBox",
                capture_output=True,
                text=True,
                timeout=180
            )
            log_lines.append(f"Return code: {res.returncode}")
            if res.stdout:
                log_lines.append("=== STDOUT ===")
                log_lines.append(res.stdout.strip())
            if res.stderr:
                log_lines.append("=== STDERR ===")
                log_lines.append(res.stderr.strip())
        except Exception as e:
            log_lines.append(f"Exception: {str(e)}")
        return "\n".join(log_lines)

    loop = asyncio.get_event_loop()
    output = await loop.run_in_executor(_bg_executor, _execute_ssl_setup)
    return {"status": "completed", "domain": domain, "log": output}

app.include_router(admin_router)

@app.get("/api/hero-trending")
def get_hero_trending(request: Request, response: Response, country: Optional[str] = None):
    add_cache_headers(response, max_age=1800, stale_while_revalidate=300)
    profile = _detect_region_profile(request, country)
    cache_key = f"feed:hero_daily_trending:{profile['region']}"
    cached = app_cache.get(cache_key)
    if cached is not None:
        return cached

    feed = engine.get_curated_feed()
    slides = []
    seen = set()

    # Geo-targeted hero interleaving based on user's region/country IP
    featured_cats = profile["hero_cats"]
    cat_items = {c: feed.get(c, []) for c in featured_cats}
    max_c_len = max((len(l) for l in cat_items.values()), default=0)
    interleaved = []
    for idx in range(max_c_len):
        for c in featured_cats:
            if idx < len(cat_items[c]):
                interleaved.append(cat_items[c][idx])

    for it in interleaved:
        sid = it.get("subject_id")
        if not sid or sid in seen:
            continue
        seen.add(sid)
        raw_title = it.get("raw_title") or it.get("title") or ""
        clean = _audio_base_title(raw_title) or re.sub(r'\[.*?\]|\(.*?\)', '', raw_title).strip()

        backdrop = it.get("cover")
        rating = it.get("rating") or "7.5"
        year = it.get("year") or "2026"
        genre = it.get("genre") or "Action, Cinema"

        slides.append({
            "title": raw_title,
            "raw_title": raw_title,
            "clean_title": clean,
            "subject_id": sid,
            "rating": rating,
            "year": year,
            "genre": genre,
            "desc": f"Watch {raw_title} in crystal-clear 1080p Ultra HD streaming with verified CDN mirrors, multi-language dubs, and interactive cinema controls.",
            "backdrop": backdrop,
            "cover": it.get("cover"),
            "type": it.get("type", "Movie")
        })
        if len(slides) >= 10:
            break

    res = {
        "items": slides,
        "count": len(slides),
        "region_code": profile["country"],
        "region": profile["region"],
        "region_label": profile["label"],
        "updated_at": int(time.time())
    }
    app_cache.set(cache_key, res, ttl=86400)  # 24-hour cache for daily auto-refresh
    return res


@app.get("/movies")
def get_movies(page: int = 1, per_page: int = 24, sort: str = "RECOMMEND", category: str = "all", genre: str = "ALL"):
    feed = engine.get_curated_feed()

    # Dedicated shelf category direct access
    shelf_keys = ["hollywood", "bollywood", "cinema", "south_indian", "pakistani_dramas", "indian_dramas", "kdrama", "trending", "action", "scifi", "comedy", "horror", "top_rated", "new_releases"]
    if category in shelf_keys:
        items = feed.get(category, [])
        total = len(items)
        start = (page - 1) * per_page
        end = start + per_page
        return {
            "page": page,
            "per_page": per_page,
            "total": total,
            "has_more": end < total,
            "category": category,
            "genre": genre,
            "items": items[start:end]
        }

    cat_order = ["trending", "bollywood", "new_releases", "south_indian", "hollywood", "action", "top_rated", "scifi", "comedy", "horror"]
    cat_lists = {}
    for cat in cat_order:
        filtered = []
        for it in feed.get(cat, []):
            if it.get("subject_type") == 2 or it.get("type") in ["Series", "TV Series"]:
                continue
            sid = str(it.get("subject_id") or "")
            if not sid:
                continue
            filtered.append(it)
        cat_lists[cat] = filtered

    curated_pool = []
    seen = set()
    max_c_len = max((len(l) for l in cat_lists.values()), default=0)
    for i in range(max_c_len):
        for cat in cat_order:
            if i < len(cat_lists[cat]):
                it = cat_lists[cat][i]
                sid = str(it.get("subject_id") or "")
                if sid in seen:
                    continue
                seen.add(sid)
                raw_t = it.get("title") or ""
                c = dict(it)
                c["raw_title"] = raw_t
                c["title"] = raw_t
                c["type"] = "Movie"
                curated_pool.append(c)

    cache_key = f"movies:{page}:{per_page}:{sort}:{category}:{genre}"
    cached = app_cache.get(cache_key)
    if cached is not None:
        return cached

    # If within curated pool, serve the pool slice directly across pages for diverse multi-language cinema
    if category == "all" and genre == "ALL":
        start_idx = (page - 1) * per_page
        end_idx = start_idx + per_page
        if start_idx < len(curated_pool):
            pool_slice = curated_pool[start_idx:end_idx]
            if len(pool_slice) >= per_page or start_idx + len(pool_slice) >= len(curated_pool):
                res = {
                    "page": page,
                    "per_page": per_page,
                    "total": 10000,
                    "has_more": True,
                    "category": category,
                    "genre": genre,
                    "items": pool_slice
                }
                app_cache.set(cache_key, res, ttl=300)
                return res

    # For subsequent pages or specific queries, fetch from upstream filter API
    items = []
    try:
        url = f"{API_BASE}/subject/filter"
        payload = {
            "tabId": 2,
            "page": str(page),
            "perPage": str(per_page * 2)
        }
        resp = engine.session.post(url, headers={"User-Agent": WEB_USER_AGENT, "Referer": "https://movieboxhd.net/"}, json=payload, timeout=12)
        raw = resp.json().get("data", {}).get("items") or []
        for s in raw:
            if s.get("subjectType") == 6 or is_adult_content(s):
                continue
            if s.get("subjectType") == 2:
                continue
            if not s.get("title"):
                continue
            sid = str(s.get("subjectId"))
            if not sid or sid in seen:
                continue
            seen.add(sid)
            raw_t = s.get("title") or ""
            cover_url = s.get("cover", {}).get("url") if isinstance(s.get("cover"), dict) else None
            items.append({
                "title": raw_t,
                "raw_title": raw_t,
                "subject_id": sid,
                "subject_type": 1,
                "detail_path": s.get("detailPath"),
                "cover": cover_url,
                "rating": s.get("imdbRatingValue") or "N/A",
                "genre": s.get("genre") or "Cinema",
                "year": s.get("releaseDate", "")[:4] if s.get("releaseDate") else "2026",
                "type": "Movie"
            })
            if len(items) >= per_page:
                break
    except Exception:
        pass

    # If upstream returned fewer than desired, backfill from pool slice
    if len(items) < per_page:
        start_idx = (page - 1) * per_page
        for extra in curated_pool[start_idx:start_idx + per_page]:
            if not any(x["subject_id"] == extra["subject_id"] for x in items):
                items.append(extra)
            if len(items) >= per_page:
                break

    res = {
        "page": page,
        "per_page": per_page,
        "total": 10000,
        "has_more": True,
        "category": category,
        "genre": genre,
        "items": items[:per_page]
    }
    app_cache.set(cache_key, res, ttl=300)
    return res


@app.get("/tv-series")
def get_tv_series(page: int = 1, per_page: int = 24, sort: str = "RECOMMEND", category: str = "all"):
    feed = engine.get_curated_feed()
    cat_order = ["series", "bollywood", "asian_drama", "south_indian", "anime", "trending"]
    cat_lists = {}
    for cat in cat_order:
        filtered = []
        for it in feed.get(cat, []):
            if it.get("subject_type") == 1 or it.get("type") == "Movie":
                continue
            sid = str(it.get("subject_id") or "")
            if not sid:
                continue
            filtered.append(it)
        cat_lists[cat] = filtered

    curated_series = []
    seen = set()
    max_c_len = max((len(l) for l in cat_lists.values()), default=0)
    for i in range(max_c_len):
        for cat in cat_order:
            if i < len(cat_lists[cat]):
                it = cat_lists[cat][i]
                sid = str(it.get("subject_id") or "")
                if sid in seen:
                    continue
                seen.add(sid)
                raw_t = it.get("title") or ""
                c = dict(it)
                c["raw_title"] = raw_t
                c["title"] = raw_t
                c["type"] = "TV Series"
                curated_series.append(c)

    if category in ["series", "anime", "asian_drama"]:
        items = feed.get(category, [])
        items = [x for x in items if x.get("subject_type") != 1 and x.get("type") != "Movie"]
        total = len(items)
        start = (page - 1) * per_page
        end = start + per_page
        return {
            "page": page,
            "per_page": per_page,
            "total": total,
            "has_more": end < total,
            "category": category,
            "items": items[start:end]
        }

    cache_key = f"tv:{page}:{per_page}:{sort}:{category}"
    cached = app_cache.get(cache_key)
    if cached is not None:
        return cached

    if category == "all":
        start_idx = (page - 1) * per_page
        end_idx = start_idx + per_page
        if start_idx < len(curated_series):
            series_slice = curated_series[start_idx:end_idx]
            if len(series_slice) >= per_page or start_idx + len(series_slice) >= len(curated_series):
                res = {
                    "page": page,
                    "per_page": per_page,
                    "total": 5000,
                    "has_more": True,
                    "category": category,
                    "items": series_slice
                }
                app_cache.set(cache_key, res, ttl=300)
                return res

    items = []
    try:
        url = f"{API_BASE}/subject/filter"
        payload = {
            "tabId": 5,
            "page": str(page),
            "perPage": str(per_page * 2)
        }
        resp = engine.session.post(url, headers={"User-Agent": WEB_USER_AGENT, "Referer": "https://movieboxhd.net/"}, json=payload, timeout=12)
        raw = resp.json().get("data", {}).get("items") or []
        for s in raw:
            if s.get("subjectType") == 6 or is_adult_content(s):
                continue
            if s.get("subjectType") == 1:
                continue
            if not s.get("title"):
                continue
            sid = str(s.get("subjectId"))
            if not sid or sid in seen:
                continue
            seen.add(sid)
            raw_t = s.get("title") or ""
            cover_url = s.get("cover", {}).get("url") if isinstance(s.get("cover"), dict) else None
            items.append({
                "title": raw_t,
                "raw_title": raw_t,
                "subject_id": sid,
                "subject_type": 2,
                "detail_path": s.get("detailPath"),
                "cover": cover_url,
                "rating": s.get("imdbRatingValue") or "N/A",
                "genre": s.get("genre") or "TV Series",
                "year": s.get("releaseDate", "")[:4] if s.get("releaseDate") else "2026",
                "type": "TV Series"
            })
            if len(items) >= per_page:
                break
    except Exception:
        pass

    if len(items) < per_page:
        start_idx = (page - 1) * per_page
        for extra in curated_series[start_idx:start_idx + per_page]:
            if not any(x["subject_id"] == extra["subject_id"] for x in items):
                items.append(extra)
            if len(items) >= per_page:
                break

    res = {
        "page": page,
        "per_page": per_page,
        "total": 5000,
        "has_more": True,
        "category": category,
        "items": items[:per_page]
    }
    app_cache.set(cache_key, res, ttl=300)
    return res

@app.get("/home")
def get_home():
    cache_key = "feed:raw_home"
    cached = app_cache.get(cache_key)
    if cached:
        return cached
    # Try multiple known web hosts in order of reliability
    host_pairs = [
        ("movieboxhd.net", "https://movieboxhd.net/"),
        ("movieboxonline.net", "https://movieboxonline.net/"),
        ("sflix.film", "https://sflix.film/"),
        ("movie-box.co", "https://movie-box.co/"),
    ]
    for host, referer in host_pairs:
        try:
            url = f"{API_BASE}/home?host={host}"
            resp = engine.session.get(url, headers={"User-Agent": WEB_USER_AGENT, "Referer": referer}, timeout=10)
            if resp.status_code == 200:
                data = resp.json()
                if data.get("data"):
                    app_cache.set(cache_key, data, ttl=300)
                    return data
        except Exception:
            continue
    return {"data": {}, "status": "error", "message": "All upstream home endpoints failed"}

@app.get("/app-ads.txt", response_class=PlainTextResponse)
def get_app_ads_txt():
    pub_id = os.getenv("ADMOB_PUBLISHER_ID", "").strip()
    if not pub_id:
        try:
            cfg_path = os.path.join(os.path.dirname(__file__), "ad_config.json")
            if os.path.exists(cfg_path):
                with open(cfg_path, "r", encoding="utf-8") as f:
                    pub_id = str((json.load(f).get("admob") or {}).get("publisher_id") or "").strip()
        except Exception:
            pub_id = ""
    if pub_id:
        clean_pub = pub_id if pub_id.startswith("pub-") else f"pub-{pub_id}"
        return f"google.com, {clean_pub}, DIRECT, f08c47fec0942fa0\n"
    return "# Configure ADMOB_PUBLISHER_ID or admob.publisher_id in ad_config.json\n"


@app.get("/privacy", response_class=HTMLResponse)
def get_privacy_policy():
    return """<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MovieVerse Privacy Policy</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#0b0f19;color:#e2e8f0;max-width:760px;margin:40px auto;padding:0 20px;line-height:1.6}h1,h2{color:#fff}a{color:#38bdf8}</style>
</head>
<body>
<h1>MovieVerse Privacy Policy</h1>
<p>Effective Date: 2026-12-14</p>
<h2>1. Information We Collect</h2>
<p>MovieVerse stores your local watchlist, playback resume progress, and preferences on your device. User-submitted title requests and broken-stream reports are stored on our server solely to improve catalog availability.</p>
<h2>2. Advertising &amp; Consent (Google AdMob / UMP)</h2>
<p>Our mobile and TV apps may use Google AdMob and Google's User Messaging Platform (UMP) to request GDPR/CCPA consent where required and to display ads on browse screens. AdMob may collect device advertising identifiers and diagnostic data in accordance with Google's Privacy Policy.</p>
<h2>3. Contact</h2>
<p>For privacy inquiries or removal requests, contact <a href="mailto:support@movieverse.click">support@movieverse.click</a>.</p>
</body></html>"""


@app.get("/api/ads/config")
def get_ads_config():
    """Returns the master ad monetization config for web and mobile apps."""
    config_path = os.path.join(os.path.dirname(__file__), "ad_config.json")
    if os.path.exists(config_path):
        try:
            with open(config_path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception as e:
            pass
    return {
        "enabled": True,
        "test_mode": True,
        "monetag": {
            "enabled": True,
            "zone_id": "",
            "direct_link": "",
            "preroll_enabled": True,
            "preroll_duration_seconds": 5,
            "preroll_cooldown_seconds": 300,
            "exit_interstitial_enabled": True,
            "exit_cooldown_seconds": 600
        },
        "adsterra": {
            "enabled": True,
            "social_bar_enabled": True,
            "social_bar_script_url": "",
            "native_banner_enabled": True,
            "banner_key": ""
        },
        "admob": {
            "enabled": True,
            "test_mode": False,
            "publisher_id": "pub-4732615026257391",
            "app_id": "ca-app-pub-4732615026257391~9285080492",
            "banner_browse_unit_id": "ca-app-pub-4732615026257391/6016432672",
            "banner_detail_unit_id": "ca-app-pub-4732615026257391/5238024272",
            "interstitial_transition_unit_id": "ca-app-pub-4732615026257391/4771120419",
            "interstitial_live_preroll_unit_id": "",
            "interstitial_player_exit_unit_id": "",
            "interstitial_next_episode_unit_id": "",
            "tv_interstitial_unit_id": "ca-app-pub-4732615026257391/4771120419",
            "rewarded_unlock_unit_id": "ca-app-pub-4732615026257391/5071016666",
            "policy": {
                "cold_start_grace_seconds": 5,
                "interstitial_min_gap_seconds": 180,
                "interstitial_max_per_session": 10,
                "interstitial_debounce_ms": 400,
                "player_exit_min_watched_seconds": 180,
                "player_exit_enabled": False,
                "banner_refresh_seconds": 60,
                "player_ads_allowed": False,
                "live_sports_preroll_only": True,
                "kids_mode_no_midroll_under_seconds": 300,
                "ump_consent_required": True,
                "privacy_policy_url": "https://movieverse.click/privacy",
                "ads_enabled": True,
                "interstitials_enabled": True,
                "banner_enabled": True,
                "rewarded_enabled": True,
            },
        },
    }


@app.post("/api/ads/events")
async def log_ad_event(request: Request):
    """Lightweight per-placement AdMob telemetry (impressions, shows, no-fills, dismiss timing)."""
    try:
        ev = await request.json()
        if not isinstance(ev, dict):
            return {"ok": False}
        entry = {
            "ts": int(time.time()),
            "platform": str(ev.get("platform") or "mobile")[:16],
            "event": str(ev.get("event") or "")[:32],
            "placement": str(ev.get("placement") or "")[:40],
            "unit_id": str(ev.get("unit_id") or "")[:64],
            "dismiss_after_ms": int(ev.get("dismiss_after_ms") or 0),
            "watched_before_exit_ms": int(ev.get("watched_before_exit_ms") or 0),
            "next_action": str(ev.get("next_action") or "")[:32],
        }
        ev_file = os.path.join(DATA_DIR, "ad_events.jsonl")
        os.makedirs(DATA_DIR, exist_ok=True)
        with _file_state_lock:
            with open(ev_file, "a", encoding="utf-8") as f:
                f.write(json.dumps(entry) + "\n")
        return {"ok": True}
    except Exception:
        return {"ok": False}

@app.post("/api/ads/config", dependencies=[Depends(verify_admin_access)])
async def update_ads_config(request: Request):
    """Allows updating ad monetization configuration dynamically (Admin only)."""
    try:
        new_config = await request.json()
        config_path = os.path.join(os.path.dirname(__file__), "ad_config.json")
        with _file_state_lock:
            with open(config_path, "w", encoding="utf-8") as f:
                json.dump(new_config, f, indent=2)
        return {"status": "success", "config": new_config}
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

@app.get("/api/ads/vast", response_class=HTMLResponse)
async def get_ads_vast(request: Request):
    """Returns a self-hosted VAST 2.0 XML tag for in-stream video pre-roll ads.
    Compatible with Google IMA SDK and all VAST-capable players."""
    config_path = os.path.join(os.path.dirname(__file__), "ad_config.json")
    ad_cfg = {}
    if os.path.exists(config_path):
        try:
            with open(config_path, "r", encoding="utf-8") as f:
                ad_cfg = json.load(f)
        except Exception:
            pass

    preroll = ad_cfg.get("video_preroll", {})
    video_url = preroll.get("video_ad_url", "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4")
    sponsor_url = preroll.get("sponsor_url", "https://asiafilm.org/4/c59f31c3db10b336a8c574304c2e9b41")
    sponsor_name = preroll.get("sponsor_name", "MovieVerse Cinema Partner")
    skip_offset = preroll.get("skip_delay_seconds", 5)
    duration = preroll.get("duration_seconds", 15)

    # Format duration as HH:MM:SS for VAST
    h = duration // 3600
    m = (duration % 3600) // 60
    s = duration % 60
    dur_str = f"{h:02d}:{m:02d}:{s:02d}"
    skip_str = f"00:00:{skip_offset:02d}"

    # Impression tracking pixel (we log internally)
    base_url = str(request.base_url).rstrip("/")
    tracking_url = f"{base_url}/api/ads/vast/track?event=impression"
    start_url = f"{base_url}/api/ads/vast/track?event=start"
    complete_url = f"{base_url}/api/ads/vast/track?event=complete"
    skip_url = f"{base_url}/api/ads/vast/track?event=skip"
    click_url = f"{base_url}/api/ads/vast/track?event=click"

    vast_xml = f"""<?xml version="1.0" encoding="UTF-8"?>
<VAST version="2.0">
  <Ad id="movieverse-preroll-1">
    <InLine>
      <AdSystem>MovieVerse Ad Server 1.0</AdSystem>
      <AdTitle>{sponsor_name} - Pre-Roll Ad</AdTitle>
      <Description>Sponsored content before your movie. Skip after {skip_offset} seconds.</Description>
      <Error>{base_url}/api/ads/vast/track?event=error&amp;code=[ERRORCODE]</Error>
      <Impression id="imp1"><![CDATA[{tracking_url}]]></Impression>
      <Creatives>
        <Creative id="cr1" sequence="1">
          <Linear skipoffset="{skip_str}">
            <Duration>{dur_str}</Duration>
            <TrackingEvents>
              <Tracking event="start"><![CDATA[{start_url}]]></Tracking>
              <Tracking event="skip"><![CDATA[{skip_url}]]></Tracking>
              <Tracking event="complete"><![CDATA[{complete_url}]]></Tracking>
              <Tracking event="firstQuartile"><![CDATA[{base_url}/api/ads/vast/track?event=firstQuartile]]></Tracking>
              <Tracking event="midpoint"><![CDATA[{base_url}/api/ads/vast/track?event=midpoint]]></Tracking>
              <Tracking event="thirdQuartile"><![CDATA[{base_url}/api/ads/vast/track?event=thirdQuartile]]></Tracking>
            </TrackingEvents>
            <VideoClicks>
              <ClickThrough id="ct1"><![CDATA[{sponsor_url}]]></ClickThrough>
              <ClickTracking id="ctr1"><![CDATA[{click_url}]]></ClickTracking>
            </VideoClicks>
            <MediaFiles>
              <MediaFile id="mf1" delivery="progressive" type="video/mp4" bitrate="500" width="1280" height="720">
                <![CDATA[{video_url}]]>
              </MediaFile>
            </MediaFiles>
          </Linear>
        </Creative>
      </Creatives>
    </InLine>
  </Ad>
</VAST>"""
    return HTMLResponse(content=vast_xml, media_type="application/xml")


@app.get("/api/ads/vast/track")
async def track_vast_event(event: str = "impression", code: str = ""):
    """Receives VAST tracking pixel pings from the IMA SDK. Logs events server-side."""
    print(f"[VAST] Event: {event}" + (f" code={code}" if code else ""), flush=True)
    # Return a 1x1 transparent GIF pixel
    pixel = b"GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\xff\xff\x00\x00\x00!\xf9\x04\x00\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;"
    return Response(content=pixel, media_type="image/gif")


@app.get("/api/ads/banner", response_class=HTMLResponse)
def get_ads_banner_html():
    """Serves real Monetag & Adsterra ad scripts inside a mobile-optimized banner iframe/webview."""
    config_path = os.path.join(os.path.dirname(__file__), "ad_config.json")
    ad_cfg = {}
    if os.path.exists(config_path):
        try:
            with open(config_path, "r", encoding="utf-8") as f:
                ad_cfg = json.load(f)
        except Exception:
            pass

    zone_id = ad_cfg.get("monetag", {}).get("zone_id", "306845")
    monetag_script = ad_cfg.get("monetag", {}).get("script_url", "https://quge5.com/88/tag.min.js")
    adsterra_script = ad_cfg.get("adsterra", {}).get("social_bar_script_url", "")
    direct_link = ad_cfg.get("adsterra", {}).get("direct_link") or ad_cfg.get("monetag", {}).get("direct_link", "https://uplcm.com/4/12213398")

    html = f"""<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <style>
    * {{ margin: 0; padding: 0; box-sizing: border-box; }}
    body {{
      background: #0f172a;
      color: #e2e8f0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      width: 100vw;
      height: 100vh;
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
    }}
    .ad-card {{
      width: 100%;
      height: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 14px;
      background: linear-gradient(135deg, rgba(229,9,20,0.12), rgba(15,23,42,0.9));
      border: 1px solid rgba(229,9,20,0.3);
      border-radius: 10px;
      text-decoration: none;
      color: inherit;
      cursor: pointer;
    }}
    .ad-left {{
      display: flex;
      flex-direction: column;
      gap: 3px;
      overflow: hidden;
    }}
    .badge-row {{
      display: flex;
      align-items: center;
      gap: 6px;
    }}
    .ad-badge {{
      background: #E50914;
      color: #fff;
      font-size: 9px;
      font-weight: 800;
      padding: 2px 5px;
      border-radius: 3px;
      letter-spacing: 0.5px;
    }}
    .ad-tagline {{
      font-size: 11px;
      color: #94a3b8;
    }}
    .ad-title {{
      font-size: 13px;
      font-weight: 700;
      color: #fff;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }}
    .ad-cta {{
      background: #E50914;
      color: #fff;
      font-size: 11px;
      font-weight: 700;
      padding: 6px 12px;
      border-radius: 6px;
      white-space: nowrap;
      flex-shrink: 0;
      margin-left: 10px;
    }}
  </style>
  <!-- Adsterra Social Bar Script -->
  <script data-cfasync="false" src="{adsterra_script}"></script>
  <!-- Monetag MultiTag Script -->
  <script src="{monetag_script}" data-zone="{zone_id}" async data-cfasync="false"></script>
  <script>
    // When Monetag or Adsterra injects dynamic ad overlay, hide fallback text to prevent visual clash
    try {{
      var obs = new MutationObserver(function() {{
        var dyn = document.querySelectorAll('div[class*="zone-"], div[id*="zone-"], div[class*="inpage"], iframe, div[style*="z-index"]');
        if (dyn.length > 0) {{
          var card = document.getElementById('adCardLink');
          if (card) {{ card.style.background = 'transparent'; card.style.border = 'none'; }}
          var left = document.getElementById('adLeftContent');
          if (left) left.style.display = 'none';
          var cta = document.getElementById('adCtaBtn');
          if (cta) cta.style.display = 'none';
        }}
      }});
      obs.observe(document.body, {{ childList: true, subtree: true }});
    }} catch(e) {{}}
  </script>
</head>
<body>
  <a href="{direct_link}" target="_blank" rel="noopener" class="ad-card" id="adCardLink">
    <div class="ad-left" id="adLeftContent">
      <div class="badge-row">
        <span class="ad-badge">SPONSORED</span>
        <span class="ad-tagline">MovieVerse Cloud Partner</span>
      </div>
      <span class="ad-title">Ultra HD Streaming & Fast Cloud Node</span>
    </div>
    <span class="ad-cta" id="adCtaBtn">Explore ↗</span>
  </a>
</body>
</html>"""
    return HTMLResponse(content=html)

@app.on_event("startup")
def _warm_feed_on_startup():
    _bg_executor.submit(lambda: engine.get_curated_feed())

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("api:app", host="0.0.0.0", port=8000, reload=True)
