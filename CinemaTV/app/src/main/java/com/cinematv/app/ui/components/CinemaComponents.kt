package com.cinematv.app.ui.components

import android.annotation.SuppressLint
import android.graphics.Color as AndroidColor
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Bookmark
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.LiveTv
import androidx.compose.material.icons.rounded.Movie
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.Tv
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.Border
import androidx.tv.material3.Button
import androidx.tv.material3.ButtonDefaults
import androidx.tv.material3.Card
import androidx.tv.material3.CardDefaults
import androidx.tv.material3.ClickableSurfaceDefaults
import androidx.tv.material3.Icon
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.OutlinedButton
import androidx.tv.material3.OutlinedButtonDefaults
import androidx.tv.material3.Surface
import androidx.tv.material3.SurfaceDefaults
import androidx.tv.material3.Text
import coil.compose.AsyncImage
import com.cinematv.app.data.model.CinemaItem
import com.cinematv.app.data.model.CinemaShelf
import com.cinematv.app.ui.theme.CinemaColors

enum class TopDestination(val route: String, val label: String, val icon: ImageVector) {
    Home("home", "Home", Icons.Rounded.Home),
    Search("search", "Search", Icons.Rounded.Search),
    Movies("movies", "Movies", Icons.Rounded.Movie),
    Series("series", "TV Shows", Icons.Rounded.Tv),
    Sports("sports", "Sports", Icons.Rounded.LiveTv),
    Watchlist("watchlist", "My List", Icons.Rounded.Bookmark),
}

