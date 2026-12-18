package com.cinematv.app.data.remote

import com.cinematv.app.data.model.AdConfigDto
import com.cinematv.app.data.model.CaptionsResponseDto
import com.cinematv.app.data.model.TvVersionDto
import com.cinematv.app.data.model.DetailResponseDto
import com.cinematv.app.data.model.EpisodesResponseDto
import com.cinematv.app.data.model.FeedResponseDto
import com.cinematv.app.data.model.SearchResponseDto
import com.cinematv.app.data.model.SportChannelsResponseDto
import com.cinematv.app.data.model.SportResolveResponseDto
import com.cinematv.app.data.model.StreamResponseDto
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.POST
import retrofit2.http.Path
import retrofit2.http.Query
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

interface CinemaApiService {
    @GET("api/feed")
    suspend fun getFeed(): FeedResponseDto

    @GET("search")
    suspend fun search(@Query("q") query: String): SearchResponseDto

    @GET("detail/{subjectId}")
    suspend fun getDetail(@Path("subjectId") subjectId: String): DetailResponseDto

    @GET("episodes/{subjectId}")
    suspend fun getEpisodes(@Path("subjectId") subjectId: String): EpisodesResponseDto

    @GET("api/stream/{subjectId}")
    suspend fun getStreams(
        @Path("subjectId") subjectId: String,
        @Query("se") season: Int = 0,
        @Query("ep") episode: Int = 0,
        @Query("detail_path") detailPath: String? = null
    ): StreamResponseDto

    @GET("api/stream/{subjectId}/captions")
    suspend fun getCaptions(
        @Path("subjectId") subjectId: String,
        @Query("se") season: Int = 0,
        @Query("ep") episode: Int = 0
    ): CaptionsResponseDto

    @GET("api/ads/config")
    suspend fun getAdConfig(): AdConfigDto

    @POST("api/ads/events")
    suspend fun logAdEvent(@Body payload: Map<String, @JvmSuppressWildcards Any>): Map<String, Any>

    @GET("api/tv/version")
    suspend fun getTvVersion(): TvVersionDto

    @POST("api/requests/submit")
    suspend fun submitUserRequest(@Body payload: Map<String, Any>): Map<String, Any>

    @GET("api/sports/channels")
    suspend fun getSportsChannels(): SportChannelsResponseDto

    @GET("api/sports/resolve/{channelId}")
    suspend fun resolveSportsStreams(@Path("channelId") channelId: String): SportResolveResponseDto

    companion object {
        const val BASE_URL = "https://movieverse.click/"

        fun create(): CinemaApiService {
            val client = OkHttpClient.Builder()
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(75, TimeUnit.SECONDS)
                .writeTimeout(15, TimeUnit.SECONDS)
                .build()

            return Retrofit.Builder()
                .baseUrl(BASE_URL)
                .client(client)
                .addConverterFactory(GsonConverterFactory.create())
                .build()
                .create(CinemaApiService::class.java)
        }

        fun resolveImageUrl(raw: String?): String {
            if (raw.isNullOrBlank()) {
                return "https://images.unsplash.com/photo-1489599849927-2ee91cede3ba?w=600&q=80"
            }
            val clean = raw.trim()
            if (clean.startsWith("/")) {
                return "${BASE_URL.trimEnd('/')}$clean"
            }
            if (clean.contains("aoneroom.com")) {
                return "${BASE_URL}api/image?url=${URLEncoder.encode(clean, "UTF-8")}"
            }
            return clean
        }

        fun resolveCaptionUrl(raw: String?): String? {
            if (raw.isNullOrBlank()) return null
            val clean = raw.trim()
            return if (clean.startsWith("http://") || clean.startsWith("https://")) {
                "${BASE_URL}api/proxy/caption?url=${URLEncoder.encode(clean, "UTF-8")}"
            } else {
                "${BASE_URL.trimEnd('/')}$clean"
            }
        }

        fun buildProxyStreamUrl(streamUrl: String, referer: String = "https://movie-box.co/"): String {
            val safeRef = if (referer.contains("aoneroom.com")) "https://movie-box.co/" else referer
            return "${BASE_URL}api/proxy/stream?url=${URLEncoder.encode(streamUrl, "UTF-8")}&referer=${URLEncoder.encode(safeRef, "UTF-8")}"
        }
    }
}
