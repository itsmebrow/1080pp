package com.cinematv.app

import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.tv.material3.Button
import androidx.tv.material3.ButtonDefaults
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Text
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.cinematv.app.data.model.CinemaDetail
import com.cinematv.app.data.model.CinemaItem
import com.cinematv.app.data.model.TvVersionDto
import com.cinematv.app.data.remote.TvAdManager
import com.cinematv.app.data.remote.TvUpdateManager
import com.cinematv.app.ui.components.CinemaTopBar
import com.cinematv.app.ui.components.TopDestination
import com.cinematv.app.ui.screens.CatalogScreen
import com.cinematv.app.ui.screens.DetailScreen
import com.cinematv.app.ui.screens.HomeScreen
import com.cinematv.app.ui.screens.PlayerScreen
import com.cinematv.app.ui.screens.SearchScreen
import com.cinematv.app.ui.screens.SportsScreen
import com.cinematv.app.ui.screens.WatchlistScreen
import com.cinematv.app.ui.theme.CinemaColors
import com.cinematv.app.ui.theme.CinemaTVTheme
import com.cinematv.app.ui.viewmodel.CatalogViewModel
import com.cinematv.app.ui.viewmodel.CinemaViewModelFactory
import com.cinematv.app.ui.viewmodel.DetailViewModel
import com.cinematv.app.ui.viewmodel.HomeViewModel
import com.cinematv.app.ui.viewmodel.PlayerViewModel
import com.cinematv.app.ui.viewmodel.SearchViewModel
import com.cinematv.app.ui.viewmodel.WatchlistViewModel
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        TvAdManager.initWithConsent(this)
        val repository = (applicationContext as CinemaTvApplication).repository
        val factory = CinemaViewModelFactory(repository)

        setContent {
            CinemaTVTheme {
                CinemaTvAppRoot(factory = factory)
            }
        }
    }
}

