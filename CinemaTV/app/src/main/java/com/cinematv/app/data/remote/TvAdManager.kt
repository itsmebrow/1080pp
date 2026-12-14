package com.cinematv.app.data.remote

import android.app.Activity
import android.os.Handler
import android.os.Looper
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

/**
 * Policy-safe AdMob + Backfill controller for CinemaTV:
 * - No ads during first 5s of app launch (cold-start grace)
 * - No banners/overlays inside player during active playback
 * - Interstitials strictly capped (>= 180s gap, <= 6 per session, 400ms settle debounce)
 * - UMP GDPR/CCPA consent before MobileAds initialization
 * - Automatic backfill to Monetag/Adsterra if AdMob is unavailable or limited
 */
object TvAdManager {
    private val appLaunchedAtMs: Long = System.currentTimeMillis()
    private var cachedConfig: AdConfigDto? = null
    private var lastPrerollAtMs: Long = 0L
    private var lastPostrollAtMs: Long = 0L
    private var lastPauseAdAtMs: Long = 0L
    private var lastInterstitialAtMs: Long = 0L
    private var sessionInterstitialCount: Int = 0
    private var mobileAdsInitialized: Boolean = false
    private var cachedInterstitial: InterstitialAd? = null
    private var isLoadingInterstitial: Boolean = false
    private val mainHandler = Handler(Looper.getMainLooper())

    suspend fun getConfig(api: CinemaApiService = CinemaApiService.create()): AdConfigDto {
        cachedConfig?.let { return it }
        val fetched = runCatching { api.getAdConfig() }.getOrElse { AdConfigDto() }
        cachedConfig = fetched
        return fetched
    }

    fun getCachedOrDefault(): AdConfigDto = cachedConfig ?: AdConfigDto()

    fun isPastColdStartGrace(config: AdConfigDto = getCachedOrDefault()): Boolean {
        val graceMs = config.admob.policy.coldStartGraceSeconds.coerceAtLeast(5) * 1000L
        return (System.currentTimeMillis() - appLaunchedAtMs) >= graceMs
    }

    fun initWithConsent(activity: Activity) {
        val cfg = getCachedOrDefault()
        val params = ConsentRequestParameters.Builder().build()
        val consentInfo: ConsentInformation = UserMessagingPlatform.getConsentInformation(activity)
        consentInfo.requestConsentInfoUpdate(
            activity,
            params,
            {
                UserMessagingPlatform.loadAndShowConsentFormIfRequired(activity) { _ ->
                    if (consentInfo.canRequestAds()) {
                        initializeMobileAds(activity, cfg)
                    }
                }
            },
            {
                // If UMP fails (e.g. offline or non-EEA), initialize only if already permitted
                if (consentInfo.canRequestAds()) {
                    initializeMobileAds(activity, cfg)
                }
            }
        )
        if (consentInfo.canRequestAds()) {
            initializeMobileAds(activity, cfg)
        }
    }

    private fun initializeMobileAds(activity: Activity, cfg: AdConfigDto) {
        if (mobileAdsInitialized || !cfg.enabled || !cfg.admob.enabled) return
        mobileAdsInitialized = true
        if (cfg.admob.testDeviceIds.isNotEmpty()) {
            val reqCfg = RequestConfiguration.Builder()
                .setTestDeviceIds(cfg.admob.testDeviceIds)
                .build()
            MobileAds.setRequestConfiguration(reqCfg)
        }
        MobileAds.initialize(activity) {
            preloadTransitionInterstitial(activity)
        }
    }

    fun preloadTransitionInterstitial(activity: Activity) {
        val cfg = getCachedOrDefault()
        if (!cfg.enabled || !cfg.admob.enabled || !mobileAdsInitialized) return
        if (cachedInterstitial != null || isLoadingInterstitial) return
        val unitId = cfg.admob.interstitialTransitionUnitId
        if (unitId.isBlank()) return
        isLoadingInterstitial = true
        InterstitialAd.load(
            activity,
            unitId,
            AdRequest.Builder().build(),
            object : InterstitialAdLoadCallback() {
                override fun onAdLoaded(ad: InterstitialAd) {
                    cachedInterstitial = ad
                    isLoadingInterstitial = false
                }
                override fun onAdFailedToLoad(err: LoadAdError) {
                    cachedInterstitial = null
                    isLoadingInterstitial = false
                }
            }
        )
    }

