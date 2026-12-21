package com.cinematv.app.ui.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.cinematv.app.data.model.CinemaDetail
import com.cinematv.app.data.model.CinemaItem
import com.cinematv.app.data.model.CinemaShelf
import com.cinematv.app.data.model.EpisodeInfo
import com.cinematv.app.data.model.PlaybackBundle
import com.cinematv.app.data.model.StreamOption
import com.cinematv.app.data.model.SubtitleOption
import com.cinematv.app.data.repository.CinemaRepository
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

class CinemaViewModelFactory(private val repository: CinemaRepository) : ViewModelProvider.Factory {
    @Suppress("UNCHECKED_CAST")
    override fun <T : ViewModel> create(modelClass: Class<T>): T {
        return when {
            modelClass.isAssignableFrom(HomeViewModel::class.java) -> HomeViewModel(repository) as T
            modelClass.isAssignableFrom(CatalogViewModel::class.java) -> CatalogViewModel(repository) as T
            modelClass.isAssignableFrom(SearchViewModel::class.java) -> SearchViewModel(repository) as T
            modelClass.isAssignableFrom(WatchlistViewModel::class.java) -> WatchlistViewModel(repository) as T
            modelClass.isAssignableFrom(DetailViewModel::class.java) -> DetailViewModel(repository) as T
            modelClass.isAssignableFrom(PlayerViewModel::class.java) -> PlayerViewModel(repository) as T
            else -> throw IllegalArgumentException("Unknown ViewModel: ${modelClass.name}")
        }
    }
}

data class HomeUiState(
    val loading: Boolean = true,
    val error: String? = null,
    val heroItems: List<CinemaItem> = emptyList(),
    val shelves: List<CinemaShelf> = emptyList(),
    val watchlistIds: Set<String> = emptySet(),
)

class HomeViewModel(private val repository: CinemaRepository) : ViewModel() {
    private val _baseState = MutableStateFlow(HomeUiState())

    val uiState: StateFlow<HomeUiState> = combine(
        _baseState,
        repository.continueWatchingFlow,
        repository.watchlistFlow
    ) { base, history, watchlist ->
        val wlIds = watchlist.map { it.id }.toSet()
        val historyById = history.associateBy { it.id }
        val mergeProgress: (CinemaItem) -> CinemaItem = { item ->
            val saved = historyById[item.id]
            if (saved != null) {
                item.copy(
                    progressRatio = saved.progressRatio,
                    resumePositionMs = saved.resumePositionMs,
                    resumeSeason = saved.resumeSeason,
                    resumeEpisode = saved.resumeEpisode,
                )
            } else {
                item
            }
        }
        val mergedHero = base.heroItems.map(mergeProgress)
        val mergedBaseShelves = base.shelves.map { shelf ->
            shelf.copy(items = shelf.items.map(mergeProgress))
        }
        val updatedShelves = if (history.isEmpty()) {
            mergedBaseShelves
        } else {
            val cwShelf = CinemaShelf(
                id = "continue_watching",
                title = "Continue Watching",
                items = history
            )
            listOf(cwShelf) + mergedBaseShelves
        }
        base.copy(heroItems = mergedHero, shelves = updatedShelves, watchlistIds = wlIds)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), HomeUiState())

    fun toggleWatchlist(item: CinemaItem) {
        viewModelScope.launch {
            repository.toggleWatchlist(item)
        }
    }

    init {
        load()
    }

    fun load(forceRefresh: Boolean = false) {
        viewModelScope.launch {
            _baseState.value = _baseState.value.copy(loading = true, error = null)
            try {
                val (hero, shelves) = repository.getHomeShelves(forceRefresh)
                _baseState.value = HomeUiState(loading = false, heroItems = hero, shelves = shelves)
            } catch (e: Exception) {
                _baseState.value = HomeUiState(
                    loading = false,
                    error = e.message ?: "Unable to connect to CinemaTV server."
                )
            }
        }
    }
}

data class CatalogUiState(
    val loading: Boolean = true,
    val error: String? = null,
    val shelves: List<CinemaShelf> = emptyList()
)

class CatalogViewModel(private val repository: CinemaRepository) : ViewModel() {
    private val _uiState = MutableStateFlow(CatalogUiState())
    val uiState: StateFlow<CatalogUiState> = _uiState.asStateFlow()

    fun load(isSeries: Boolean) {
        viewModelScope.launch {
            _uiState.value = CatalogUiState(loading = true)
            try {
                val shelves = if (isSeries) repository.getSeriesShelves() else repository.getMoviesShelves()
                _uiState.value = CatalogUiState(loading = false, shelves = shelves)
            } catch (e: Exception) {
                _uiState.value = CatalogUiState(loading = false, error = e.message ?: "Failed to load catalog")
            }
        }
    }
}