@Composable
fun CinemaTopBar(
    currentRoute: String,
    onNavigate: (TopDestination) -> Unit,
    modifier: Modifier = Modifier,
    downFocusRequester: FocusRequester? = null
) {
    val centerTabs = listOf(
        TopDestination.Home,
        TopDestination.Movies,
        TopDestination.Series,
        TopDestination.Sports,
        TopDestination.Watchlist
    )

    val focusManager = androidx.compose.ui.platform.LocalFocusManager.current
    val handleDownKey: (androidx.compose.ui.input.key.KeyEvent) -> Boolean = { ev ->
        if (ev.type == KeyEventType.KeyDown &&
            ev.nativeKeyEvent.keyCode == android.view.KeyEvent.KEYCODE_DPAD_DOWN
        ) {
            val movedNative = focusManager.moveFocus(androidx.compose.ui.focus.FocusDirection.Down)
            if (movedNative) {
                true
            } else if (downFocusRequester != null) {
                runCatching {
                    downFocusRequester.requestFocus()
                    true
                }.getOrDefault(false)
            } else {
                false
            }
        } else {
            false
        }
    }

    Box(
        modifier = modifier
            .fillMaxWidth()
            .onPreviewKeyEvent(handleDownKey)
            .background(
                Brush.verticalGradient(
                    colors = listOf(
                        CinemaColors.ObsidianBg.copy(alpha = 0.94f),
                        CinemaColors.ObsidianBg.copy(alpha = 0.58f),
                        Color.Transparent
                    )
                )
            )
            .padding(horizontal = 40.dp, vertical = 16.dp),
    ) {
        // Left: Brand logo + MOVIEVERSE
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.align(Alignment.CenterStart)
        ) {
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(
                        Brush.linearGradient(
                            colors = listOf(CinemaColors.PrimeBlue, Color(0xFF4F46E5))
                        )
                    ),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Rounded.PlayArrow,
                    contentDescription = null,
                    tint = Color.White,
                    modifier = Modifier.size(20.dp)
                )
            }
            Spacer(Modifier.width(10.dp))
            Text(
                text = "MOVIEVERSE",
                style = MaterialTheme.typography.titleMedium.copy(
                    fontWeight = FontWeight.Black,
                    letterSpacing = 1.4.sp
                ),
                color = CinemaColors.TextPrimary
            )
        }

        // Center: Sleek floating glass pill navigation bar (mathematically centered)
        Row(
            modifier = Modifier
                .align(Alignment.Center)
                .clip(CircleShape)
                .background(Color(0xB30F172A))
                .border(1.dp, Color(0x26FFFFFF), CircleShape)
                .padding(4.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            centerTabs.forEach { dest ->
                val selected = currentRoute == dest.route
                var isFocused by remember { mutableStateOf(false) }
                Surface(
                    onClick = { onNavigate(dest) },
                    shape = ClickableSurfaceDefaults.shape(CircleShape),
                    colors = ClickableSurfaceDefaults.colors(
                        containerColor = if (selected) Color.White else Color.Transparent,
                        contentColor = if (selected) Color(0xFF0A0C14) else Color(0xFFE2E8F0),
                        focusedContainerColor = if (selected) Color.White else Color(0x38FFFFFF),
                        focusedContentColor = if (selected) Color(0xFF0A0C14) else Color.White
                    ),
                    border = ClickableSurfaceDefaults.border(
                        focusedBorder = Border(
                            BorderStroke(
                                2.dp,
                                if (selected) CinemaColors.ElectricCyan else Color.White
                            ),
                            shape = CircleShape
                        )
                    ),
                    modifier = Modifier
                        .height(36.dp)
                        .onFocusChanged { isFocused = it.isFocused }
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxHeight()
                            .padding(horizontal = 20.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        @Suppress("DEPRECATION")
                        Text(
                            text = dest.label,
                            style = MaterialTheme.typography.labelMedium.copy(
                                fontSize = 13.sp,
                                lineHeight = 14.sp,
                                platformStyle = PlatformTextStyle(includeFontPadding = false),
                                fontWeight = if (selected || isFocused) FontWeight.Bold else FontWeight.Medium
                            ),
                            color = when {
                                selected -> Color(0xFF0A0C14)
                                isFocused -> Color.White
                                else -> Color(0xFFE2E8F0)
                            }
                        )
                    }
                }
            }
        }

        // Right: Search icon button + Profile Avatar badge
        Row(
            modifier = Modifier.align(Alignment.CenterEnd),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            val searchSelected = currentRoute == TopDestination.Search.route
            Surface(
                onClick = { onNavigate(TopDestination.Search) },
                shape = ClickableSurfaceDefaults.shape(CircleShape),
                colors = ClickableSurfaceDefaults.colors(
                    containerColor = if (searchSelected) Color.White else Color(0xB30F172A),
                    contentColor = if (searchSelected) Color(0xFF0A0C14) else CinemaColors.TextPrimary,
                    focusedContainerColor = if (searchSelected) Color.White else Color(0x38FFFFFF),
                    focusedContentColor = if (searchSelected) Color(0xFF0A0C14) else Color.White
                ),
                border = ClickableSurfaceDefaults.border(
                    border = Border(BorderStroke(1.dp, Color(0x26FFFFFF)), shape = CircleShape),
                    focusedBorder = Border(BorderStroke(2.dp, Color.White), shape = CircleShape)
                ),
                modifier = Modifier.size(38.dp)
            ) {
                Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxSize()) {
                    Icon(
                        imageVector = Icons.Rounded.Search,
                        contentDescription = "Search",
                        modifier = Modifier.size(18.dp)
                    )
                }
            }

            Box(
                modifier = Modifier
                    .size(38.dp)
                    .clip(CircleShape)
                    .background(
                        Brush.linearGradient(
                            colors = listOf(CinemaColors.PrimeBlue, Color(0xFF6366F1))
                        )
                    ),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = "M",
                    style = MaterialTheme.typography.labelMedium.copy(
                        fontSize = 14.sp,
                        fontWeight = FontWeight.Bold
                    ),
                    color = Color.White
                )
            }
        }
    }
}

