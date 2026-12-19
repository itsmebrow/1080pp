package com.cinematv.app.data.remote

import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.cinematv.app.data.model.AdConfigDto
import com.google.android.gms.ads.AdError
import com.google.android.gms.ads.AdRequest
import com.google.android.gms.ads.FullScreenContentCallback
import com.google.android.gms.ads.LoadAdError
import com.google.android.gms.ads.MobileAds
import com.google.android.gms.ads.RequestConfiguration
import com.google.android.gms.ads.interstitial.InterstitialAd
import com.google.android.gms.ads.interstitial.InterstitialAdLoadCallback
import com.google.android.ump.ConsentInformation
import com.google.android.ump.ConsentRequestParameters
import com.google.android.ump.UserMessagingPlatform
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.random.Random

/**
 * Policy-safe Android TV AdMob & Ad Manager.
 * - UMP consent gate before MobileAds.initialize()
 * - PG max ad content rating
 * - Single interstitial arbiter: live_preroll > player_exit (>=180s) > next_episode (every 2nd)
 * - Cooldown stamped ON SHOW; cold-start session cap 10; 400ms debounce
 * - Telemetry sent to /api/ads/events
 */
object TvAdManager {
    private const val TAG = "TvAdManager"
    private const val TEST_INTERSTITIAL_ID = "ca-app-pub-3940256099942544/1033173712"

    private val api by lazy { CinemaApiService.create() }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private var cachedConfig: AdConfigDto? = null
    private var lastFetchAtMs: Long = 0L
    private val appStartMs: Long = System.currentTimeMillis()
    private val mainHandler = Handler(Looper.getMainLooper())

    private var lastInterstitialShownAtMs: Long = 0L
    private var sessionInterstitialCount: Int = 0
    private var exitEligibleForViewing: Boolean = true

    private var lastPrerollAtMs: Long = 0L
    private var lastPostrollAtMs: Long = 0L
    private var lastPauseAdAtMs: Long = 0L

    private var consentGranted: Boolean = false
    private val adsInitialized = AtomicBoolean(false)
    private var preloadedInterstitial: InterstitialAd? = null
    private var isPreloadingInterstitial: Boolean = false
    private var isPresentingInterstitial: Boolean = false

    fun canRequestAdsNow(): Boolean = consentGranted && adsInitialized.get()

    fun resetViewingSessionAdState() {
        exitEligibleForViewing = true
    }

    suspend fun getConfig(): AdConfigDto {
        val now = System.currentTimeMillis()
        val cached = cachedConfig
        if (cached != null && now - lastFetchAtMs < 60_000L) {
            return cached
        }
        return withContext(Dispatchers.IO) {
            runCatching { api.getAdConfig() }.getOrElse {
                cached ?: AdConfigDto()
            }.also {
                cachedConfig = it
                lastFetchAtMs = System.currentTimeMillis()
            }
        }
    }

    fun getCachedOrDefault(): AdConfigDto = cachedConfig ?: AdConfigDto()

    private fun logAdEvent(
        event: String,
        placement: String,
        unitId: String = "",
        dismissAfterMs: Long? = null,
        watchedBeforeExitMs: Long? = null,
    ) {
        if (event == "ad_request" && Random.nextInt(10) != 0) return
        scope.launch {
            runCatching {
                val payload = mutableMapOf<String, Any>(
                    "platform" to "tv",
                    "event" to event,
                    "placement" to placement,
                    "unit_id" to unitId,
                )
                dismissAfterMs?.let { payload["dismiss_after_ms"] = it }
                watchedBeforeExitMs?.let { payload["watched_before_exit_ms"] = it }
                api.logAdEvent(payload)
            }
        }
    }

    fun initWithConsent(activity: Activity) {
        scope.launch {
            val cfg = getConfig()
            withContext(Dispatchers.Main) {
                val params = ConsentRequestParameters.Builder()
                    .setTagForUnderAgeOfConsent(false)
                    .build()
                val consentInfo = UserMessagingPlatform.getConsentInformation(activity)
                consentInfo.requestConsentInfoUpdate(
                    activity,
                    params,
                    {
                        UserMessagingPlatform.loadAndShowConsentFormIfRequired(activity) {
                            consentGranted = consentInfo.canRequestAds()
                            if (consentGranted) {
                                initializeMobileAds(activity, cfg)
                            }
                        }
                    },
                    {
                        consentGranted = consentInfo.canRequestAds()
                        if (consentGranted) {
                            initializeMobileAds(activity, cfg)
                        }
                    }
                )
            }
        }
    }