@Composable
private fun CinemaTvAppRoot(factory: CinemaViewModelFactory) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var pendingUpdate by remember { mutableStateOf<TvVersionDto?>(null) }
    var updateDownloading by remember { mutableStateOf(false) }
    var updateProgress by remember { mutableFloatStateOf(0f) }
    var updateError by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        TvUpdateManager.cleanupOldInstallers(context)
        pendingUpdate = TvUpdateManager.checkForUpdate()
    }
    val navController = rememberNavController()
    val backStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = backStackEntry?.destination?.route ?: TopDestination.Home.route

    val showNavRail = TopDestination.entries.any { it.route == currentRoute }
    val contentFocusRequester = remember { FocusRequester() }

    val navigateToDetail: (CinemaItem) -> Unit = { item ->
        navController.navigate("detail/${Uri.encode(item.id)}")
    }

    val navigateToPlayer: (String, String, String, String, Int, Int, String?, Long) -> Unit =
        { subjectId, title, posterUrl, type, season, episode, detailPath, resumePos ->
            val route = "player/${Uri.encode(subjectId)}" +
                "?title=${Uri.encode(title)}" +
                "&poster=${Uri.encode(posterUrl)}" +
                "&type=${Uri.encode(type)}" +
                "&season=$season" +
                "&episode=$episode" +
                "&detailPath=${Uri.encode(detailPath.orEmpty())}" +
                "&resume=$resumePos"
            navController.navigate(route)
        }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(CinemaColors.ObsidianBg),
    ) {
        Box(modifier = Modifier.fillMaxSize()) {
            NavHost(
                navController = navController,
                startDestination = TopDestination.Home.route,
            ) {
                composable(TopDestination.Home.route) {
                    val vm: HomeViewModel = viewModel(factory = factory)
                    HomeScreen(
                        viewModel = vm,
                        onItemClick = navigateToDetail,
                        onWatchNow = { item ->
                            val isSer = item.isSeries || item.resumeSeason > 0 || item.resumeEpisode > 0
                            if (isSer && (item.resumeSeason <= 0 || item.resumeEpisode <= 0)) {
                                navigateToDetail(item)
                            } else {
                                navigateToPlayer(
                                    item.id,
                                    item.title,
                                    item.posterUrl,
                                    if (isSer) "TV Series" else item.type,
                                    if (isSer) item.resumeSeason else 0,
                                    if (isSer) item.resumeEpisode else 0,
                                    item.detailPath,
                                    item.resumePositionMs,
                                )
                            }
                        },
                        contentFocusRequester = contentFocusRequester,
                    )
                }

                composable(TopDestination.Search.route) {
                    val vm: SearchViewModel = viewModel(factory = factory)
                    SearchScreen(
                        viewModel = vm,
                        onItemClick = navigateToDetail,
                        contentFocusRequester = contentFocusRequester,
                    )
                }

                composable(TopDestination.Movies.route) {
                    val vm: CatalogViewModel = viewModel(key = "catalog_movies", factory = factory)
                    CatalogScreen(
                        title = "Movies",
                        subtitle = "Blockbusters, thrillers, and cinema hits",
                        isSeries = false,
                        viewModel = vm,
                        onItemClick = navigateToDetail,
                        contentFocusRequester = contentFocusRequester,
                    )
                }

                composable(TopDestination.Series.route) {
                    val vm: CatalogViewModel = viewModel(key = "catalog_series", factory = factory)
                    CatalogScreen(
                        title = "TV Series",
                        subtitle = "Binge-worthy seasons, anime, and dramas",
                        isSeries = true,
                        viewModel = vm,
                        onItemClick = navigateToDetail,
                        contentFocusRequester = contentFocusRequester,
                    )
                }

                composable(TopDestination.Watchlist.route) {
                    val vm: WatchlistViewModel = viewModel(factory = factory)
                    WatchlistScreen(
                        viewModel = vm,
                        onItemClick = navigateToDetail,
                        contentFocusRequester = contentFocusRequester,
                    )
                }

                composable(TopDestination.Sports.route) {
                    val repo = (context.applicationContext as CinemaTvApplication).repository
                    SportsScreen(
                        repository = repo,
                        onPlaySport = { ch ->
                            navigateToPlayer(
                                "sport_${ch.id}",
                                ch.name,
                                ch.logo1.ifBlank { ch.poster },
                                "Live Sports",
                                0,
                                0,
                                null,
                                0L,
                            )
                        },
                        contentFocusRequester = contentFocusRequester,
                    )
                }

                composable(
                    route = "detail/{subjectId}",
                    arguments = listOf(navArgument("subjectId") { type = NavType.StringType }),
                ) { entry ->
                    val subjectId = entry.arguments?.getString("subjectId").orEmpty()
                    val vm: DetailViewModel = viewModel(factory = factory)
                    DetailScreen(
                        subjectId = subjectId,
                        viewModel = vm,
                        onBack = { navController.popBackStack() },
                        onPlay = { detail: CinemaDetail, season: Int, episode: Int, resumePos: Long ->
                            navigateToPlayer(
                                detail.id,
                                detail.title,
                                detail.posterUrl,
                                detail.type,
                                if (detail.isSeries) season else 0,
                                if (detail.isSeries) episode else 0,
                                detail.detailPath,
                                resumePos,
                            )
                        },
                        onOpenDetail = navigateToDetail,
                    )
                }

                composable(
                    route = "player/{subjectId}?title={title}&poster={poster}&type={type}&season={season}&episode={episode}&detailPath={detailPath}&resume={resume}",
                    arguments = listOf(
                        navArgument("subjectId") { type = NavType.StringType },
                        navArgument("title") { type = NavType.StringType; defaultValue = "" },
                        navArgument("poster") { type = NavType.StringType; defaultValue = "" },
                        navArgument("type") { type = NavType.StringType; defaultValue = "movie" },
                        navArgument("season") { type = NavType.IntType; defaultValue = 0 },
                        navArgument("episode") { type = NavType.IntType; defaultValue = 0 },
                        navArgument("detailPath") { type = NavType.StringType; defaultValue = "" },
                        navArgument("resume") { type = NavType.LongType; defaultValue = 0L },
                    ),
                ) { entry ->
                    val args = entry.arguments!!
                    val vm: PlayerViewModel = viewModel(factory = factory)
                    val pSubjectId = args.getString("subjectId").orEmpty()
                    val pTitle = args.getString("title").orEmpty()
                    val pPoster = args.getString("poster").orEmpty()
                    val pType = args.getString("type").orEmpty()
                    val pDetailPath = args.getString("detailPath")?.takeIf { it.isNotBlank() }
                    PlayerScreen(
                        subjectId = pSubjectId,
                        title = pTitle,
                        posterUrl = pPoster,
                        type = pType,
                        season = args.getInt("season"),
                        episode = args.getInt("episode"),
                        detailPath = pDetailPath,
                        resumePositionMs = args.getLong("resume"),
                        viewModel = vm,
                        onBack = { navController.popBackStack() },
                        onPlayNextEpisode = { nextSe, nextEp ->
                            navController.popBackStack()
                            navigateToPlayer(
                                pSubjectId,
                                pTitle,
                                pPoster,
                                pType,
                                nextSe,
                                nextEp,
                                pDetailPath,
                                0L,
                            )
                        },
                    )
                }
            }
        }

        if (showNavRail) {
            CinemaTopBar(
                currentRoute = currentRoute,
                onNavigate = { dest ->
                    if (dest.route != currentRoute) {
                        navController.navigate(dest.route) {
                            popUpTo(TopDestination.Home.route) { saveState = true }
                            launchSingleTop = true
                            restoreState = true
                        }
                    }
                },
                modifier = Modifier.align(Alignment.TopCenter),
                downFocusRequester = contentFocusRequester,
            )
        }
    }

    pendingUpdate?.let { update ->
        TvUpdateOverlay(
            update = update,
            downloading = updateDownloading,
            progress = updateProgress,
            error = updateError,
            onUpdateNow = {
                if (!updateDownloading) {
                    updateDownloading = true
                    updateError = null
                    scope.launch {
                        val res = TvUpdateManager.downloadAndInstall(context, update) { p ->
                            updateProgress = p
                        }
                        updateDownloading = false
                        if (res.isFailure) {
                            updateError = res.exceptionOrNull()?.message ?: "Download failed"
                        }
                    }
                }
            },
            onDismiss = {
                if (!update.forceUpdate && !updateDownloading) {
                    pendingUpdate = null
                }
            },
        )
    }
}