@Composable
fun CinemaNavRail(
    currentRoute: String,
    onNavigate: (TopDestination) -> Unit,
    modifier: Modifier = Modifier
) {
    var railExpanded by remember { mutableStateOf(false) }
    val railWidth by animateDpAsState(
        targetValue = if (railExpanded) 190.dp else 72.dp,
        animationSpec = tween(200),
        label = "railWidth"
    )

    Column(
        modifier = modifier
            .width(railWidth)
            .fillMaxHeight()
            .background(
                Brush.horizontalGradient(
                    colors = listOf(
                        Color(0xF506080D),
                        Color(0xE0090E18),
                        Color(0x0006080D)
                    )
                )
            )
            .onFocusChanged { railExpanded = it.hasFocus }
            .padding(vertical = 28.dp, horizontal = 12.dp),
        verticalArrangement = Arrangement.SpaceBetween
    ) {
        // Brand Header
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(start = 6.dp)
        ) {
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(
                        Brush.linearGradient(
                            colors = listOf(CinemaColors.PrimeBlue, Color(0xFF0284C7))
                        )
                    ),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Rounded.PlayArrow,
                    contentDescription = null,
                    tint = Color.White,
                    modifier = Modifier.size(22.dp)
                )
            }
            if (railExpanded) {
                Spacer(Modifier.width(10.dp))
                Text(
                    text = "MOVIEVERSE",
                    style = MaterialTheme.typography.titleMedium.copy(
                        fontWeight = FontWeight.Black,
                        letterSpacing = 1.2.sp
                    ),
                    color = CinemaColors.TextPrimary,
                    maxLines = 1
                )
            }
        }

        // Nav Items
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            TopDestination.entries.forEach { dest ->
                val selected = currentRoute == dest.route
                var isFocused by remember { mutableStateOf(false) }
                val bgColor by animateColorAsState(
                    targetValue = when {
                        isFocused -> CinemaColors.PrimeBlue
                        selected -> Color(0x2E00A8E1)
                        else -> Color.Transparent
                    },
                    label = "navItemBg"
                )
                val contentColor = when {
                    isFocused -> Color(0xFF031018)
                    selected -> CinemaColors.ElectricCyan
                    else -> CinemaColors.TextSecondary
                }

                Surface(
                    onClick = { onNavigate(dest) },
                    shape = ClickableSurfaceDefaults.shape(RoundedCornerShape(12.dp)),
                    colors = ClickableSurfaceDefaults.colors(
                        containerColor = bgColor,
                        focusedContainerColor = CinemaColors.PrimeBlue,
                        contentColor = contentColor,
                        focusedContentColor = Color(0xFF031018)
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(46.dp)
                        .onFocusChanged { isFocused = it.isFocused }
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(horizontal = 12.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = dest.icon,
                            contentDescription = dest.label,
                            tint = contentColor,
                            modifier = Modifier.size(22.dp)
                        )
                        if (railExpanded) {
                            Spacer(Modifier.width(12.dp))
                            Text(
                                text = dest.label,
                                style = MaterialTheme.typography.labelMedium.copy(fontSize = 14.sp),
                                color = contentColor,
                                maxLines = 1
                            )
                        }
                    }
                }
            }
        }

        Spacer(Modifier.height(24.dp))
    }
}

