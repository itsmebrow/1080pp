package com.cinescope.guide

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import androidx.core.app.NotificationCompat
import com.facebook.react.bridge.*
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * React Native Module that bridges the JS layer with DownloadService.
 * Uses both direct in-process DownloadBridge and Android BroadcastReceiver
 * for 100% reliable event delivery on all Android versions.
 */
class DownloadModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    companion object {
        const val MODULE_NAME = "MovieVerseDownloader"
    }

    private val bridgeListener = object : DownloadBridge.Listener {
        override fun onProgress(taskId: String, written: Long, total: Long) {
            emit("MVDownloadProgress", Arguments.createMap().apply {
                putString("taskId", taskId)
                putDouble("written", written.toDouble())
                putDouble("total", total.toDouble())
            })
        }

        override fun onComplete(taskId: String, localUri: String) {
            emit("MVDownloadComplete", Arguments.createMap().apply {
                putString("taskId", taskId)
                putString("localUri", localUri)
            })
        }

        override fun onError(taskId: String, error: String) {
            emit("MVDownloadError", Arguments.createMap().apply {
                putString("taskId", taskId)
                putString("error", error)
            })
        }

        override fun onPaused(taskId: String, written: Long, total: Long) {
            emit("MVDownloadPaused", Arguments.createMap().apply {
                putString("taskId", taskId)
                putDouble("written", written.toDouble())
                putDouble("total", total.toDouble())
            })
        }
    }

    private val broadcastReceiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context?, intent: Intent?) {
            when (intent?.action) {
                DownloadService.BROADCAST_PROGRESS -> {
                    val taskId  = intent.getStringExtra("task_id") ?: return
                    val written = intent.getLongExtra("written", 0)
                    val total   = intent.getLongExtra("total", 0)
                    emit("MVDownloadProgress", Arguments.createMap().apply {
                        putString("taskId", taskId)
                        putDouble("written", written.toDouble())
                        putDouble("total", total.toDouble())
                    })
                }
                DownloadService.BROADCAST_COMPLETE -> {
                    val taskId   = intent.getStringExtra("task_id") ?: return
                    val localUri = intent.getStringExtra("local_uri") ?: ""
                    emit("MVDownloadComplete", Arguments.createMap().apply {
                        putString("taskId", taskId)
                        putString("localUri", localUri)
                    })
                }
                DownloadService.BROADCAST_ERROR -> {
                    val taskId = intent.getStringExtra("task_id") ?: return
                    val error  = intent.getStringExtra("error") ?: "Unknown error"
                    emit("MVDownloadError", Arguments.createMap().apply {
                        putString("taskId", taskId)
                        putString("error", error)
                    })
                }
                DownloadService.BROADCAST_PAUSED -> {
                    val taskId  = intent.getStringExtra("task_id") ?: return
                    val written = intent.getLongExtra("written", 0)
                    val total   = intent.getLongExtra("total", 0)
                    emit("MVDownloadPaused", Arguments.createMap().apply {
                        putString("taskId", taskId)
                        putDouble("written", written.toDouble())
                        putDouble("total", total.toDouble())
                    })
                }
            }
        }
    }

    override fun getName(): String = MODULE_NAME

    override fun getConstants(): Map<String, Any> {
        val constants = HashMap<String, Any>()
        try {
            val pInfo = reactContext.packageManager.getPackageInfo(reactContext.packageName, 0)
            val vCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                pInfo.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                pInfo.versionCode.toLong()
            }
            constants["nativeVersionCode"] = vCode
            constants["nativeVersionName"] = pInfo.versionName ?: ""
        } catch (_: Exception) {
            constants["nativeVersionCode"] = 0L
            constants["nativeVersionName"] = ""
        }
        return constants
    }

    override fun initialize() {
        super.initialize()
        // Register direct in-process listener (guaranteed delivery)
        DownloadBridge.listener = bridgeListener

        // Also register system broadcast receiver as fallback
        val filter = IntentFilter().apply {
            addAction(DownloadService.BROADCAST_PROGRESS)
            addAction(DownloadService.BROADCAST_COMPLETE)
            addAction(DownloadService.BROADCAST_ERROR)
            addAction(DownloadService.BROADCAST_PAUSED)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            reactContext.registerReceiver(broadcastReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            reactContext.registerReceiver(broadcastReceiver, filter)
        }
    }

    override fun invalidate() {
        DownloadBridge.listener = null
        try { reactContext.unregisterReceiver(broadcastReceiver) } catch (_: Exception) {}
        super.invalidate()
    }

    @ReactMethod
    fun startDownload(taskId: String, url: String, filename: String, title: String) {
        DownloadService.startDownload(reactContext, taskId, url, filename, title)
    }

    @ReactMethod
    fun cancelDownload(taskId: String) {
        DownloadService.cancelDownload(reactContext, taskId)
    }

    @ReactMethod
    fun pauseDownload(taskId: String) {
        DownloadService.pauseDownload(reactContext, taskId)
    }

    @ReactMethod
    fun resumeDownload(taskId: String) {
        DownloadService.resumeDownload(reactContext, taskId)
    }

    @ReactMethod
    fun getActiveSnapshots(promise: Promise) {
        try {
            val map = Arguments.createMap()
            DownloadBridge.getAllSnapshots().forEach { (k, v) ->
                map.putMap(k, Arguments.createMap().apply {
                    putString("taskId", v.taskId)
                    putDouble("written", v.written.toDouble())
                    putDouble("total", v.total.toDouble())
                    putInt("progress", v.progress)
                })
            }
            promise.resolve(map)
        } catch (e: Exception) {
            promise.resolve(Arguments.createMap())
        }
    }

    @ReactMethod
    fun resolveFilePath(contentUriStr: String, filename: String, promise: Promise) {
        try {
            val fileDir = java.io.File(android.os.Environment.getExternalStoragePublicDirectory(android.os.Environment.DIRECTORY_DOWNLOADS), "movieverse")
            val directFile = java.io.File(fileDir, filename)
            if (directFile.exists()) {
                promise.resolve("file://${directFile.absolutePath}")
                return
            }
            val uri = android.net.Uri.parse(contentUriStr)
            if (uri.scheme == "content") {
                val proj = arrayOf(android.provider.MediaStore.MediaColumns.DATA)
                reactContext.contentResolver.query(uri, proj, null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val idx = cursor.getColumnIndex(android.provider.MediaStore.MediaColumns.DATA)
                        if (idx >= 0) {
                            val path = cursor.getString(idx)
                            if (!path.isNullOrEmpty() && java.io.File(path).exists()) {
                                promise.resolve("file://$path")
                                return
                            }
                        }
                    }
                }
            }
            promise.resolve(contentUriStr)
        } catch (e: Exception) {
            promise.resolve(contentUriStr)
        }
    }

    @ReactMethod
    fun deleteFile(uriOrPath: String, filename: String, promise: Promise) {
        var deletedAny = false
        try {
            // 1. Delete via content:// URI if provided
            if (uriOrPath.startsWith("content://")) {
                try {
                    val rows = reactContext.contentResolver.delete(android.net.Uri.parse(uriOrPath), null, null)
                    if (rows > 0) deletedAny = true
                } catch (_: Exception) {}
            } else if (uriOrPath.startsWith("file://") || uriOrPath.startsWith("/")) {
                val path = uriOrPath.removePrefix("file://")
                val f = java.io.File(path)
                if (f.exists() && f.delete()) deletedAny = true
            }

            // 2. Delete from MediaStore Downloads by DISPLAY_NAME (handles Android 10+ scoped storage)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && filename.isNotBlank()) {
                try {
                    val sel = "${android.provider.MediaStore.MediaColumns.DISPLAY_NAME} = ?"
                    val args = arrayOf(filename)
                    val rows = reactContext.contentResolver.delete(
                        android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                        sel,
                        args
                    )
                    if (rows > 0) deletedAny = true
                } catch (_: Exception) {}
            }

            // 3. Delete direct file in public Download/movieverse/ and matching subtitle files
            if (filename.isNotBlank()) {
                val fileDir = java.io.File(
                    android.os.Environment.getExternalStoragePublicDirectory(android.os.Environment.DIRECTORY_DOWNLOADS),
                    "movieverse"
                )
                val target = java.io.File(fileDir, filename)
                if (target.exists() && target.delete()) deletedAny = true

                val baseName = filename.substringBeforeLast('.')
                listOf("$baseName.vtt", "$baseName.srt").forEach { subName ->
                    val subFile = java.io.File(fileDir, subName)
                    if (subFile.exists()) subFile.delete()
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        try {
                            reactContext.contentResolver.delete(
                                android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                                "${android.provider.MediaStore.MediaColumns.DISPLAY_NAME} = ?",
                                arrayOf(subName)
                            )
                        } catch (_: Exception) {}
                    }
                }
            }
        } catch (_: Exception) {}
        promise.resolve(deletedAny)
    }

    @ReactMethod
    fun saveSubtitleFile(filename: String, content: String, promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val resolver = reactContext.contentResolver
                try {
                    resolver.delete(
                        android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                        "${android.provider.MediaStore.MediaColumns.DISPLAY_NAME} = ?",
                        arrayOf(filename)
                    )
                } catch (_: Exception) {}
                val values = android.content.ContentValues().apply {
                    put(android.provider.MediaStore.Downloads.DISPLAY_NAME, filename)
                    put(android.provider.MediaStore.Downloads.MIME_TYPE, "text/vtt")
                    put(android.provider.MediaStore.Downloads.RELATIVE_PATH, "Download/movieverse")
                }
                val uri = resolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                if (uri != null) {
                    resolver.openOutputStream(uri)?.use { os ->
                        os.write(content.toByteArray(Charsets.UTF_8))
                    }
                    promise.resolve(uri.toString())
                    return
                }
            } else {
                val fileDir = java.io.File(
                    android.os.Environment.getExternalStoragePublicDirectory(android.os.Environment.DIRECTORY_DOWNLOADS),
                    "movieverse"
                )
                if (!fileDir.exists()) fileDir.mkdirs()
                val file = java.io.File(fileDir, filename)
                file.writeText(content, Charsets.UTF_8)
                promise.resolve("file://${file.absolutePath}")
                return
            }
        } catch (_: Exception) {}
        promise.resolve(null)
    }

    @ReactMethod
    fun cleanupUpdateApks(promise: Promise) {
        var count = 0
        try {
            // 1. Clean MediaStore MovieVerse_Update*.apk
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                try {
                    count += reactContext.contentResolver.delete(
                        android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                        "${android.provider.MediaStore.MediaColumns.DISPLAY_NAME} LIKE ?",
                        arrayOf("MovieVerse_Update%.apk")
                    )
                } catch (_: Exception) {}
            }
            // 2. Clean Download/movieverse/MovieVerse_Update*.apk
            val fileDir = java.io.File(
                android.os.Environment.getExternalStoragePublicDirectory(android.os.Environment.DIRECTORY_DOWNLOADS),
                "movieverse"
            )
            fileDir.listFiles()?.forEach { f ->
                if (f.name.startsWith("MovieVerse_Update") && f.name.endsWith(".apk")) {
                    if (f.delete()) count++
                }
            }
            // 3. Clean app cacheDir and filesDir
            listOf(reactContext.cacheDir, reactContext.filesDir).forEach { dir ->
                dir?.listFiles()?.forEach { f ->
                    if (f.name.startsWith("MovieVerse_Update") && f.name.endsWith(".apk")) {
                        if (f.delete()) count++
                    }
                }
            }
        } catch (_: Exception) {}
        promise.resolve(count)
    }

    @ReactMethod
    fun showNewReleaseNotification(title: String, body: String, notifId: Int, promise: Promise) {
        try {
            val nm = reactContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val channelId = "movieverse_releases"
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val ch = NotificationChannel(
                    channelId,
                    "New Movies & Series",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "Alerts when new blockbuster movies and series are added"
                }
                nm.createNotificationChannel(ch)
            }
            val launchIntent = reactContext.packageManager.getLaunchIntentForPackage(reactContext.packageName)?.apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val pi = if (launchIntent != null) {
                PendingIntent.getActivity(
                    reactContext,
                    notifId,
                    launchIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
            } else null

            val notif = NotificationCompat.Builder(reactContext, channelId)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .apply { if (pi != null) setContentIntent(pi) }
                .build()
            nm.notify(notifId, notif)
            promise.resolve(true)
        } catch (_: Exception) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun addListener(eventName: String) { /* Required for RN event emitter */ }

    @ReactMethod
    fun removeListeners(count: Double) { /* Required for RN event emitter */ }

    private fun emit(event: String, params: WritableMap) {
        try {
            reactContext
                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(event, params)
        } catch (_: Exception) {}
    }
}