    fun showPrivacyOptionsForm(activity: Activity, onDismissed: () -> Unit = {}) {
        mainHandler.post {
            val consentInfo = UserMessagingPlatform.getConsentInformation(activity)
            if (consentInfo.privacyOptionsRequirementStatus ==
                ConsentInformation.PrivacyOptionsRequirementStatus.REQUIRED
            ) {
                UserMessagingPlatform.showPrivacyOptionsForm(activity) {
                    consentGranted = consentInfo.canRequestAds()
                    onDismissed()
                }
            } else {
                onDismissed()
            }
        }
    }

    private fun initializeMobileAds(activity: Activity, cfg: AdConfigDto) {
        if (!cfg.admob.adsEnabled || !cfg.admob.enabled) return
        if (!adsInitialized.compareAndSet(false, true)) return

        val reqConfig = RequestConfiguration.Builder()
            .setMaxAdContentRating(RequestConfiguration.MAX_AD_CONTENT_RATING_PG)
            .apply {
                if (cfg.admob.testDeviceIds.isNotEmpty()) {
                    setTestDeviceIds(cfg.admob.testDeviceIds)
                }
            }
            .build()
        MobileAds.setRequestConfiguration(reqConfig)
        MobileAds.initialize(activity.applicationContext) {
            preloadInterstitial(activity, cfg)
        }
    }

    private fun resolveTvInterstitialUnitId(cfg: AdConfigDto): String {
        if (cfg.admob.testMode) return TEST_INTERSTITIAL_ID
        return cfg.admob.tvInterstitialUnitId
            .ifBlank { cfg.admob.interstitialTransitionUnitId }
            .ifBlank { TEST_INTERSTITIAL_ID }
    }

    fun preloadInterstitial(activity: Activity, cfg: AdConfigDto = getCachedOrDefault()) {
        if (!canRequestAdsNow() || !cfg.admob.adsEnabled || !cfg.admob.interstitialsEnabled) return
        if (preloadedInterstitial != null || isPreloadingInterstitial) return

        val unitId = resolveTvInterstitialUnitId(cfg)
        isPreloadingInterstitial = true
        logAdEvent("ad_request", "tv_interstitial", unitId)
        InterstitialAd.load(
            activity.applicationContext,
            unitId,
            AdRequest.Builder().build(),
            object : InterstitialAdLoadCallback() {
                override fun onAdLoaded(ad: InterstitialAd) {
                    preloadedInterstitial = ad
                    isPreloadingInterstitial = false
                }

                override fun onAdFailedToLoad(err: LoadAdError) {
                    Log.w(TAG, "TV interstitial failed to load: ${err.message}")
                    preloadedInterstitial = null
                    isPreloadingInterstitial = false
                    logAdEvent("ad_no_fill", "tv_interstitial", unitId)
                }
            }
        )
    }