data class SearchUiState(
    val query: String = "",
    val loading: Boolean = false,
    val results: List<CinemaItem> = emptyList(),
    val searched: Boolean = false
)

class SearchViewModel(private val repository: CinemaRepository) : ViewModel() {
    private val _uiState = MutableStateFlow(SearchUiState())
    val uiState: StateFlow<SearchUiState> = _uiState.asStateFlow()
    private var searchJob: Job? = null

    fun onQueryChange(newQuery: String) {
        _uiState.value = _uiState.value.copy(query = newQuery)
        searchJob?.cancel()
        if (newQuery.isBlank()) {
            _uiState.value = _uiState.value.copy(loading = false, results = emptyList(), searched = false)
            return
        }
        searchJob = viewModelScope.launch {
            delay(400)
            executeSearch(newQuery)
        }
    }

    fun executeSearch(q: String = _uiState.value.query) {
        val clean = q.trim()
        if (clean.isEmpty()) return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(loading = true, searched = true)
            val res = runCatching { repository.search(clean) }.getOrDefault(emptyList())
            _uiState.value = _uiState.value.copy(loading = false, results = res)
        }
    }
}

class WatchlistViewModel(private val repository: CinemaRepository) : ViewModel() {
    val items: StateFlow<List<CinemaItem>> = repository.watchlistFlow
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptyList())
}

data class DetailUiState(
    val loading: Boolean = true,
    val error: String? = null,
    val detail: CinemaDetail? = null,
    val similar: List<CinemaItem> = emptyList(),
    val inWatchlist: Boolean = false,
    val resumeItem: CinemaItem? = null
)

class DetailViewModel(private val repository: CinemaRepository) : ViewModel() {
    private val _base = MutableStateFlow(DetailUiState())
    private val _subjectId = MutableStateFlow("")

    val uiState: StateFlow<DetailUiState> = combine(
        _base,
        repository.watchlistFlow,
        repository.continueWatchingFlow,
        _subjectId
    ) { base, wl, history, sid ->
        base.copy(
            inWatchlist = wl.any { it.id == sid },
            resumeItem = history.firstOrNull { it.id == sid }
        )
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), DetailUiState())

    fun load(subjectId: String) {
        _subjectId.value = subjectId
        viewModelScope.launch {
            _base.value = DetailUiState(loading = true)
            try {
                val (det, sim) = repository.getDetail(subjectId)
                _base.value = DetailUiState(loading = false, detail = det, similar = sim)
            } catch (e: Exception) {
                _base.value = DetailUiState(loading = false, error = e.message ?: "Failed to load details")
            }
        }
    }

    fun toggleWatchlist() {
        val d = _base.value.detail ?: return
        viewModelScope.launch {
            repository.toggleWatchlist(
                CinemaItem(
                    id = d.id,
                    title = d.title,
                    posterUrl = d.posterUrl,
                    backdropUrl = d.backdropUrl,
                    year = d.year,
                    rating = d.rating,
                    genre = d.genre,
                    type = d.type,
                    detailPath = d.detailPath
                )
            )
        }
    }
}

data class PlayerUiState(
    val loading: Boolean = true,
    val error: String? = null,
    val title: String = "",
    val posterUrl: String = "",
    val type: String = "Movie",
    val season: Int = 0,
    val episode: Int = 0,
    val streams: List<StreamOption> = emptyList(),
    val activeStream: StreamOption? = null,
    val subtitles: List<SubtitleOption> = emptyList(),
    val activeSubtitle: SubtitleOption? = null,
    val useProxy: Boolean = false,
    val resolvedLanguage: String? = null,
    val nextEpisode: EpisodeInfo? = null,
    val previousEpisode: EpisodeInfo? = null,
    val contentRating: String? = null,
    val contentReasons: List<String> = emptyList(),
    val detailPath: String? = null
)

class PlayerViewModel(private val repository: CinemaRepository) : ViewModel() {
    private val _uiState = MutableStateFlow(PlayerUiState())
    val uiState: StateFlow<PlayerUiState> = _uiState.asStateFlow()