@Composable
private fun TvUpdateOverlay(
    update: TvVersionDto,
    downloading: Boolean,
    progress: Float,
    error: String?,
    onUpdateNow: () -> Unit,
    onDismiss: () -> Unit,
) {
    val updateBtnFocus = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        kotlinx.coroutines.delay(120L)
        runCatching { updateBtnFocus.requestFocus() }
    }

    Dialog(
        onDismissRequest = { if (!update.forceUpdate && !downloading) onDismiss() },
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            dismissOnBackPress = !update.forceUpdate && !downloading,
            dismissOnClickOutside = false,
        ),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color(0xD907080B)),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                modifier = Modifier
                    .width(520.dp)
                    .clip(RoundedCornerShape(18.dp))
                    .background(CinemaColors.ElevatedCard)
                    .padding(32.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
            Text(
                text = "UPDATE AVAILABLE • v${update.version}",
                style = MaterialTheme.typography.labelMedium,
                color = CinemaColors.ElectricCyan,
            )
            Text(
                text = "New MovieVerse TV Update",
                style = MaterialTheme.typography.headlineMedium,
                color = CinemaColors.TextPrimary,
            )
            Text(
                text = update.changelog.ifBlank { "Performance and playback improvements." },
                style = MaterialTheme.typography.bodyLarge,
                color = CinemaColors.TextSecondary,
            )

            if (downloading) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(8.dp)
                        .clip(RoundedCornerShape(4.dp))
                        .background(CinemaColors.DeepSurface),
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxHeight()
                            .fillMaxWidth(progress.coerceIn(0.02f, 1f))
                            .background(CinemaColors.PrimeBlue),
                    )
                }
                Text(
                    text = "Downloading… ${(progress * 100).toInt()}%",
                    style = MaterialTheme.typography.labelMedium,
                    color = CinemaColors.TextSecondary,
                )
            }

            if (error != null) {
                Text(
                    text = error,
                    style = MaterialTheme.typography.bodyMedium,
                    color = CinemaColors.CoralDanger,
                )
            }

            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Button(
                    onClick = onUpdateNow,
                    enabled = !downloading,
                    modifier = Modifier.focusRequester(updateBtnFocus),
                    colors = ButtonDefaults.colors(
                        containerColor = CinemaColors.PrimeBlue,
                        contentColor = Color.White,
                        focusedContainerColor = CinemaColors.TextPrimary,
                        focusedContentColor = CinemaColors.ObsidianBg,
                    ),
                    shape = ButtonDefaults.shape(RoundedCornerShape(10.dp)),
                ) {
                    Text(if (downloading) "Downloading…" else "Update Now")
                }

                    if (!update.forceUpdate && !downloading) {
                        Button(
                            onClick = onDismiss,
                            colors = ButtonDefaults.colors(
                                containerColor = CinemaColors.GlassSurface,
                                contentColor = CinemaColors.TextPrimary,
                                focusedContainerColor = CinemaColors.TextPrimary,
                                focusedContentColor = CinemaColors.ObsidianBg,
                            ),
                            shape = ButtonDefaults.shape(RoundedCornerShape(10.dp)),
                        ) {
                            Text("Later")
                        }
                    }
                }
            }
        }
    }
}
