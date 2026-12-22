package com.cinematv.app.ui.screens

import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.foundation.layout.PaddingValues
import com.cinematv.app.player.TvUpscaleEffects
import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Color as AndroidColor
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.util.LruCache
import android.util.TypedValue
import android.view.KeyEvent
import androidx.activity.compose.BackHandler
import androidx.annotation.OptIn
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.AspectRatio
import androidx.compose.material.icons.rounded.ClosedCaption
import androidx.compose.material.icons.rounded.Forward10
import androidx.compose.material.icons.rounded.HighQuality
import androidx.compose.material.icons.rounded.Palette
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Replay10
import androidx.compose.material.icons.rounded.SkipNext
import androidx.compose.material.icons.rounded.SkipPrevious
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.CaptionStyleCompat
import androidx.media3.ui.PlayerView
import androidx.tv.material3.Button
import androidx.tv.material3.ButtonDefaults
import androidx.tv.material3.Icon
import androidx.tv.material3.IconButton
import androidx.tv.material3.IconButtonDefaults
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Text
import com.cinematv.app.data.remote.CinemaApiService
import com.cinematv.app.data.remote.TvAdManager
import com.cinematv.app.ui.components.CinemaErrorView
import com.cinematv.app.ui.components.CinemaLoadingView
import com.cinematv.app.ui.components.TvSmartlinkAdView
import com.cinematv.app.ui.theme.CinemaColors
import com.cinematv.app.ui.viewmodel.PlayerViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import java.util.Locale
import java.util.concurrent.TimeUnit

