package com.cinematv.app.data.repository

import com.cinematv.app.data.local.UserPreferencesStore
import com.cinematv.app.data.model.CardDto
import com.cinematv.app.data.model.CinemaDetail
import com.cinematv.app.data.model.CinemaItem
import com.cinematv.app.data.model.CinemaShelf
import com.cinematv.app.data.model.DubTrack
import com.cinematv.app.data.model.EpisodeInfo
import com.cinematv.app.data.model.FeedResponseDto
import com.cinematv.app.data.model.PlaybackBundle
import com.cinematv.app.data.model.SeasonInfo
import com.cinematv.app.data.model.StreamOption
import com.cinematv.app.data.model.SubtitleOption
import com.cinematv.app.data.remote.CinemaApiService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

class CinemaRepository(
    private val api: CinemaApiService,
    private val prefs: UserPreferencesStore
) {
    private val persistScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val feedMutex = Mutex()
    private var cachedFeed: FeedResponseDto? = null
    private var cachedFeedAt: Long = 0L

    val watchlistFlow: Flow<List<CinemaItem>> = prefs.watchlistFlow
    val continueWatchingFlow: Flow<List<CinemaItem>> = prefs.continueWatchingFlow

    suspend fun toggleWatchlist(item: CinemaItem): Boolean = prefs.toggleWatchlist(item)

    suspend fun saveProgress(item: CinemaItem) = prefs.saveWatchProgress(item)

    fun saveProgressBackground(item: CinemaItem) {
        persistScope.launch {
            runCatching { prefs.saveWatchProgress(item) }
        }
    }

    data class PlayerMetadata(
        val nextEpisode: EpisodeInfo? = null,
        val previousEpisode: EpisodeInfo? = null,
        val contentRating: String? = null,
        val contentReasons: List<String> = emptyList(),
    )

    suspend fun getPlayerMetadata(subjectId: String, currentSeason: Int, currentEpisode: Int): PlayerMetadata {
        return runCatching {
            val (det, _) = getDetail(subjectId)
            val seasons = det.seasons
            var nextEp: EpisodeInfo? = null
            var prevEp: EpisodeInfo? = null

            if (seasons.isNotEmpty() && currentSeason > 0 && currentEpisode > 0) {
                val curSeasonObj = seasons.firstOrNull { it.season == currentSeason }
                nextEp = curSeasonObj?.episodes?.firstOrNull { it.episode == currentEpisode + 1 }
                    ?: seasons.firstOrNull { it.season > currentSeason && it.episodes.isNotEmpty() }?.episodes?.firstOrNull()

                prevEp = curSeasonObj?.episodes?.firstOrNull { it.episode == currentEpisode - 1 }
                    ?: seasons.lastOrNull { it.season < currentSeason && it.episodes.isNotEmpty() }?.episodes?.lastOrNull()
            }

            val rawRating = det.contentRating?.trim().orEmpty()
            val normRating = when {
                rawRating.equals("TV-MA", true) || rawRating.equals("R", true) ||
                    rawRating.equals("NC-17", true) || rawRating.contains("18") -> "18+ (${rawRating.ifBlank { "Mature" }})"
                rawRating.isNotBlank() -> rawRating
                else -> null
            }

            val blob = "${det.contentRating.orEmpty()} ${det.genre} ${det.description}".lowercase()
            val reasons = mutableListOf<String>()
            if (listOf("violence", "blood", "gore", "action", "war", "crime", "kill", "murder", "brutal").any { blob.contains(it) }) {
                reasons += "Violence"
            }
            if (listOf("language", "profanity", "explicit").any { blob.contains(it) }) {
                reasons += "Strong Language"
            }
            if (listOf("nudity", "sex", "erotic", "romance", "intimate").any { blob.contains(it) }) {
                reasons += "Mature / Sexual Content"
            }
            if (listOf("horror", "thriller", "terror", "scary", "disturbing", "drug", "substance").any { blob.contains(it) }) {
                reasons += "Intense / Disturbing Scenes"
            }
            if (reasons.isEmpty() && normRating != null && normRating.startsWith("18+")) {
                reasons += listOf("Violence", "Strong Language", "Mature Themes")
            }

            PlayerMetadata(
                nextEpisode = nextEp,
                previousEpisode = prevEp,
                contentRating = normRating,
                contentReasons = reasons.distinct().take(3),
            )
        }.getOrDefault(PlayerMetadata())
    }

    suspend fun getNextEpisode(subjectId: String, currentSeason: Int, currentEpisode: Int): EpisodeInfo? {
        return getPlayerMetadata(subjectId, currentSeason, currentEpisode).nextEpisode
    }

    suspend fun submitBrokenStreamReport(
        subjectId: String,
        title: String,
        mediaType: String,
        season: Int,
        episode: Int,
        server: String,
        notes: String = "Reported from CinemaTV player",
    ): Boolean {
        return runCatching {
            val payload = mapOf<String, Any>(
                "kind" to "broken_stream",
                "title" to title.ifBlank { subjectId },
                "media_type" to mediaType,
                "season" to season,
                "episode" to episode,
                "subject_id" to subjectId,
                "server" to server,
                "notes" to notes,
                "platform" to "tv",
            )
            api.submitUserRequest(payload)
            true
        }.getOrDefault(false)
    }

    private suspend fun fetchFeed(forceRefresh: Boolean = false): FeedResponseDto = feedMutex.withLock {
        val now = System.currentTimeMillis()
        val cur = cachedFeed
        if (!forceRefresh && cur != null && (now - cachedFeedAt) < 5 * 60 * 1000L) {
            return cur
        }
        val fresh = api.getFeed()
        cachedFeed = fresh
        cachedFeedAt = now
        return fresh
    }

    suspend fun getHomeShelves(forceRefresh: Boolean = false): Pair<List<CinemaItem>, List<CinemaShelf>> {
        val feed = fetchFeed(forceRefresh)
        val heroItems = (feed.trending.ifEmpty { feed.cinema }).take(6).mapNotNull { it.toDomain() }
        val shelves = listOfNotNull(
            shelf("trending", "Trending Now", feed.trending),
            shelf("cinema", "In Theaters", feed.cinema),
            shelf("hollywood", "Hollywood Blockbusters", feed.hollywood),
            shelf("series", "Top TV Series", feed.series),
            shelf("pakistani_dramas", "Pakistani Dramas", feed.pakistaniDramas),
            shelf("indian_dramas", "Indian Dramas", feed.indianDramas),
            shelf("kdrama", "K-Dramas", feed.kdrama),
            shelf("bollywood", "Bollywood Cinema", feed.bollywood),
            shelf("south_indian", "South Indian Hits", feed.southIndian),
            shelf("action", "Action & Thrillers", feed.action),
            shelf("scifi", "Sci-Fi & Fantasy", feed.scifi),
            shelf("anime", "Anime Universe", feed.anime),
            shelf("asian_drama", "Asian Dramas", feed.asianDrama),
            shelf("comedy", "Comedy & Romance", feed.comedy),
            shelf("horror", "Horror & Mystery", feed.horror),
        )
        return heroItems to shelves
    }

    suspend fun getMoviesShelves(): List<CinemaShelf> {
        val feed = fetchFeed()
        return listOfNotNull(
            shelf("cinema", "In Cinema", feed.cinema),
            shelf("hollywood", "Hollywood", feed.hollywood),
            shelf("bollywood", "Bollywood", feed.bollywood),
            shelf("south_indian", "South Indian", feed.southIndian),
            shelf("action", "Action", feed.action),
            shelf("scifi", "Sci-Fi", feed.scifi),
            shelf("comedy", "Comedy", feed.comedy),
            shelf("horror", "Horror", feed.horror),
        )
    }

    suspend fun getSeriesShelves(): List<CinemaShelf> {
        val feed = fetchFeed()
        return listOfNotNull(
            shelf("series", "Popular TV Series", feed.series),
            shelf("pakistani_dramas", "Pakistani Dramas", feed.pakistaniDramas),
            shelf("indian_dramas", "Indian Dramas", feed.indianDramas),
            shelf("kdrama", "K-Dramas", feed.kdrama),
            shelf("asian_drama", "Asian & K-Dramas", feed.asianDrama),
            shelf("anime", "Anime Series", feed.anime),
        )
    }

    suspend fun search(query: String): List<CinemaItem> {
        val clean = query.trim()
        if (clean.isEmpty()) return emptyList()
        return api.search(clean).results.mapNotNull { it.toDomain() }
    }

    suspend fun getDetail(subjectId: String): Pair<CinemaDetail, List<CinemaItem>> = coroutineScope {
        val detDeferred = async { api.getDetail(subjectId) }
        val feedDeferred = async { runCatching { fetchFeed() }.getOrNull() }

        val det = detDeferred.await()
        val seasonsRaw = if (det.seasons.isNotEmpty()) {
            det.seasons
        } else if (det.type.equals("Series", true) || det.type.equals("TV Series", true)) {
            runCatching { api.getEpisodes(subjectId).seasons }.getOrDefault(emptyList())
        } else {
            emptyList()
        }

        val seasons = seasonsRaw.map { s ->
            val eps = if (s.episodes.isNotEmpty()) {
                s.episodes.map { e ->
                    EpisodeInfo(
                        season = s.season,
                        episode = e.episode,
                        title = e.title?.takeIf { it.isNotBlank() } ?: "Episode ${e.episode}",
                        thumbnail = CinemaApiService.resolveImageUrl(e.thumbnail)
                    )
                }
            } else {
                (1..s.episodeCount.coerceAtLeast(1)).map { epNum ->
                    EpisodeInfo(season = s.season, episode = epNum, title = "Episode $epNum")
                }
            }
            SeasonInfo(season = s.season, episodes = eps)
        }

        val dubs = det.dubs.mapNotNull { d ->
            val sid = d.subjectId?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            DubTrack(subjectId = sid, label = d.langName?.takeIf { it.isNotBlank() } ?: "Audio")
        }

        val detail = CinemaDetail(
            id = det.subjectId?.takeIf { it.isNotBlank() } ?: subjectId,
            title = det.title?.takeIf { it.isNotBlank() } ?: "CinemaTV",
            description = det.description?.takeIf { it.isNotBlank() } ?: "Stream in Full HD on CinemaTV.",
            posterUrl = CinemaApiService.resolveImageUrl(det.cover),
            backdropUrl = CinemaApiService.resolveImageUrl(det.backdrop ?: det.cover),
            year = det.releaseDate?.take(4).orEmpty().ifBlank { "2026" },
            rating = (det.imdbRating ?: det.rating)?.takeIf { it.isNotBlank() && it != "N/A" } ?: "8.0",
            duration = det.durationFormatted ?: det.duration ?: "HD",
            genre = det.genre?.takeIf { it.isNotBlank() } ?: "Drama",
            type = det.type?.takeIf { it.isNotBlank() } ?: "Movie",
            director = det.director,
            cast = det.cast,
            language = det.language,
            detailPath = det.detailPath,
            contentRating = det.contentRating?.takeIf { it.isNotBlank() },
            dubs = dubs,
            seasons = seasons
        )

        val feed = feedDeferred.await()
        val similarPool = if (detail.isSeries) {
            feed?.series.orEmpty() + feed?.asianDrama.orEmpty()
        } else {
            feed?.trending.orEmpty() + feed?.cinema.orEmpty()
        }
        val similar = similarPool
            .filter { it.subjectId != subjectId }
            .distinctBy { it.subjectId }
            .take(10)
            .mapNotNull { it.toDomain() }

        detail to similar
    }

    suspend fun getSportsChannels(): List<com.cinematv.app.data.model.SportChannelDto> {
        return runCatching { api.getSportsChannels().channels }.getOrDefault(emptyList())
    }

    suspend fun getPlayback(
        subjectId: String,
        season: Int = 0,
        episode: Int = 0,
        detailPath: String? = null
    ): PlaybackBundle = coroutineScope {
        if (subjectId.startsWith("sport_")) {
            val cleanId = subjectId.removePrefix("sport_")
            val spResp = runCatching { api.resolveSportsStreams(cleanId) }.getOrNull()
            val sortedRaw = spResp?.streams.orEmpty().sortedByDescending { it.healthy }
            val streams = sortedRaw.mapNotNull { s ->
                val rawUrl = s.url.takeIf { it.isNotBlank() } ?: return@mapNotNull null
                val fullUrl = if (rawUrl.startsWith("http")) rawUrl else "${CinemaApiService.BASE_URL.trimEnd('/')}$rawUrl"
                StreamOption(
                    url = fullUrl,
                    quality = s.name.ifBlank { s.quality },
                    format = s.format,
                    sizeMb = 0.0,
                    codec = "h264",
                    referer = CinemaApiService.BASE_URL
                )
            }
            return@coroutineScope PlaybackBundle(
                title = "Live Sports",
                streams = streams,
                subtitles = emptyList(),
                resolvedLanguage = "Live"
            )
        }

        val streamDef = async { api.getStreams(subjectId, season, episode, detailPath) }
        val capDef = async { runCatching { api.getCaptions(subjectId, season, episode) }.getOrNull() }

        val stResp = streamDef.await()
        val streams = stResp.streams.mapNotNull { s ->
            val u = s.url?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            val fmt = s.format ?: "MP4"
            if (fmt.equals("DASH", ignoreCase = true) || u.contains(".mpd")) return@mapNotNull null
            val rawRef = s.headers?.get("Referer") ?: "https://movie-box.co/"
            val safeRef = if (rawRef.contains("aoneroom.com")) "https://movie-box.co/" else rawRef
            StreamOption(
                url = u,
                quality = s.quality ?: "1080p",
                format = fmt,
                sizeMb = s.sizeMb ?: 0.0,
                codec = s.codec ?: "h264",
                referer = safeRef
            )
        }

        var rawCaptions = capDef.await()?.captions.orEmpty()
        val resolvedSid = stResp.resolvedSubjectId
        if (rawCaptions.isEmpty() && !resolvedSid.isNullOrBlank() && resolvedSid != subjectId) {
            rawCaptions = runCatching { api.getCaptions(resolvedSid, season, episode).captions }.getOrDefault(emptyList())
        }

        val subs = rawCaptions.mapNotNull { c ->
            val resolved = CinemaApiService.resolveCaptionUrl(c.url) ?: return@mapNotNull null
            SubtitleOption(
                id = c.id ?: resolved,
                language = c.language ?: "English",
                url = resolved
            )
        }

        PlaybackBundle(
            title = stResp.title ?: "Now Playing",
            streams = streams,
            subtitles = subs,
            resolvedLanguage = stResp.resolvedLanguage
        )
    }

    private fun shelf(id: String, title: String, cards: List<CardDto>): CinemaShelf? {
        val items = cards.mapNotNull { it.toDomain() }
        return if (items.isEmpty()) null else CinemaShelf(id = id, title = title, items = items)
    }

    private fun CardDto.toDomain(): CinemaItem? {
        val sid = subjectId?.takeIf { it.isNotBlank() } ?: return null
        val t = title?.takeIf { it.isNotBlank() } ?: return null
        val img = CinemaApiService.resolveImageUrl(cover)
        return CinemaItem(
            id = sid,
            title = t,
            posterUrl = img,
            backdropUrl = img,
            year = year?.take(4).orEmpty(),
            rating = (imdbRating ?: rating)?.takeIf { it.isNotBlank() && it != "N/A" }.orEmpty(),
            genre = genre.orEmpty(),
            type = type ?: "Movie",
            detailPath = detailPath,
            description = description.orEmpty()
        )
    }
}