    fun loadStream(
        subjectId: String,
        title: String,
        posterUrl: String,
        type: String,
        season: Int,
        episode: Int,
        detailPath: String?
    ) {
        viewModelScope.launch {
            _uiState.value = PlayerUiState(
                loading = true,
                title = title,
                posterUrl = posterUrl,
                type = type,
                season = season,
                episode = episode,
                detailPath = detailPath
            )
            try {
                var bundle: PlaybackBundle = repository.getPlayback(subjectId, season, episode, detailPath)
                if (bundle.streams.isEmpty()) {
                    kotlinx.coroutines.delay(600L)
                    bundle = repository.getPlayback(subjectId, season, episode, detailPath)
                }
                val best = pickBestStream(bundle.streams)
                if (best == null) {
                    _uiState.value = _uiState.value.copy(
                        loading = false,
                        error = "No direct stream available for this title."
                    )
                    return@launch
                }
                val defaultSub = bundle.subtitles.firstOrNull {
                    it.language.contains("eng", ignoreCase = true)
                }
                _uiState.value = _uiState.value.copy(
                    loading = false,
                    title = title.ifBlank { bundle.title },
                    streams = bundle.streams,
                    activeStream = best,
                    subtitles = bundle.subtitles,
                    activeSubtitle = defaultSub,
                    useProxy = !best.url.contains("/api/torrent/stream/") && !best.url.contains("/api/sports/"),
                    resolvedLanguage = bundle.resolvedLanguage
                )
                viewModelScope.launch {
                    val isSeries = type.equals("series", ignoreCase = true) || type.equals("tv series", ignoreCase = true) || season > 0
                    val meta = repository.getPlayerMetadata(
                        subjectId,
                        if (isSeries) season.coerceAtLeast(1) else 0,
                        if (isSeries) episode.coerceAtLeast(1) else 0,
                    )
                    _uiState.value = _uiState.value.copy(
                        nextEpisode = meta.nextEpisode,
                        previousEpisode = meta.previousEpisode,
                        contentRating = meta.contentRating,
                        contentReasons = meta.contentReasons,
                    )
                }
            } catch (e: Exception) {
                _uiState.value = _uiState.value.copy(
                    loading = false,
                    error = e.message ?: "Failed to load stream."
                )
            }
        }
    }

    fun selectQuality(option: StreamOption) {
        _uiState.value = _uiState.value.copy(activeStream = option, useProxy = false)
    }

    fun selectSubtitle(sub: SubtitleOption?) {
        _uiState.value = _uiState.value.copy(activeSubtitle = sub)
    }

    fun reportCurrentStream(subjectId: String, title: String, mediaType: String, season: Int, episode: Int) {
        viewModelScope.launch {
            val srv = if (_uiState.value.useProxy) "Proxy" else (_uiState.value.activeStream?.quality ?: "S1 Direct")
            repository.submitBrokenStreamReport(
                subjectId = subjectId,
                title = title,
                mediaType = mediaType,
                season = season,
                episode = episode,
                server = srv,
            )
        }
    }

    fun switchToProxyFallback(): Boolean {
        val cur = _uiState.value
        val active = cur.activeStream ?: return false
        if (!cur.useProxy && !active.url.contains("/api/torrent/stream/") && !active.url.contains("/api/sports/")) {
            _uiState.value = cur.copy(useProxy = true)
            return true
        }
        val idx = cur.streams.indexOfFirst { it.url == active.url }
        val next = if (idx >= 0 && idx + 1 < cur.streams.size) cur.streams[idx + 1] else null
        if (next != null) {
            _uiState.value = cur.copy(
                activeStream = next,
                useProxy = !next.url.contains("/api/torrent/stream/") && !next.url.contains("/api/sports/")
            )
            return true
        }
        return false
    }

    fun saveProgress(
        subjectId: String,
        positionMs: Long,
        durationMs: Long,
        overrideSeason: Int? = null,
        overrideEpisode: Int? = null,
        overrideRatio: Float? = null
    ) {
        if (subjectId.startsWith("sport_")) return
        if (overrideSeason == null && positionMs < 1_000L) return
        val cur = _uiState.value
        val effSe = overrideSeason ?: cur.season
        val effEp = overrideEpisode ?: cur.episode
        val effType = if (effSe > 0 || effEp > 0) "TV Series" else cur.type.ifBlank { "Movie" }
        val ratio = overrideRatio ?: if (durationMs > 0L) {
            (positionMs.toFloat() / durationMs.toFloat()).coerceIn(0.05f, 1f)
        } else {
            0.05f
        }
        repository.saveProgressBackground(
            CinemaItem(
                id = subjectId,
                title = cur.title,
                posterUrl = cur.posterUrl,
                backdropUrl = cur.posterUrl,
                year = "",
                rating = "",
                genre = "",
                type = effType,
                detailPath = cur.detailPath,
                progressRatio = ratio,
                resumePositionMs = positionMs.coerceAtLeast(0L),
                resumeSeason = effSe,
                resumeEpisode = effEp
            )
        )
    }

    private fun pickBestStream(streams: List<StreamOption>): StreamOption? {
        if (streams.isEmpty()) return null
        val isH264 = { s: StreamOption ->
            s.codec.contains("h264", ignoreCase = true) || s.codec.contains("avc", ignoreCase = true)
        }
        return streams.firstOrNull { it.quality == "1080p" && isH264(it) && (it.sizeMb <= 0.0 || it.sizeMb <= 1600.0) }
            ?: streams.firstOrNull { it.quality == "1080p" }
            ?: streams.firstOrNull { it.quality == "720p" && isH264(it) }
            ?: streams.firstOrNull { it.quality == "720p" }
            ?: streams.firstOrNull()
    }
}