@OptIn(UnstableApi::class)
@Composable
fun PlayerScreen(
    subjectId: String,
    title: String,
    posterUrl: String,
    type: String,
    season: Int,
    episode: Int,
    detailPath: String?,
    resumePositionMs: Long,
    viewModel: PlayerViewModel,
    onBack: () -> Unit,
    onPlayNextEpisode: (season: Int, episode: Int) -> Unit = { _, _ -> },
) {
    val state by viewModel.uiState.collectAsState()
    val context = LocalContext.current
    val activity = context as? Activity

    var showControls by remember { mutableStateOf(true) }
    var showQualityMenu by remember { mutableStateOf(false) }
    var showSubtitleMenu by remember { mutableStateOf(false) }
    var showSubStyleMenu by remember { mutableStateOf(false) }
    var subColorIndex by remember { mutableIntStateOf(0) } // 0=White,1=Yellow,2=Cyan,3=Green
    var subBgIndex by remember { mutableIntStateOf(0) } // 0=Transparent,1=Semi-Black,2=Solid Black
    var subSizeIndex by remember { mutableIntStateOf(1) } // 0=Small,1=Medium,2=Large
    var showPauseAd by remember { mutableStateOf(false) }
    var wasPauseAdVisible by remember { mutableStateOf(false) }
    val pauseResumeFocus = remember { FocusRequester() }
    var showNextEpisodeOverlay by remember { mutableStateOf(false) }
    var nextEpSecondsLeft by remember { mutableIntStateOf(8) }
    val nextEpPlayFocus = remember { FocusRequester() }
    var showRatingOverlay by remember(subjectId, season, episode) { mutableStateOf(false) }
    var ratingOverlayShownOnce by remember(subjectId, season, episode) { mutableStateOf(false) }
    var seekPreviewBitmap by remember { mutableStateOf<Bitmap?>(null) }
    val seekFrameCache = remember(subjectId, season, episode) {
        object : LruCache<Long, Bitmap>(24) {}
    }
    var pendingRestoreMs by remember(subjectId, season, episode) { mutableLongStateOf(resumePositionMs) }
    var seekPreviewActive by remember { mutableStateOf(false) }
    var seekPreviewTargetMs by remember { mutableLongStateOf(0L) }
    var seekPreviewDeltaSec by remember { mutableIntStateOf(0) }
    var seekPreviewRateLabel by remember { mutableStateOf("1x") }
    var seekPreviewTick by remember { mutableLongStateOf(0L) }
    var lastSeekStepAtMs by remember { mutableLongStateOf(0L) }
    var isRewindFocused by remember { mutableStateOf(false) }
    var isForwardFocused by remember { mutableStateOf(false) }
    var isPlaying by remember { mutableStateOf(true) }
    var isBuffering by remember { mutableStateOf(false) }
    var currentPositionMs by remember { mutableLongStateOf(resumePositionMs) }
    var durationMs by remember { mutableLongStateOf(0L) }
    var interactionTick by remember { mutableLongStateOf(0L) }
    val playPauseFocus = remember { FocusRequester() }

    // Sponsor pre-roll & post-roll Smartlink state (non-blocking: ExoPlayer buffers underneath)
    var showPreroll by remember { mutableStateOf(false) }
    var prerollSecondsLeft by remember { mutableIntStateOf(5) }
    var sponsorName by remember { mutableStateOf("MovieVerse Sponsor") }
    var prerollSmartlinkUrl by remember { mutableStateOf("https://uplcm.com/4/12213398") }
    var postrollSmartlinkUrl by remember { mutableStateOf("https://asiafilm.org/4/c59f31c3db10b336a8c574304c2e9b41") }
    val skipAdFocus = remember { FocusRequester() }

    var showPostroll by remember { mutableStateOf(false) }
    var postrollSecondsLeft by remember { mutableIntStateOf(4) }
    val postrollContinueFocus = remember { FocusRequester() }

    val playEpisodeWithAd: (Int, Int) -> Unit = { targetSeason, targetEp ->
        if (activity != null) {
            TvAdManager.requestInterstitial(
                activity = activity,
                placement = "next_episode",
                episodeIndex = targetEp,
                isLoadingSpinnerVisible = state.loading,
            ) {
                onPlayNextEpisode(targetSeason, targetEp)
            }
        } else {
            onPlayNextEpisode(targetSeason, targetEp)
        }
    }

    LaunchedEffect(showNextEpisodeOverlay) {
        if (showNextEpisodeOverlay) {
            nextEpSecondsLeft = 8
            delay(100L)
            runCatching { nextEpPlayFocus.requestFocus() }
            while (nextEpSecondsLeft > 0) {
                delay(1000L)
                nextEpSecondsLeft--
            }
            val nx = state.nextEpisode
            if (nx != null && showNextEpisodeOverlay) {
                showNextEpisodeOverlay = false
                playEpisodeWithAd(nx.season, nx.episode)
            }
        }
    }

    LaunchedEffect(showPostroll) {
        if (showPostroll) {
            runCatching { postrollContinueFocus.requestFocus() }
            while (postrollSecondsLeft > 0) {
                delay(1000L)
                postrollSecondsLeft--
            }
            delay(1200L)
            onBack()
        }
    }

    LaunchedEffect(subjectId, season, episode) {
        TvAdManager.resetViewingSessionAdState()
        val adCfg = TvAdManager.getConfig()
        prerollSmartlinkUrl = adCfg.monetag.directLink
            .ifBlank { adCfg.adsterra.directLink }
            .ifBlank { adCfg.videoPreroll.sponsorUrl }
            .ifBlank { "https://uplcm.com/4/12213398" }
        postrollSmartlinkUrl = adCfg.adsterra.directLink
            .ifBlank { adCfg.videoPreroll.sponsorUrl }
            .ifBlank { adCfg.monetag.directLink }
            .ifBlank { "https://asiafilm.org/4/c59f31c3db10b336a8c574304c2e9b41" }
        val isLiveSport = subjectId.startsWith("sport_")
        var admobPrerollShown = false
        if (isLiveSport && activity != null) {
            TvAdManager.requestInterstitial(
                activity = activity,
                placement = "live_preroll",
                isLoadingSpinnerVisible = false,
            ) { shown ->
                admobPrerollShown = shown
            }
        }
        if (!admobPrerollShown && TvAdManager.shouldShowPreroll(adCfg)) {
            TvAdManager.markPrerollShown()
            sponsorName = adCfg.videoPreroll.sponsorName.ifBlank { "MovieVerse Sponsor" }
            prerollSecondsLeft = adCfg.videoPreroll.durationSeconds.coerceIn(3, 10)
            showPreroll = true
        }
        viewModel.loadStream(
            subjectId = subjectId,
            title = title,
            posterUrl = posterUrl,
            type = type,
            season = season,
            episode = episode,
            detailPath = detailPath,
        )
    }

    LaunchedEffect(showPreroll) {
        if (showPreroll) {
            runCatching { skipAdFocus.requestFocus() }
            while (prerollSecondsLeft > 0) {
                delay(1000L)
                prerollSecondsLeft--
            }
            delay(1500L)
            showPreroll = false
        }
    }

    val okHttpClient = remember {
        OkHttpClient.Builder()
            .connectTimeout(25, TimeUnit.SECONDS)
            .readTimeout(45, TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(true)
            .build()
    }

    val exoPlayer = remember(context) {
        val headers = mapOf(
            "Referer" to "https://movie-box.co/",
            "User-Agent" to "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        )
        val dataSourceFactory = OkHttpDataSource.Factory(okHttpClient)
            .setDefaultRequestProperties(headers)
        val audioAttrs = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
            .build()
        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(
                15_000, // minBufferMs
                45_000, // maxBufferMs
                2_000,  // bufferForPlaybackMs (fast live startup)
                4_000,  // bufferForPlaybackAfterRebufferMs
            )
            .build()
        ExoPlayer.Builder(context)
            .setLoadControl(loadControl)
            .setAudioAttributes(audioAttrs, true)
            .setMediaSourceFactory(DefaultMediaSourceFactory(dataSourceFactory))
            .setVideoScalingMode(C.VIDEO_SCALING_MODE_SCALE_TO_FIT)
            .setVideoChangeFrameRateStrategy(C.VIDEO_CHANGE_FRAME_RATE_STRATEGY_ONLY_IF_SEAMLESS)
            .build()
            .apply {
                volume = 1f
                playWhenReady = true
            }
    }

    val handleExitRequest: () -> Unit = {
        viewModel.saveProgress(subjectId, exoPlayer.currentPosition, exoPlayer.duration)
        val watchedSec = (exoPlayer.currentPosition / 1000L).toInt().coerceAtLeast(0)
        val adCfg = TvAdManager.getCachedOrDefault()
        if (activity != null) {
            exoPlayer.pause()
            TvAdManager.requestInterstitial(
                activity = activity,
                placement = "player_exit",
                watchedSeconds = watchedSec,
                isLoadingSpinnerVisible = state.loading,
            ) { shown ->
                if (shown) {
                    onBack()
                } else if (!showPostroll && TvAdManager.shouldShowPostroll(adCfg)) {
                    TvAdManager.markPostrollShown()
                    postrollSecondsLeft = 4
                    showPostroll = true
                } else {
                    onBack()
                }
            }
        } else if (!showPostroll && TvAdManager.shouldShowPostroll(adCfg)) {
            TvAdManager.markPostrollShown()
            exoPlayer.pause()
            postrollSecondsLeft = 4
            showPostroll = true
        } else {
            onBack()
        }
    }

    BackHandler {
        when {
            showPostroll -> if (postrollSecondsLeft <= 0) onBack()
            showPauseAd -> {
                showPauseAd = false
                exoPlayer.play()
            }
            showSubStyleMenu -> showSubStyleMenu = false
            showQualityMenu -> showQualityMenu = false
            showSubtitleMenu -> showSubtitleMenu = false
            showControls -> showControls = false
            else -> handleExitRequest()
        }
    }

    val latestActiveSub by rememberUpdatedState(state.activeSubtitle)

    DisposableEffect(exoPlayer) {
        val listener = object : Player.Listener {
            override fun onIsPlayingChanged(playing: Boolean) {
                isPlaying = playing
                if (!playing) {
                    viewModel.saveProgress(subjectId, exoPlayer.currentPosition, exoPlayer.duration)
                }
            }

            override fun onPlaybackStateChanged(playbackState: Int) {
                isBuffering = (playbackState == Player.STATE_BUFFERING)
                if (playbackState == Player.STATE_READY) {
                    durationMs = exoPlayer.duration.coerceAtLeast(0L)
                    if (pendingRestoreMs > 0L) {
                        if (kotlin.math.abs(exoPlayer.currentPosition - pendingRestoreMs) > 3_000L) {
                            exoPlayer.seekTo(pendingRestoreMs)
                        }
                        pendingRestoreMs = 0L
                    }
                } else if (playbackState == Player.STATE_ENDED) {
                    val nx = state.nextEpisode
                    if (nx != null) {
                        viewModel.saveProgress(
                            subjectId = subjectId,
                            positionMs = 0L,
                            durationMs = 0L,
                            overrideSeason = nx.season,
                            overrideEpisode = nx.episode,
                            overrideRatio = 0.02f
                        )
                        showNextEpisodeOverlay = true
                    } else {
                        viewModel.saveProgress(subjectId, exoPlayer.duration.coerceAtLeast(1L), exoPlayer.duration.coerceAtLeast(1L))
                        handleExitRequest()
                    }
                }
            }

            override fun onTracksChanged(tracks: androidx.media3.common.Tracks) {
                val sub = latestActiveSub
                if (sub != null) {
                    val builder = exoPlayer.trackSelectionParameters.buildUpon()
                        .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                        .setPreferredTextLanguage(sub.language)
                        .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                    val textGroups = tracks.groups.filter { it.type == C.TRACK_TYPE_TEXT }
                    for (group in textGroups) {
                        for (i in 0 until group.length) {
                            val fmt = group.getTrackFormat(i)
                            if (fmt.id == sub.id || fmt.label.equals(sub.language, ignoreCase = true) || fmt.language.equals(sub.language, ignoreCase = true)) {
                                builder.setOverrideForType(androidx.media3.common.TrackSelectionOverride(group.mediaTrackGroup, i))
                                break
                            }
                        }
                    }
                    exoPlayer.trackSelectionParameters = builder.build()
                }
            }

            override fun onPlayerError(error: PlaybackException) {
                viewModel.switchToProxyFallback()
            }
        }
        exoPlayer.addListener(listener)
        onDispose {
            viewModel.saveProgress(subjectId, exoPlayer.currentPosition, exoPlayer.duration)
            exoPlayer.removeListener(listener)
            exoPlayer.release()
        }
    }

    val activeStream = state.activeStream
    val activeSub = state.activeSubtitle

    LaunchedEffect(state.loading, activeStream?.url, state.contentRating, state.contentReasons) {
        if (!state.loading && activeStream != null && !ratingOverlayShownOnce) {
            val hasRating = !state.contentRating.isNullOrBlank() || state.contentReasons.isNotEmpty()
            if (hasRating) {
                ratingOverlayShownOnce = true
                showRatingOverlay = true
                delay(6500L)
                showRatingOverlay = false
            }
        }
    }

    val seekSourceUrl = remember(activeStream?.url, state.useProxy) {
        val raw = activeStream?.url.orEmpty()
        if (raw.isBlank()) "" else if (state.useProxy) CinemaApiService.buildProxyStreamUrl(raw) else raw
    }

    var seekPreviewUnavailable by remember(seekSourceUrl) { mutableStateOf(false) }

    // Pre-initialize MediaMetadataRetriever in the background for VOD MP4s so seek frames appear instantly
    LaunchedEffect(seekSourceUrl) {
        seekPreviewBitmap = null
        seekPreviewUnavailable = false
        if (seekSourceUrl.isBlank() || subjectId.startsWith("sport_") || seekSourceUrl.contains(".m3u8")) {
            seekPreviewUnavailable = true
        }
    }

    LaunchedEffect(seekPreviewActive, seekSourceUrl) {
        if (!seekPreviewActive || seekSourceUrl.isBlank() || seekPreviewUnavailable) return@LaunchedEffect
        withContext(Dispatchers.IO) {
            val retriever = MediaMetadataRetriever()
            var initialized = false
            try {
                val ref = activeStream?.referer?.takeIf { it.isNotBlank() } ?: "https://movie-box.co/"
                val hdrs = mapOf(
                    "Referer" to ref,
                    "User-Agent" to "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
                )
                val ready = withTimeoutOrNull(4500L) {
                    retriever.setDataSource(seekSourceUrl, hdrs)
                    true
                } ?: false
                if (!ready) {
                    withContext(Dispatchers.Main) { seekPreviewUnavailable = true }
                    return@withContext
                }
                initialized = true
                var lastBucket = -1L
                while (seekPreviewActive) {
                    val target = seekPreviewTargetMs
                    val bucket = target / 3000L
                    if (bucket != lastBucket) {
                        lastBucket = bucket
                        val cached = seekFrameCache.get(bucket)
                        if (cached != null && !cached.isRecycled) {
                            withContext(Dispatchers.Main) { seekPreviewBitmap = cached }
                        } else {
                            val frame = withTimeoutOrNull(2500L) {
                                runCatching {
                                    retriever.getFrameAtTime(target * 1000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                                }.getOrNull()
                            }
                            if (frame != null) {
                                val scaled = Bitmap.createScaledBitmap(frame, 320, 180, true).also {
                                    if (it !== frame) frame.recycle()
                                }
                                seekFrameCache.put(bucket, scaled)
                                withContext(Dispatchers.Main) { seekPreviewBitmap = scaled }
                            }
                        }
                    }
                    delay(120L)
                }
            } catch (_: Throwable) {
                withContext(Dispatchers.Main) { seekPreviewUnavailable = true }
            } finally {
                if (initialized) runCatching { retriever.release() } else runCatching { retriever.release() }
            }
        }
    }

    // Auto-failover live sports if buffering stalls for >12s on a dead/slow feed
    LaunchedEffect(isBuffering, activeStream?.url, state.loading) {
        if (subjectId.startsWith("sport_") && isBuffering && !state.loading && activeStream != null) {
            delay(12_000L)
            if (isBuffering && !state.loading) {
                viewModel.switchToProxyFallback()
            }
        }
    }

    LaunchedEffect(activeStream?.url, state.useProxy) {
        if (activeStream == null) return@LaunchedEffect
        val targetUrl = if (state.useProxy) {
            CinemaApiService.buildProxyStreamUrl(activeStream.url)
        } else {
            activeStream.url
        }

        val restorePos = if (exoPlayer.currentPosition > 1000L) exoPlayer.currentPosition else resumePositionMs
        val mediaBuilder = MediaItem.Builder().setUri(Uri.parse(targetUrl))
        val subConfigs = state.subtitles
            .filter { it.url.isNotBlank() }
            .map { sub ->
                MediaItem.SubtitleConfiguration.Builder(Uri.parse(sub.url))
                    .setId(sub.id)
                    .setMimeType(MimeTypes.TEXT_VTT)
                    .setLanguage(sub.language)
                    .setLabel(sub.language)
                    .setSelectionFlags(if (sub.url == activeSub?.url) C.SELECTION_FLAG_DEFAULT else 0)
                    .build()
            }
        if (subConfigs.isNotEmpty()) {
            mediaBuilder.setSubtitleConfigurations(subConfigs)
        }
        if (restorePos > 0L) {
            exoPlayer.setMediaItem(mediaBuilder.build(), restorePos)
        } else {
            exoPlayer.setMediaItem(mediaBuilder.build())
        }
        exoPlayer.prepare()
        exoPlayer.playWhenReady = !showPreroll
    }

    LaunchedEffect(activeSub?.url) {
        val builder = exoPlayer.trackSelectionParameters.buildUpon()
        if (activeSub == null) {
            builder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
        } else {
            builder.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
            builder.setPreferredTextLanguage(activeSub.language)
            builder.clearOverridesOfType(C.TRACK_TYPE_TEXT)
            val textGroups = exoPlayer.currentTracks.groups.filter { it.type == C.TRACK_TYPE_TEXT }
            for (group in textGroups) {
                for (i in 0 until group.length) {
                    val fmt = group.getTrackFormat(i)
                    if (fmt.id == activeSub.id || fmt.label.equals(activeSub.language, ignoreCase = true) || fmt.language.equals(activeSub.language, ignoreCase = true)) {
                        builder.setOverrideForType(androidx.media3.common.TrackSelectionOverride(group.mediaTrackGroup, i))
                        break
                    }
                }
            }
        }
        exoPlayer.trackSelectionParameters = builder.build()
    }

    LaunchedEffect(showPreroll) {
        if (!showPreroll && state.activeStream != null && !exoPlayer.isPlaying) {
            exoPlayer.playWhenReady = true
            exoPlayer.play()
        }
    }

    LaunchedEffect(exoPlayer) {
        var tick = 0
        while (true) {
            currentPositionMs = exoPlayer.currentPosition.coerceAtLeast(0L)
            durationMs = exoPlayer.duration.coerceAtLeast(0L)
            tick++
            if (tick % 6 == 0 && exoPlayer.isPlaying && currentPositionMs >= 1_000L) {
                viewModel.saveProgress(subjectId, currentPositionMs, durationMs)
            }
            delay(500L)
        }
    }

    LaunchedEffect(showControls, isPlaying, interactionTick, showQualityMenu, showSubtitleMenu, showSubStyleMenu, showPauseAd) {
        if (showControls && isPlaying && !showQualityMenu && !showSubtitleMenu && !showSubStyleMenu && !showPauseAd) {
            delay(5000L)
            showControls = false
        }
    }

    LaunchedEffect(seekPreviewTick) {
        if (seekPreviewTick > 0L) {
            seekPreviewActive = true
            delay(1400L)
            seekPreviewActive = false
            seekPreviewDeltaSec = 0
        }
    }

    LaunchedEffect(showPauseAd) {
        if (showPauseAd) {
            wasPauseAdVisible = true
            delay(80L)
            runCatching { pauseResumeFocus.requestFocus() }
        } else if (wasPauseAdVisible) {
            wasPauseAdVisible = false
            showControls = true
            delay(80L)
            runCatching { playPauseFocus.requestFocus() }
        }
    }

    val triggerPauseWithSmartlink: () -> Unit = {
        exoPlayer.pause()
        val adCfg = TvAdManager.getCachedOrDefault()
        if (!showPreroll && !showPostroll && TvAdManager.shouldShowPauseAd(adCfg)) {
            TvAdManager.markPauseAdShown()
            showPauseAd = true
        }
    }

    var resizeMode by remember { mutableIntStateOf(AspectRatioFrameLayout.RESIZE_MODE_FIT) }
    var tvUpscaleEnhanced by remember { mutableStateOf(false) }
    var streamReported by remember(subjectId, season, episode) { mutableStateOf(false) }
    val scaleLabel = when (resizeMode) {
        AspectRatioFrameLayout.RESIZE_MODE_ZOOM -> "Zoom"
        AspectRatioFrameLayout.RESIZE_MODE_FILL -> "Fill"
        else -> "Fit"
    }

    LaunchedEffect(resizeMode) {
        exoPlayer.videoScalingMode = if (resizeMode == AspectRatioFrameLayout.RESIZE_MODE_ZOOM) {
            C.VIDEO_SCALING_MODE_SCALE_TO_FIT_WITH_CROPPING
        } else {
            C.VIDEO_SCALING_MODE_SCALE_TO_FIT
        }
    }

    // Keep hardware zero-copy Surface decoding active so toggling Upscale never stalls MediaCodec
    LaunchedEffect(tvUpscaleEnhanced) {
        exoPlayer.videoScalingMode = if (resizeMode == AspectRatioFrameLayout.RESIZE_MODE_ZOOM) {
            C.VIDEO_SCALING_MODE_SCALE_TO_FIT_WITH_CROPPING
        } else {
            C.VIDEO_SCALING_MODE_SCALE_TO_FIT
        }
    }

    LaunchedEffect(showControls, showPreroll, state.loading, showQualityMenu, showSubtitleMenu, showSubStyleMenu, showPauseAd) {
        if (showControls && !showPreroll && !state.loading && !showQualityMenu && !showSubtitleMenu && !showSubStyleMenu && !showPostroll && !showPauseAd) {
            delay(80L)
            runCatching { playPauseFocus.requestFocus() }
        }
    }

    val triggerSeekStep: (Int, Int) -> Unit = { dir, repeatCount ->
        val now = android.os.SystemClock.uptimeMillis()
        // Throttle key-repeat floods so holding fast-forward/rewind stays smooth and controllable
        if (repeatCount > 0 && (now - lastSeekStepAtMs) < 120L) {
            // Skip intermediate repeat frames while keeping preview alive
            seekPreviewTick++
        } else {
            lastSeekStepAtMs = now
            val (stepSec, rateLabel) = when {
                repeatCount > 30 -> 35 to "6x"
                repeatCount > 16 -> 25 to "4x"
                repeatCount > 6 -> 15 to "2x"
                else -> 10 to "1x"
            }
            val basePos = if (seekPreviewActive) seekPreviewTargetMs else exoPlayer.currentPosition.coerceAtLeast(0L)
            val rawTarget = basePos + (dir * stepSec * 1000L)
            val maxPos = if (durationMs > 0L) durationMs else Long.MAX_VALUE
            val clamped = rawTarget.coerceIn(0L, maxPos)
            seekPreviewTargetMs = clamped
            seekPreviewDeltaSec += dir * stepSec
            seekPreviewRateLabel = rateLabel
            seekPreviewTick++
            exoPlayer.seekTo(clamped)
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black)
            .focusable()
            .onPreviewKeyEvent { event ->
                if (event.type == KeyEventType.KeyUp) {
                    val kc = event.nativeKeyEvent.keyCode
                    if ((kc == KeyEvent.KEYCODE_DPAD_CENTER || kc == KeyEvent.KEYCODE_ENTER) &&
                        showControls && !showQualityMenu && !showSubtitleMenu && !showSubStyleMenu && !showPauseAd &&
                        (isRewindFocused || isForwardFocused)
                    ) {
                        return@onPreviewKeyEvent true
                    }
                    return@onPreviewKeyEvent false
                }
                if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                interactionTick++
                when (event.nativeKeyEvent.keyCode) {
                    KeyEvent.KEYCODE_BACK -> {
                        when {
                            showPostroll -> { if (postrollSecondsLeft <= 0) onBack(); true }
                            showPauseAd -> { showPauseAd = false; exoPlayer.play(); true }
                            showSubStyleMenu -> { showSubStyleMenu = false; true }
                            showQualityMenu -> { showQualityMenu = false; true }
                            showSubtitleMenu -> { showSubtitleMenu = false; true }
                            showControls -> { showControls = false; true }
                            else -> { handleExitRequest(); true }
                        }
                    }
                    KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> {
                        if (showPauseAd) {
                            showPauseAd = false
                            exoPlayer.play()
                        } else if (exoPlayer.isPlaying) {
                            triggerPauseWithSmartlink()
                        } else {
                            exoPlayer.play()
                        }
                        showControls = true
                        true
                    }
                    KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> {
                        if (!showControls && !showPauseAd) {
                            showControls = true
                            true
                        } else if (showControls && !showQualityMenu && !showSubtitleMenu && !showSubStyleMenu && !showPauseAd && isRewindFocused) {
                            triggerSeekStep(-1, event.nativeKeyEvent.repeatCount)
                            true
                        } else if (showControls && !showQualityMenu && !showSubtitleMenu && !showSubStyleMenu && !showPauseAd && isForwardFocused) {
                            triggerSeekStep(1, event.nativeKeyEvent.repeatCount)
                            true
                        } else {
                            false
                        }
                    }
                    KeyEvent.KEYCODE_DPAD_LEFT -> {
                        if (!showControls && !showPauseAd) {
                            triggerSeekStep(-1, event.nativeKeyEvent.repeatCount)
                            showControls = true
                            true
                        } else if (event.nativeKeyEvent.repeatCount > 0 && !showQualityMenu && !showSubtitleMenu && !showSubStyleMenu && !showPauseAd) {
                            triggerSeekStep(-1, event.nativeKeyEvent.repeatCount)
                            true
                        } else {
                            false
                        }
                    }
                    KeyEvent.KEYCODE_DPAD_RIGHT -> {
                        if (!showControls && !showPauseAd) {
                            triggerSeekStep(1, event.nativeKeyEvent.repeatCount)
                            showControls = true
                            true
                        } else if (event.nativeKeyEvent.repeatCount > 0 && !showQualityMenu && !showSubtitleMenu && !showSubStyleMenu && !showPauseAd) {
                            triggerSeekStep(1, event.nativeKeyEvent.repeatCount)
                            true
                        } else {
                            false
                        }
                    }
                    else -> {
                        if (!showControls) showControls = true
                        false
                    }
                }
            },
    ) {
        AndroidView(
            factory = { ctx ->
                PlayerView(ctx).apply {
                    player = exoPlayer
                    useController = false
                    keepScreenOn = true
                    this.resizeMode = resizeMode
                }
            },
            update = { pv ->
                if (pv.resizeMode != resizeMode) {
                    pv.resizeMode = resizeMode
                    pv.findViewById<AspectRatioFrameLayout>(androidx.media3.ui.R.id.exo_content_frame)?.let { frame ->
                        frame.resizeMode = resizeMode
                        frame.requestLayout()
                    }
                    pv.requestLayout()
                }
                pv.subtitleView?.let { sv ->
                    val fg = when (subColorIndex) {
                        1 -> AndroidColor.parseColor("#FACC15")
                        2 -> AndroidColor.parseColor("#38BDF8")
                        3 -> AndroidColor.parseColor("#4ADE80")
                        else -> AndroidColor.WHITE
                    }
                    val bg = when (subBgIndex) {
                        1 -> AndroidColor.argb(145, 0, 0, 0)
                        2 -> AndroidColor.argb(235, 0, 0, 0)
                        else -> AndroidColor.TRANSPARENT
                    }
                    val sizeSp = when (subSizeIndex) {
                        0 -> 16f
                        2 -> 28f
                        else -> 22f
                    }
                    sv.setApplyEmbeddedStyles(false)
                    sv.setApplyEmbeddedFontSizes(false)
                    sv.setStyle(
                        CaptionStyleCompat(
                            fg,
                            bg,
                            AndroidColor.TRANSPARENT,
                            CaptionStyleCompat.EDGE_TYPE_OUTLINE,
                            AndroidColor.BLACK,
                            null
                        )
                    )
                    sv.setFixedTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
                }
            },
            modifier = Modifier.fillMaxSize(),
        )

        if (state.loading) {
            CinemaLoadingView("Resolving stream…")
        } else if (state.error != null) {
            CinemaErrorView(
                message = state.error ?: "Playback failed",
                onRetry = {
                    viewModel.loadStream(subjectId, title, posterUrl, type, season, episode, detailPath)
                },
            )
        } else if (isBuffering) {
            val inf = rememberInfiniteTransition(label = "yt_buf")
            val rot by inf.animateFloat(
                initialValue = 0f,
                targetValue = 360f,
                animationSpec = infiniteRepeatable(
                    animation = tween(durationMillis = 850, easing = LinearEasing),
                    repeatMode = RepeatMode.Restart,
                ),
                label = "yt_rot",
            )
            Box(
                modifier = Modifier
                    .align(Alignment.Center)
                    .size(72.dp)
                    .clip(CircleShape)
                    .background(Color(0x99000000)),
                contentAlignment = Alignment.Center,
            ) {
                Canvas(modifier = Modifier.size(44.dp)) {
                    drawArc(
                        color = Color.White.copy(alpha = 0.2f),
                        startAngle = 0f,
                        sweepAngle = 360f,
                        useCenter = false,
                        style = Stroke(width = 4.dp.toPx(), cap = StrokeCap.Round),
                    )
                    drawArc(
                        color = Color.White,
                        startAngle = rot,
                        sweepAngle = 250f,
                        useCenter = false,
                        style = Stroke(width = 4.dp.toPx(), cap = StrokeCap.Round),
                    )
                }
            }
        }

        if (showPreroll) {
            Dialog(
                onDismissRequest = { if (prerollSecondsLeft <= 0) showPreroll = false },
                properties = DialogProperties(
                    usePlatformDefaultWidth = false,
                    dismissOnBackPress = prerollSecondsLeft <= 0,
                    dismissOnClickOutside = false,
                ),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(CinemaColors.ObsidianBg.copy(alpha = 0.94f))
                        .padding(48.dp),
                ) {
                    Column(
                        modifier = Modifier.align(Alignment.Center),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        Text(
                            text = "SPONSORED",
                            style = MaterialTheme.typography.labelMedium,
                            color = CinemaColors.GoldAccent,
                        )
                        Text(
                            text = sponsorName,
                            style = MaterialTheme.typography.headlineLarge,
                            color = CinemaColors.TextPrimary,
                        )
                        Text(
                            text = "Your 1080p stream is buffering in the background…",
                            style = MaterialTheme.typography.bodyLarge,
                            color = CinemaColors.TextSecondary,
                        )
                        TvSmartlinkAdView(smartlinkUrl = prerollSmartlinkUrl)
                        Spacer(modifier = Modifier.height(8.dp))
                        Button(
                            onClick = { if (prerollSecondsLeft <= 0) showPreroll = false },
                            enabled = prerollSecondsLeft <= 0,
                            modifier = Modifier.focusRequester(skipAdFocus),
                            colors = ButtonDefaults.colors(
                                containerColor = CinemaColors.PrimeBlue,
                                contentColor = Color.White,
                                focusedContainerColor = CinemaColors.ElectricCyan,
                                focusedContentColor = CinemaColors.ObsidianBg,
                                disabledContainerColor = CinemaColors.ElevatedCard,
                                disabledContentColor = CinemaColors.TextMuted,
                            ),
                            shape = ButtonDefaults.shape(RoundedCornerShape(10.dp)),
                        ) {
                            Text(
                                if (prerollSecondsLeft > 0) "Skip Ad in ${prerollSecondsLeft}s"
                                else "Skip Ad →"
                            )
                        }
                    }
                }
            }
        }

        if (showPostroll) {
            Dialog(
                onDismissRequest = { if (postrollSecondsLeft <= 0) onBack() },
                properties = DialogProperties(
                    usePlatformDefaultWidth = false,
                    dismissOnBackPress = postrollSecondsLeft <= 0,
                    dismissOnClickOutside = false,
                ),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(CinemaColors.ObsidianBg.copy(alpha = 0.96f))
                        .padding(48.dp),
                ) {
                    Column(
                        modifier = Modifier.align(Alignment.Center),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        Text(
                            text = "SPONSORED",
                            style = MaterialTheme.typography.labelMedium,
                            color = CinemaColors.GoldAccent,
                        )
                        Text(
                            text = "Thanks for watching on MovieVerse",
                            style = MaterialTheme.typography.headlineLarge,
                            color = CinemaColors.TextPrimary,
                        )
                        Text(
                            text = sponsorName,
                            style = MaterialTheme.typography.bodyLarge,
                            color = CinemaColors.TextSecondary,
                        )
                        TvSmartlinkAdView(smartlinkUrl = postrollSmartlinkUrl)
                        Spacer(modifier = Modifier.height(8.dp))
                        Button(
                            onClick = { if (postrollSecondsLeft <= 0) onBack() },
                            enabled = postrollSecondsLeft <= 0,
                            modifier = Modifier.focusRequester(postrollContinueFocus),
                            colors = ButtonDefaults.colors(
                                containerColor = CinemaColors.PrimeBlue,
                                contentColor = Color.White,
                                focusedContainerColor = CinemaColors.TextPrimary,
                                focusedContentColor = CinemaColors.ObsidianBg,
                                disabledContainerColor = CinemaColors.ElevatedCard,
                                disabledContentColor = CinemaColors.TextMuted,
                            ),
                            shape = ButtonDefaults.shape(RoundedCornerShape(10.dp)),
                        ) {
                            Text(
                                if (postrollSecondsLeft > 0) "Continue in ${postrollSecondsLeft}s"
                                else "Continue →"
                            )
                        }
                    }
                }
            }
        }

        AnimatedVisibility(
            visible = showControls && state.error == null && !showPreroll && !showPostroll,
            enter = fadeIn(),
            exit = fadeOut(),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(
                        Brush.verticalGradient(
                            0.0f to CinemaColors.ObsidianBg.copy(alpha = 0.85f),
                            0.3f to Color.Transparent,
                            0.65f to Color.Transparent,
                            1.0f to CinemaColors.ObsidianBg.copy(alpha = 0.92f),
                        )
                    )
                    .padding(horizontal = 44.dp, vertical = 32.dp),
            ) {
                Row(
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    Row(
                        modifier = Modifier.weight(1f),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        IconButton(
                            onClick = handleExitRequest,
                            colors = IconButtonDefaults.colors(
                                containerColor = CinemaColors.GlassSurface,
                                contentColor = CinemaColors.TextPrimary,
                                focusedContainerColor = CinemaColors.PrimeBlue,
                                focusedContentColor = Color.White,
                            ),
                        ) {
                            Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Back")
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    text = state.title.ifBlank { title },
                                    style = MaterialTheme.typography.titleLarge,
                                    color = CinemaColors.TextPrimary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false),
                                )
                                if (!state.contentRating.isNullOrBlank()) {
                                    Text(
                                        text = state.contentRating!!,
                                        style = MaterialTheme.typography.labelMedium,
                                        color = Color.White,
                                        fontWeight = FontWeight.Bold,
                                        maxLines = 1,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(6.dp))
                                            .background(Color(0xFFDC2626))
                                            .padding(horizontal = 8.dp, vertical = 2.dp),
                                    )
                                }
                            }
                            if (type.equals("series", ignoreCase = true) || season > 0) {
                                Text(
                                    text = "S$season • E$episode",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = CinemaColors.ElectricCyan,
                                    maxLines = 1,
                                )
                            }
                            if (!state.resolvedLanguage.isNullOrBlank()) {
                                Text(
                                    text = "Audio: ${state.resolvedLanguage}",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = CinemaColors.GoldAccent,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }

                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        val compactPad = PaddingValues(horizontal = 12.dp, vertical = 8.dp)
                        Button(
                            onClick = {
                                resizeMode = when (resizeMode) {
                                    AspectRatioFrameLayout.RESIZE_MODE_FIT -> AspectRatioFrameLayout.RESIZE_MODE_ZOOM
                                    AspectRatioFrameLayout.RESIZE_MODE_ZOOM -> AspectRatioFrameLayout.RESIZE_MODE_FILL
                                    else -> AspectRatioFrameLayout.RESIZE_MODE_FIT
                                }
                            },
                            contentPadding = compactPad,
                            colors = ButtonDefaults.colors(
                                containerColor = CinemaColors.GlassSurface,
                                contentColor = CinemaColors.TextPrimary,
                                focusedContainerColor = CinemaColors.ElectricCyan,
                                focusedContentColor = CinemaColors.ObsidianBg,
                            ),
                            shape = ButtonDefaults.shape(RoundedCornerShape(8.dp)),
                        ) {
                            Icon(Icons.Rounded.AspectRatio, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(5.dp))
                            Text(scaleLabel, maxLines = 1, softWrap = false)
                        }

                        Button(
                            onClick = {
                                showQualityMenu = !showQualityMenu
                                showSubtitleMenu = false
                            },
                            contentPadding = compactPad,
                            colors = ButtonDefaults.colors(
                                containerColor = CinemaColors.GlassSurface,
                                contentColor = CinemaColors.TextPrimary,
                                focusedContainerColor = CinemaColors.ElectricCyan,
                                focusedContentColor = CinemaColors.ObsidianBg,
                            ),
                            shape = ButtonDefaults.shape(RoundedCornerShape(8.dp)),
                        ) {
                            Icon(Icons.Rounded.HighQuality, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(5.dp))
                            Text(activeStream?.quality ?: "Auto", maxLines = 1, softWrap = false)
                        }

                        Button(
                            onClick = {
                                showSubtitleMenu = !showSubtitleMenu
                                showQualityMenu = false
                                showSubStyleMenu = false
                            },
                            contentPadding = compactPad,
                            colors = ButtonDefaults.colors(
                                containerColor = CinemaColors.GlassSurface,
                                contentColor = CinemaColors.TextPrimary,
                                focusedContainerColor = CinemaColors.ElectricCyan,
                                focusedContentColor = CinemaColors.ObsidianBg,
                            ),
                            shape = ButtonDefaults.shape(RoundedCornerShape(8.dp)),
                        ) {
                            Icon(Icons.Rounded.ClosedCaption, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(5.dp))
                            val subShort = activeSub?.language?.substringBefore(" (")?.take(10) ?: "CC Off"
                            Text(subShort, maxLines = 1, softWrap = false)
                        }

                        Button(
                            onClick = { tvUpscaleEnhanced = !tvUpscaleEnhanced },
                            contentPadding = compactPad,
                            colors = ButtonDefaults.colors(
                                containerColor = if (tvUpscaleEnhanced) CinemaColors.PrimeBlue else CinemaColors.GlassSurface,
                                contentColor = Color.White,
                                focusedContainerColor = CinemaColors.ElectricCyan,
                                focusedContentColor = CinemaColors.ObsidianBg,
                            ),
                            shape = ButtonDefaults.shape(RoundedCornerShape(8.dp)),
                        ) {
                            Text(if (tvUpscaleEnhanced) "Upscale: On" else "Upscale: Off", maxLines = 1, softWrap = false)
                        }

                        Button(
                            onClick = {
                                if (!streamReported) {
                                    streamReported = true
                                    viewModel.reportCurrentStream(
                                        subjectId = subjectId,
                                        title = state.title.ifBlank { title },
                                        mediaType = type,
                                        season = season,
                                        episode = episode,
                                    )
                                }
                            },
                            contentPadding = compactPad,
                            colors = ButtonDefaults.colors(
                                containerColor = if (streamReported) Color(0xFF16A34A) else CinemaColors.GlassSurface,
                                contentColor = Color.White,
                                focusedContainerColor = CinemaColors.ElectricCyan,
                                focusedContentColor = CinemaColors.ObsidianBg,
                            ),
                            shape = ButtonDefaults.shape(RoundedCornerShape(8.dp)),
                        ) {
                            Text(if (streamReported) "✓ Reported" else "Report", maxLines = 1, softWrap = false)
                        }

                        Button(
                            onClick = {
                                showSubStyleMenu = !showSubStyleMenu
                                showSubtitleMenu = false
                                showQualityMenu = false
                            },
                            contentPadding = compactPad,
                            colors = ButtonDefaults.colors(
                                containerColor = CinemaColors.GlassSurface,
                                contentColor = CinemaColors.TextPrimary,
                                focusedContainerColor = CinemaColors.ElectricCyan,
                                focusedContentColor = CinemaColors.ObsidianBg,
                            ),
                            shape = ButtonDefaults.shape(RoundedCornerShape(8.dp)),
                        ) {
                            Icon(Icons.Rounded.Palette, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(5.dp))
                            Text("Sub Style", maxLines = 1, softWrap = false)
                        }
                    }
                }

                Column(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    val progressFraction = if (durationMs > 0L) {
                        (currentPositionMs.toFloat() / durationMs.toFloat()).coerceIn(0f, 1f)
                    } else 0f

                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(6.dp)
                                .clip(RoundedCornerShape(3.dp))
                                .background(CinemaColors.ElevatedCard),
                        ) {
                            Box(
                                modifier = Modifier
                                    .fillMaxHeight()
                                    .fillMaxWidth(progressFraction)
                                    .background(CinemaColors.PrimeBlue),
                            )
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text(
                                text = formatMs(currentPositionMs),
                                style = MaterialTheme.typography.labelMedium,
                                color = CinemaColors.TextPrimary,
                            )
                            Text(
                                text = formatMs(durationMs),
                                style = MaterialTheme.typography.labelMedium,
                                color = CinemaColors.TextSecondary,
                            )
                        }
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.Center,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        val prevEp = state.previousEpisode
                        if (prevEp != null) {
                            IconButton(
                                onClick = {
                                    playEpisodeWithAd(prevEp.season, prevEp.episode)
                                },
                                colors = IconButtonDefaults.colors(
                                    containerColor = CinemaColors.GlassSurface,
                                    contentColor = CinemaColors.TextPrimary,
                                    focusedContainerColor = CinemaColors.ElectricCyan,
                                    focusedContentColor = CinemaColors.ObsidianBg,
                                ),
                            ) {
                                Icon(Icons.Rounded.SkipPrevious, contentDescription = "Previous Episode")
                            }
                            Spacer(modifier = Modifier.width(16.dp))
                        }

                        IconButton(
                            onClick = {
                                triggerSeekStep(-1, 0)
                            },
                            modifier = Modifier.onFocusChanged { isRewindFocused = it.isFocused },
                            colors = IconButtonDefaults.colors(
                                containerColor = CinemaColors.GlassSurface,
                                contentColor = CinemaColors.TextPrimary,
                                focusedContainerColor = CinemaColors.ElectricCyan,
                                focusedContentColor = CinemaColors.ObsidianBg,
                            ),
                        ) {
                            Icon(Icons.Rounded.Replay10, contentDescription = "Rewind 10 seconds")
                        }

                        Spacer(modifier = Modifier.width(24.dp))

                        IconButton(
                            onClick = {
                                if (exoPlayer.isPlaying) triggerPauseWithSmartlink() else exoPlayer.play()
                            },
                            colors = IconButtonDefaults.colors(
                                containerColor = CinemaColors.PrimeBlue,
                                contentColor = Color.White,
                                focusedContainerColor = CinemaColors.TextPrimary,
                                focusedContentColor = CinemaColors.ObsidianBg,
                            ),
                            modifier = Modifier
                                .size(58.dp)
                                .focusRequester(playPauseFocus),
                        ) {
                            Icon(
                                imageVector = if (isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                                contentDescription = if (isPlaying) "Pause" else "Play",
                                modifier = Modifier.size(30.dp),
                            )
                        }

                        Spacer(modifier = Modifier.width(24.dp))

                        IconButton(
                            onClick = {
                                triggerSeekStep(1, 0)
                            },
                            modifier = Modifier.onFocusChanged { isForwardFocused = it.isFocused },
                            colors = IconButtonDefaults.colors(
                                containerColor = CinemaColors.GlassSurface,
                                contentColor = CinemaColors.TextPrimary,
                                focusedContainerColor = CinemaColors.ElectricCyan,
                                focusedContentColor = CinemaColors.ObsidianBg,
                            ),
                        ) {
                            Icon(Icons.Rounded.Forward10, contentDescription = "Forward 10 seconds")
                        }

                        val nextEpBtn = state.nextEpisode
                        if (nextEpBtn != null) {
                            Spacer(modifier = Modifier.width(16.dp))
                            IconButton(
                                onClick = {
                                    playEpisodeWithAd(nextEpBtn.season, nextEpBtn.episode)
                                },
                                colors = IconButtonDefaults.colors(
                                    containerColor = CinemaColors.GlassSurface,
                                    contentColor = CinemaColors.TextPrimary,
                                    focusedContainerColor = CinemaColors.ElectricCyan,
                                    focusedContentColor = CinemaColors.ObsidianBg,
                                ),
                            ) {
                                Icon(Icons.Rounded.SkipNext, contentDescription = "Next Episode")
                            }
                        }
                    }
                }
            }
        }

        if (seekPreviewActive) {
            val previewFraction = if (durationMs > 0L) {
                (seekPreviewTargetMs.toFloat() / durationMs.toFloat()).coerceIn(0f, 1f)
            } else {
                0f
            }
            val horizBias = (previewFraction * 2f - 1f).coerceIn(-0.82f, 0.82f)
            Column(
                modifier = Modifier
                    .align(BiasAlignment(horizBias, 1f))
                    .padding(start = 44.dp, end = 44.dp, bottom = 118.dp)
                    .width(224.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(CinemaColors.DeepSurface.copy(alpha = 0.94f))
                    .border(1.5.dp, CinemaColors.ElectricCyan.copy(alpha = 0.7f), RoundedCornerShape(12.dp))
                    .padding(8.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(106.dp)
                        .clip(RoundedCornerShape(8.dp))
                        .background(Color(0xFF0A0D14)),
                    contentAlignment = Alignment.Center,
                ) {
                    val liveBmp = seekPreviewBitmap
                    if (liveBmp != null && !liveBmp.isRecycled) {
                        Image(
                            bitmap = liveBmp.asImageBitmap(),
                            contentDescription = null,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize(),
                        )
                    } else {
                        Text(
                            text = if (seekPreviewUnavailable) formatMs(seekPreviewTargetMs) else "Loading scene…",
                            style = if (seekPreviewUnavailable) MaterialTheme.typography.titleMedium else MaterialTheme.typography.labelSmall,
                            fontWeight = if (seekPreviewUnavailable) FontWeight.Bold else FontWeight.Normal,
                            color = Color.White.copy(alpha = if (seekPreviewUnavailable) 0.9f else 0.65f),
                        )
                    }
                    Box(
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .padding(6.dp)
                            .clip(RoundedCornerShape(6.dp))
                            .background(CinemaColors.PrimeBlue)
                            .padding(horizontal = 8.dp, vertical = 3.dp),
                    ) {
                        val sign = if (seekPreviewDeltaSec >= 0) "+" else ""
                        Text(
                            text = "${sign}${seekPreviewDeltaSec}s · $seekPreviewRateLabel",
                            style = MaterialTheme.typography.labelMedium,
                            color = Color.White,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
                Text(
                    text = "${formatMs(seekPreviewTargetMs)} / ${formatMs(durationMs)}",
                    style = MaterialTheme.typography.titleSmall,
                    color = CinemaColors.TextPrimary,
                    fontWeight = FontWeight.Bold,
                )
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(4.dp)
                        .clip(RoundedCornerShape(2.dp))
                        .background(Color.White.copy(alpha = 0.2f)),
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxHeight()
                            .fillMaxWidth(previewFraction)
                            .background(CinemaColors.ElectricCyan),
                    )
                }
            }
        }

        AnimatedVisibility(
            visible = showRatingOverlay && (!state.contentRating.isNullOrBlank() || state.contentReasons.isNotEmpty()),
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = Modifier
                .align(Alignment.TopStart)
                .padding(top = 84.dp, start = 28.dp),
        ) {
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(12.dp))
                    .background(CinemaColors.DeepSurface.copy(alpha = 0.92f))
                    .border(1.5.dp, Color(0xFFDC2626).copy(alpha = 0.85f), RoundedCornerShape(12.dp))
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(
                    text = state.contentRating ?: "18+",
                    style = MaterialTheme.typography.titleMedium,
                    color = Color.White,
                    fontWeight = FontWeight.ExtraBold,
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .background(Color(0xFFDC2626))
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                )
                Column {
                    Text(
                        text = "Content Advisory",
                        style = MaterialTheme.typography.labelMedium,
                        color = CinemaColors.GoldAccent,
                        fontWeight = FontWeight.Bold,
                    )
                    if (state.contentReasons.isNotEmpty()) {
                        Text(
                            text = "Rated for: ${state.contentReasons.joinToString(" • ")}",
                            style = MaterialTheme.typography.bodyMedium,
                            color = CinemaColors.TextPrimary,
                        )
                    }
                }
            }
        }

        if (showPauseAd) {
            Dialog(
                onDismissRequest = {
                    showPauseAd = false
                    exoPlayer.play()
                },
                properties = DialogProperties(
                    usePlatformDefaultWidth = false,
                    dismissOnBackPress = true,
                    dismissOnClickOutside = false,
                ),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(CinemaColors.ObsidianBg.copy(alpha = 0.92f))
                        .padding(48.dp),
                ) {
                    Column(
                        modifier = Modifier.align(Alignment.Center),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        Text(
                            text = "PAUSED · SPONSORED",
                            style = MaterialTheme.typography.labelMedium,
                            color = CinemaColors.GoldAccent,
                        )
                        TvSmartlinkAdView(smartlinkUrl = prerollSmartlinkUrl)
                        Button(
                            onClick = {
                                showPauseAd = false
                                exoPlayer.play()
                            },
                            modifier = Modifier.focusRequester(pauseResumeFocus),
                            colors = ButtonDefaults.colors(
                                containerColor = Color.White,
                                contentColor = CinemaColors.ObsidianBg,
                                focusedContainerColor = CinemaColors.PrimeBlue,
                                focusedContentColor = Color.White,
                            ),
                            shape = ButtonDefaults.shape(RoundedCornerShape(10.dp)),
                        ) {
                            Text("▶ Resume Movie", fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }
        }

        val nextEp = state.nextEpisode
        if (showNextEpisodeOverlay && nextEp != null) {
            Dialog(
                onDismissRequest = {
                    showNextEpisodeOverlay = false
                    handleExitRequest()
                },
                properties = DialogProperties(
                    usePlatformDefaultWidth = false,
                    dismissOnBackPress = true,
                    dismissOnClickOutside = false,
                ),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(CinemaColors.ObsidianBg.copy(alpha = 0.92f))
                        .padding(48.dp),
                ) {
                    Column(
                        modifier = Modifier
                            .align(Alignment.Center)
                            .width(520.dp)
                            .clip(RoundedCornerShape(18.dp))
                            .background(CinemaColors.DeepSurface)
                            .border(1.dp, CinemaColors.GlassBorder, RoundedCornerShape(18.dp))
                            .padding(28.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        Text(
                            text = "UP NEXT • SEASON ${nextEp.season} EPISODE ${nextEp.episode}",
                            style = MaterialTheme.typography.labelMedium,
                            color = CinemaColors.ElectricCyan,
                        )
                        Text(
                            text = nextEp.title.ifBlank { "Episode ${nextEp.episode}" },
                            style = MaterialTheme.typography.headlineMedium,
                            color = CinemaColors.TextPrimary,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            Button(
                                onClick = {
                                    showNextEpisodeOverlay = false
                                    playEpisodeWithAd(nextEp.season, nextEp.episode)
                                },
                                modifier = Modifier.focusRequester(nextEpPlayFocus),
                                colors = ButtonDefaults.colors(
                                    containerColor = Color.White,
                                    contentColor = CinemaColors.ObsidianBg,
                                    focusedContainerColor = CinemaColors.PrimeBlue,
                                    focusedContentColor = Color.White,
                                ),
                                shape = ButtonDefaults.shape(RoundedCornerShape(10.dp)),
                            ) {
                                Text("▶ Play Next (${nextEpSecondsLeft}s)", fontWeight = FontWeight.Bold)
                            }
                            Button(
                                onClick = {
                                    showNextEpisodeOverlay = false
                                    exoPlayer.seekTo(0L)
                                    exoPlayer.play()
                                },
                                colors = ButtonDefaults.colors(
                                    containerColor = CinemaColors.ElevatedCard,
                                    contentColor = CinemaColors.TextPrimary,
                                    focusedContainerColor = CinemaColors.ElectricCyan,
                                    focusedContentColor = CinemaColors.ObsidianBg,
                                ),
                                shape = ButtonDefaults.shape(RoundedCornerShape(10.dp)),
                            ) {
                                Text("Replay")
                            }
                            Button(
                                onClick = {
                                    showNextEpisodeOverlay = false
                                    handleExitRequest()
                                },
                                colors = ButtonDefaults.colors(
                                    containerColor = CinemaColors.GlassSurface,
                                    contentColor = CinemaColors.TextSecondary,
                                    focusedContainerColor = CinemaColors.TextPrimary,
                                    focusedContentColor = CinemaColors.ObsidianBg,
                                ),
                                shape = ButtonDefaults.shape(RoundedCornerShape(10.dp)),
                            ) {
                                Text("Exit")
                            }
                        }
                    }
                }
            }
        }

        if (showSubStyleMenu) {
            val colorNames = listOf("White", "Yellow", "Cyan", "Green")
            val bgNames = listOf("Transparent", "Semi-Black", "Solid Black")
            val sizeNames = listOf("Small", "Medium", "Large")
            PickerOverlay(
                title = "Subtitle Style",
                items = listOf(
                    "Color: ${colorNames[subColorIndex]}" to false,
                    "Background: ${bgNames[subBgIndex]}" to false,
                    "Size: ${sizeNames[subSizeIndex]}" to false,
                ),
                onSelect = { index ->
                    when (index) {
                        0 -> subColorIndex = (subColorIndex + 1) % colorNames.size
                        1 -> subBgIndex = (subBgIndex + 1) % bgNames.size
                        2 -> subSizeIndex = (subSizeIndex + 1) % sizeNames.size
                    }
                },
                onDismiss = { showSubStyleMenu = false },
                modifier = Modifier.align(Alignment.CenterEnd),
            )
        }

        if (showQualityMenu) {
            PickerOverlay(
                title = "Video Quality",
                items = state.streams.map { it.quality to (it == activeStream) },
                onSelect = { index ->
                    viewModel.selectQuality(state.streams[index])
                    showQualityMenu = false
                },
                onDismiss = { showQualityMenu = false },
                modifier = Modifier.align(Alignment.CenterEnd),
            )
        }

        if (showSubtitleMenu) {
            val subEntries = listOf("Off" to (activeSub == null)) +
                state.subtitles.map { it.language to (it == activeSub) }
            PickerOverlay(
                title = "Subtitles (CC)",
                items = subEntries,
                onSelect = { index ->
                    if (index == 0) {
                        viewModel.selectSubtitle(null)
                    } else {
                        viewModel.selectSubtitle(state.subtitles[index - 1])
                    }
                    showSubtitleMenu = false
                },
                onDismiss = { showSubtitleMenu = false },
                modifier = Modifier.align(Alignment.CenterEnd),
            )
        }
    }
}

@Composable
private fun PickerOverlay(
    title: String,
    items: List<Pair<String, Boolean>>,
    onSelect: (Int) -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val firstItemFocus = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        delay(80L)
        runCatching { firstItemFocus.requestFocus() }
    }
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            dismissOnBackPress = true,
            dismissOnClickOutside = true,
        ),
    ) {
        Box(
            modifier = Modifier.fillMaxSize(),
            contentAlignment = Alignment.CenterEnd,
        ) {
            Column(
                modifier = modifier
                    .padding(end = 44.dp)
                    .width(260.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .background(CinemaColors.DeepSurface.copy(alpha = 0.96f))
                    .padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleMedium,
                    color = CinemaColors.TextPrimary,
                )
                items.forEachIndexed { idx, (label, selected) ->
                    Button(
                        onClick = { onSelect(idx) },
                        colors = ButtonDefaults.colors(
                            containerColor = if (selected) CinemaColors.ElectricCyan.copy(alpha = 0.22f)
                            else CinemaColors.ElevatedCard,
                            contentColor = if (selected) CinemaColors.ElectricCyan else CinemaColors.TextPrimary,
                            focusedContainerColor = CinemaColors.ElectricCyan,
                            focusedContentColor = CinemaColors.ObsidianBg,
                        ),
                        shape = ButtonDefaults.shape(RoundedCornerShape(10.dp)),
                        modifier = if (idx == 0) Modifier.fillMaxWidth().focusRequester(firstItemFocus) else Modifier.fillMaxWidth(),
                    ) {
                        Text(label)
                    }
                }
                Button(
                    onClick = onDismiss,
                    colors = ButtonDefaults.colors(
                        containerColor = CinemaColors.GlassSurface,
                        contentColor = CinemaColors.TextSecondary,
                        focusedContainerColor = CinemaColors.TextPrimary,
                        focusedContentColor = CinemaColors.ObsidianBg,
                    ),
                    shape = ButtonDefaults.shape(RoundedCornerShape(10.dp)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("Close")
                }
            }
        }
    }
}

private fun formatMs(ms: Long): String {
    val totalSeconds = (ms / 1000L).coerceAtLeast(0L)
    val hours = totalSeconds / 3600L
    val minutes = (totalSeconds % 3600L) / 60L
    val seconds = totalSeconds % 60L
    return if (hours > 0L) {
        String.format(Locale.US, "%d:%02d:%02d", hours, minutes, seconds)
    } else {
        String.format(Locale.US, "%02d:%02d", minutes, seconds)
    }
}