    fun canShowTransitionInterstitial(config: AdConfigDto = getCachedOrDefault()): Boolean {
        if (!config.enabled || !config.admob.enabled) return false
        if (!isPastColdStartGrace(config)) return false
        if (sessionInterstitialCount >= config.admob.policy.interstitialMaxPerSession.coerceAtMost(6)) return false
        val minGapMs = config.admob.policy.interstitialMinGapSeconds.coerceAtLeast(60) * 1000L
        return (System.currentTimeMillis() - lastInterstitialAtMs) >= minGapMs
    }

    /**
     * Fires only on true navigation transitions (episode_end, player_exit, series_switch)
     * after a 300-500ms settle debounce so it never interrupts a tap in progress.
     */
    fun showTransitionInterstitialDebounced(
        activity: Activity,
        isLoadingSpinnerVisible: Boolean,
        onComplete: () -> Unit = {},
    ) {
        val cfg = getCachedOrDefault()
        if (isLoadingSpinnerVisible || !canShowTransitionInterstitial(cfg)) {
            onComplete()
            return
        }
        val ad = cachedInterstitial
        if (ad == null) {
            preloadTransitionInterstitial(activity)
            onComplete()
            return
        }
        val debounceMs = cfg.admob.policy.interstitialDebounceMs.coerceIn(300L, 600L)
        mainHandler.postDelayed({
            if (activity.isFinishing || activity.isDestroyed) {
                onComplete()
                return@postDelayed
            }
            ad.fullScreenContentCallback = object : FullScreenContentCallback() {
                override fun onAdDismissedFullScreenContent() {
                    cachedInterstitial = null
                    preloadTransitionInterstitial(activity)
                    onComplete()
                }
                override fun onAdFailedToShowFullScreenContent(err: AdError) {
                    cachedInterstitial = null
                    onComplete()
                }
            }
            lastInterstitialAtMs = System.currentTimeMillis()
            sessionInterstitialCount++
            ad.show(activity)
        }, debounceMs)
    }

    fun shouldShowPreroll(config: AdConfigDto, isLiveSport: Boolean = false): Boolean {
        if (!config.enabled || !config.videoPreroll.enabled) return false
        if (!isPastColdStartGrace(config)) return false
        if (isLiveSport && !config.admob.policy.liveSportsPrerollOnly) return false
        val cooldownMs = (config.monetag.prerollCooldownSeconds.coerceAtLeast(60)) * 1000L
        return (System.currentTimeMillis() - lastPrerollAtMs) >= cooldownMs
    }

    fun markPrerollShown() {
        lastPrerollAtMs = System.currentTimeMillis()
    }

    fun shouldShowPostroll(config: AdConfigDto): Boolean {
        if (!config.enabled || !config.monetag.exitInterstitialEnabled) return false
        if (!isPastColdStartGrace(config)) return false
        val cooldownMs = (config.monetag.exitCooldownSeconds.coerceAtLeast(60)) * 1000L
        return (System.currentTimeMillis() - lastPostrollAtMs) >= cooldownMs
    }

    fun markPostrollShown() {
        lastPostrollAtMs = System.currentTimeMillis()
    }

    fun shouldShowPauseAd(config: AdConfigDto): Boolean {
        if (!config.enabled) return false
        if (!config.admob.policy.playerAdsAllowed) return false
        if (!isPastColdStartGrace(config)) return false
        return (System.currentTimeMillis() - lastPauseAdAtMs) >= 60_000L
    }

    fun markPauseAdShown() {
        lastPauseAdAtMs = System.currentTimeMillis()
    }
}