@Composable
fun HeroBanner(
    item: CinemaItem,
    onWatchNow: (CinemaItem) -> Unit,
    onDetails: (CinemaItem) -> Unit,
    modifier: Modifier = Modifier,
    watchNowFocusRequester: FocusRequester? = null,
    isInWatchlist: Boolean = false,
    onToggleWatchlist: ((CinemaItem) -> Unit)? = null,
    compactHeight: Boolean = false
) {
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(if (compactHeight) 260.dp else 360.dp)
    ) {
        AsyncImage(
            model = item.backdropUrl,
            contentDescription = item.title,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize()
        )

        // Cinematic dark-red & obsidian multi-stop gradients matching reference
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    Brush.horizontalGradient(
                        colors = listOf(
                            CinemaColors.ObsidianBg.copy(alpha = 0.96f),
                            CinemaColors.ObsidianBg.copy(alpha = 0.72f),
                            Color(0x552B0912)
                        )
                    )
                )
        )
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(
                    Brush.verticalGradient(
                        colors = listOf(
                            CinemaColors.ObsidianBg.copy(alpha = 0.45f),
                            Color.Transparent,
                            CinemaColors.ObsidianBg.copy(alpha = 0.45f),
                            CinemaColors.ObsidianBg
                        )
                    )
                )
        )

        Column(
            modifier = Modifier
                .align(Alignment.BottomStart)
                .padding(start = 40.dp, bottom = 22.dp, end = 48.dp)
                .fillMaxWidth(0.62f)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .background(CinemaColors.PrimeBlue)
                        .padding(horizontal = 10.dp, vertical = 4.dp)
                ) {
                    Text(
                        text = if (item.isSeries) "FEATURED SERIES" else "FEATURED FILM",
                        style = MaterialTheme.typography.labelMedium.copy(fontSize = 10.sp, fontWeight = FontWeight.Bold),
                        color = Color.White
                    )
                }
                if (item.rating.isNotBlank()) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(
                            imageVector = Icons.Rounded.Star,
                            contentDescription = null,
                            tint = CinemaColors.GoldAccent,
                            modifier = Modifier.size(14.dp)
                        )
                        Spacer(Modifier.width(4.dp))
                        Text(
                            text = item.rating,
                            style = MaterialTheme.typography.labelMedium,
                            color = Color.White
                        )
                    }
                }
                if (item.year.isNotBlank()) {
                    Text(
                        text = item.year,
                        style = MaterialTheme.typography.bodyMedium,
                        color = CinemaColors.TextSecondary
                    )
                }
                if (item.genre.isNotBlank()) {
                    Text(
                        text = item.genre.replace(",", " ·"),
                        style = MaterialTheme.typography.bodyMedium,
                        color = CinemaColors.TextSecondary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }

            Spacer(Modifier.height(10.dp))

            Text(
                text = item.title,
                style = MaterialTheme.typography.displaySmall.copy(fontWeight = FontWeight.ExtraBold),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )

            if (item.description.isNotBlank()) {
                Spacer(Modifier.height(8.dp))
                Text(
                    text = item.description,
                    style = MaterialTheme.typography.bodyMedium,
                    color = CinemaColors.TextSecondary,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
            }

            Spacer(Modifier.height(18.dp))

            Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Button(
                    onClick = { onWatchNow(item) },
                    modifier = if (watchNowFocusRequester != null) {
                        Modifier.focusRequester(watchNowFocusRequester)
                    } else {
                        Modifier
                    },
                    colors = ButtonDefaults.colors(
                        containerColor = Color.White,
                        contentColor = CinemaColors.ObsidianBg,
                        focusedContainerColor = Color.White,
                        focusedContentColor = CinemaColors.ObsidianBg
                    ),
                    border = ButtonDefaults.border(
                        focusedBorder = Border(BorderStroke(2.5.dp, CinemaColors.ElectricCyan), shape = CircleShape)
                    ),
                    shape = ButtonDefaults.shape(CircleShape)
                ) {
                    Icon(
                        imageVector = Icons.Rounded.PlayArrow,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp)
                    )
                    Spacer(Modifier.width(6.dp))
                    Text(
                        text = if (item.progressRatio > 0.02f) "Resume" else "Watch Now",
                        fontWeight = FontWeight.Bold
                    )
                }

                OutlinedButton(
                    onClick = { onDetails(item) },
                    colors = OutlinedButtonDefaults.colors(
                        containerColor = Color(0x88141C2B),
                        contentColor = CinemaColors.TextPrimary,
                        focusedContainerColor = Color(0xCC1E293B),
                        focusedContentColor = Color.White
                    ),
                    border = OutlinedButtonDefaults.border(
                        border = Border(BorderStroke(1.dp, CinemaColors.GlassBorder), shape = CircleShape),
                        focusedBorder = Border(BorderStroke(2.dp, CinemaColors.ElectricCyan), shape = CircleShape)
                    ),
                    shape = OutlinedButtonDefaults.shape(CircleShape)
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Info,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(Modifier.width(6.dp))
                    Text("More Details", fontWeight = FontWeight.SemiBold)
                }

                if (onToggleWatchlist != null) {
                    Surface(
                        onClick = { onToggleWatchlist(item) },
                        shape = ClickableSurfaceDefaults.shape(CircleShape),
                        colors = ClickableSurfaceDefaults.colors(
                            containerColor = Color(0x88141C2B),
                            contentColor = CinemaColors.TextPrimary,
                            focusedContainerColor = CinemaColors.PrimeBlue,
                            focusedContentColor = Color.White
                        ),
                        border = ClickableSurfaceDefaults.border(
                            border = Border(BorderStroke(1.dp, CinemaColors.GlassBorder), shape = CircleShape),
                            focusedBorder = Border(BorderStroke(2.dp, CinemaColors.ElectricCyan), shape = CircleShape)
                        ),
                        modifier = Modifier.size(42.dp)
                    ) {
                        Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxSize()) {
                            Icon(
                                imageVector = if (isInWatchlist) Icons.Rounded.Check else Icons.Rounded.Add,
                                contentDescription = if (isInWatchlist) "In My List" else "Add to My List",
                                modifier = Modifier.size(20.dp)
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun CinemaShelfRow(
    shelf: CinemaShelf,
    onItemClick: (CinemaItem) -> Unit,
    modifier: Modifier = Modifier,
    firstItemFocusRequester: FocusRequester? = null
) {
    Column(modifier = modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.padding(start = 40.dp, bottom = 12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .width(4.dp)
                    .height(18.dp)
                    .clip(CircleShape)
                    .background(CinemaColors.PrimeBlue)
            )
            Spacer(Modifier.width(10.dp))
            Text(
                text = shelf.title,
                style = MaterialTheme.typography.titleLarge,
                color = CinemaColors.TextPrimary
            )
        }

        LazyRow(
            contentPadding = PaddingValues(horizontal = 40.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            itemsIndexed(shelf.items, key = { _, it -> "${shelf.id}_${it.id}" }) { index, item ->
                CinemaPosterCard(
                    item = item,
                    onClick = { onItemClick(item) },
                    modifier = if (index == 0 && firstItemFocusRequester != null) {
                        Modifier.focusRequester(firstItemFocusRequester)
                    } else {
                        Modifier
                    }
                )
            }
        }
    }
}

@Composable
fun CinemaPosterCard(
    item: CinemaItem,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    var isFocused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(
        targetValue = if (isFocused) 1.07f else 1.0f,
        animationSpec = tween(160),
        label = "cardScale"
    )

    Column(
        modifier = modifier
            .width(146.dp)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
    ) {
        Card(
            onClick = onClick,
            shape = CardDefaults.shape(RoundedCornerShape(12.dp)),
            border = CardDefaults.border(
                border = Border(BorderStroke(1.dp, Color(0x18FFFFFF))),
                focusedBorder = Border(BorderStroke(2.5.dp, CinemaColors.ElectricCyan))
            ),
            colors = CardDefaults.colors(containerColor = CinemaColors.ElevatedCard),
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(2f / 3f)
                .onFocusChanged { isFocused = it.isFocused }
        ) {
            Box(modifier = Modifier.fillMaxSize()) {
                AsyncImage(
                    model = item.posterUrl,
                    contentDescription = item.title,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize()
                )

                // Top-right rating pill
                if (item.rating.isNotBlank()) {
                    Row(
                        modifier = Modifier
                            .align(Alignment.TopEnd)
                            .padding(6.dp)
                            .clip(RoundedCornerShape(6.dp))
                            .background(Color(0xCC06080D))
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Star,
                            contentDescription = null,
                            tint = CinemaColors.GoldAccent,
                            modifier = Modifier.size(11.dp)
                        )
                        Spacer(Modifier.width(3.dp))
                        Text(
                            text = item.rating,
                            style = MaterialTheme.typography.labelMedium.copy(fontSize = 10.sp),
                            color = Color.White
                        )
                    }
                }

                // Continue Watching SxEx / Resume badge at top-left
                if (item.progressRatio > 0.01f || item.resumePositionMs > 0L) {
                    val badgeLabel = if (item.resumeSeason > 0 && item.resumeEpisode > 0) {
                        "S${item.resumeSeason} E${item.resumeEpisode}"
                    } else {
                        "RESUME"
                    }
                    Box(
                        modifier = Modifier
                            .align(Alignment.TopStart)
                            .padding(8.dp)
                            .clip(RoundedCornerShape(6.dp))
                            .background(CinemaColors.PrimeBlue)
                            .padding(horizontal = 7.dp, vertical = 3.dp)
                    ) {
                        Text(
                            text = badgeLabel,
                            style = MaterialTheme.typography.labelMedium.copy(fontSize = 10.sp, fontWeight = FontWeight.Bold),
                            color = Color.White
                        )
                    }
                }

                // Bottom progress bar for Continue Watching
                if (item.progressRatio > 0.01f) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .fillMaxWidth()
                            .height(4.dp)
                            .background(Color(0x66000000))
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxHeight()
                                .fillMaxWidth(item.progressRatio.coerceIn(0.03f, 1f))
                                .background(CinemaColors.PrimeBlue)
                        )
                    }
                }
            }
        }

        Spacer(Modifier.height(8.dp))

        Text(
            text = item.title,
            style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
            color = if (isFocused) CinemaColors.TextPrimary else CinemaColors.TextSecondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
fun CinemaLoadingView(message: String = "Loading MovieVerse…") {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(CinemaColors.ObsidianBg),
        contentAlignment = Alignment.Center
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Box(
                modifier = Modifier
                    .size(54.dp)
                    .clip(CircleShape)
                    .background(CinemaColors.PrimeBlue.copy(alpha = 0.16f)),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Rounded.Movie,
                    contentDescription = null,
                    tint = CinemaColors.ElectricCyan,
                    modifier = Modifier.size(28.dp)
                )
            }
            Spacer(Modifier.height(14.dp))
            Text(
                text = message,
                style = MaterialTheme.typography.titleMedium,
                color = CinemaColors.TextSecondary
            )
        }
    }
}