    /**
     * Single interstitial arbiter for TV:
     * Priority: live_preroll > player_exit (>=180s) > next_episode (every 2nd)
     */
    fun requestInterstitial(
        activity: Activity,
        placement: String,
        watchedSeconds: Int = 0,
        episodeIndex: Int = 0,
        isLoadingSpinnerVisible: Boolean = false,
        isKidsMode: Boolean = false,
        onComplete: (Boolean) -> Unit,
    ) {
        val cfg = getCachedOrDefault()
        val policy = cfg.admob.policy

        if (!canRequestAdsNow() || !cfg.admob.adsEnabled || !cfg.admob.enabled || !cfg.admob.interstitialsEnabled) {
            onComplete(false)
            return
        }
        if (isLoadingSpinnerVisible || isPresentingInterstitial) {
            onComplete(false)
            return
        }
        val graceMs = policy.coldStartGraceSeconds.coerceAtLeast(5) * 1000L
        if (System.currentTimeMillis() - appStartMs < graceMs) {
            onComplete(false)
            return
        }

        when (placement) {
            "live_preroll" -> Unit
            "player_exit" -> {
                val minWatched = policy.playerExitMinWatchedSeconds.coerceAtLeast(180)
                if (!policy.playerExitEnabled || !exitEligibleForViewing || watchedSeconds < minWatched) {
                    onComplete(false)
                    return
                }
            }
            "next_episode" -> {
                if (isKidsMode && watchedSeconds > 0 && watchedSeconds < policy.kidsModeNoMidrollUnderSeconds) {
                    onComplete(false)
                    return
                }
                if (episodeIndex <= 0 || episodeIndex % 2 != 0) {
                    onComplete(false)
                    return
                }
            }
            else -> {
                onComplete(false)
                return
            }
        }

        val maxSession = policy.interstitialMaxPerSession.coerceAtLeast(1)
        if (sessionInterstitialCount >= maxSession) {
            onComplete(false)
            return
        }
        val minGapMs = policy.interstitialMinGapSeconds.coerceAtLeast(60) * 1000L
        if (System.currentTimeMillis() - lastInterstitialShownAtMs < minGapMs) {
            onComplete(false)
            return
        }

        val ad = preloadedInterstitial
        if (ad == null) {
            preloadInterstitial(activity, cfg)
            onComplete(false)
            return
        }

        val unitId = resolveTvInterstitialUnitId(cfg)
        val debounceMs = policy.interstitialDebounceMs.coerceIn(300L, 500L)
        mainHandler.postDelayed({
            if (activity.isFinishing || activity.isDestroyed || isPresentingInterstitial) {
                onComplete(false)
                return@postDelayed
            }
            val liveAd = preloadedInterstitial
            if (liveAd == null) {
                onComplete(false)
                return@postDelayed
            }
            preloadedInterstitial = null
            isPresentingInterstitial = true
            val shownAt = System.currentTimeMillis()

            // Stamp cooldown & session counter ON SHOW
            lastInterstitialShownAtMs = shownAt
            sessionInterstitialCount += 1
            if (placement == "next_episode") {
                exitEligibleForViewing = false
            }

            liveAd.fullScreenContentCallback = object : FullScreenContentCallback() {
                override fun onAdShowedFullScreenContent() {
                    logAdEvent(
                        event = "ad_show",
                        placement = placement,
                        unitId = unitId,
                        watchedBeforeExitMs = watchedSeconds * 1000L,
                    )
                    logAdEvent("ad_impression", placement, unitId)
                }

                override fun onAdDismissedFullScreenContent() {
                    isPresentingInterstitial = false
                    logAdEvent(
                        event = "ad_dismiss",
                        placement = placement,
                        unitId = unitId,
                        dismissAfterMs = System.currentTimeMillis() - shownAt,
                        watchedBeforeExitMs = watchedSeconds * 1000L,
                    )
                    preloadInterstitial(activity, cfg)
                    onComplete(true)
                }

                override fun onAdFailedToShowFullScreenContent(err: AdError) {
                    isPresentingInterstitial = false
                    preloadInterstitial(activity, cfg)
                    onComplete(false)
                }
            }
            liveAd.show(activity)
        }, debounceMs)
    }

    fun showTransitionInterstitialDebounced(
        activity: Activity,
        isLoadingSpinnerVisible: Boolean,
        onComplete: () -> Unit,
    ) {
        requestInterstitial(
            activity = activity,
            placement = "live_preroll",
            isLoadingSpinnerVisible = isLoadingSpinnerVisible,
            onComplete = { onComplete() },
        )
    }

    fun shouldShowPreroll(config: AdConfigDto): Boolean {
        if (!config.enabled || !config.videoPreroll.enabled) return false
        val now = System.currentTimeMillis()
        val cooldownMs = config.monetag.prerollCooldownSeconds.coerceAtLeast(30) * 1000L
        return now - lastPrerollAtMs >= cooldownMs
    }

    fun markPrerollShown() {
        lastPrerollAtMs = System.currentTimeMillis()
    }

    fun shouldShowPostroll(config: AdConfigDto): Boolean {
        if (!config.enabled) return false
        val now = System.currentTimeMillis()
        return now - lastPostrollAtMs >= 240_000L
    }

    fun markPostrollShown() {
        lastPostrollAtMs = System.currentTimeMillis()
    }

    fun shouldShowPauseAd(config: AdConfigDto): Boolean {
        if (!config.enabled) return false
        val now = System.currentTimeMillis()
        return now - lastPauseAdAtMs >= 180_000L
    }

    fun markPauseAdShown() {
        lastPauseAdAtMs = System.currentTimeMillis()
    }
}