@Composable
fun CinemaErrorView(
    message: String,
    onRetry: () -> Unit
) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(CinemaColors.ObsidianBg),
        contentAlignment = Alignment.Center
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(
                text = message,
                style = MaterialTheme.typography.titleMedium,
                color = CinemaColors.TextSecondary
            )
            Spacer(Modifier.height(16.dp))
            Button(
                onClick = onRetry,
                colors = ButtonDefaults.colors(
                    containerColor = CinemaColors.PrimeBlue,
                    contentColor = Color.White
                )
            ) {
                Icon(Icons.Rounded.Refresh, contentDescription = null)
                Spacer(Modifier.width(6.dp))
                Text("Try Again")
            }
        }
    }
}

private const val TV_ADSTERRA_HTML =
    "<!DOCTYPE html><html><head><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
        "<style>html,body{margin:0;padding:0;background:transparent;display:flex;align-items:center;justify-content:center;width:100%;height:50px;overflow:hidden;}</style>" +
        "</head><body>" +
        "<script>atOptions={'key':'f3918f5d4e57ad6e121654525d08f492','format':'iframe','height':50,'width':320,'params':{}};</script>" +
        "<script data-cfasync=\"false\" src=\"https://bancadeltempoidea.org/22/f3918f5d4e57ad6e121654525d08f492\"></script>" +
        "</body></html>"

/**
 * Non-focusable Smartlink WebView for Android TV Pre-Roll & Post-Roll overlays.
 * Loads the Monetag / Adsterra Smartlink directly (higher CPM than a 320x50 banner)
 * while staying non-focusable and blocking external app/market redirects so the
 * TV remote stays locked on Skip Ad / Continue.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun TvSmartlinkAdView(
    smartlinkUrl: String,
    modifier: Modifier = Modifier
) {
    val safeUrl = remember(smartlinkUrl) {
        smartlinkUrl.trim().takeIf { it.startsWith("http://") || it.startsWith("https://") }
            ?: "https://uplcm.com/4/12213398"
    }
    Box(
        modifier = modifier
            .width(620.dp)
            .height(270.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(Color(0xFF0A0C14))
            .border(1.dp, Color.White.copy(alpha = 0.12f), RoundedCornerShape(14.dp)),
        contentAlignment = Alignment.Center,
    ) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { ctx ->
                WebView(ctx).apply {
                    isFocusable = false
                    isFocusableInTouchMode = false
                    setBackgroundColor(AndroidColor.parseColor("#0A0C14"))
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    settings.loadWithOverviewMode = true
                    settings.useWideViewPort = true
                    settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(
                            view: WebView?,
                            request: WebResourceRequest?
                        ): Boolean {
                            val u = request?.url?.toString().orEmpty()
                            return !(u.startsWith("http://") || u.startsWith("https://"))
                        }
                    }
                    loadUrl(safeUrl)
                }
            },
            update = { webView ->
                if (webView.tag != safeUrl) {
                    webView.tag = safeUrl
                    webView.loadUrl(safeUrl)
                }
            }
        )
    }
}
