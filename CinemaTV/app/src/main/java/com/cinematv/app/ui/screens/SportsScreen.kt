package com.cinematv.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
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
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.tv.material3.Button
import androidx.tv.material3.ButtonDefaults
import androidx.tv.material3.Card
import androidx.tv.material3.CardDefaults
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Text
import coil.compose.AsyncImage
import com.cinematv.app.data.model.SportChannelDto
import com.cinematv.app.data.remote.CinemaApiService
import com.cinematv.app.data.repository.CinemaRepository
import com.cinematv.app.ui.components.CinemaLoadingView
import com.cinematv.app.ui.theme.CinemaColors
import kotlinx.coroutines.launch

@Composable
fun SportsScreen(
    repository: CinemaRepository,
    onPlaySport: (SportChannelDto) -> Unit,
    contentFocusRequester: FocusRequester,
) {
    val scope = rememberCoroutineScope()
    var channels by remember { mutableStateOf<List<SportChannelDto>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var statusTab by remember { mutableStateOf("live") }
    var sportFilter by remember { mutableStateOf("all") }

    fun refresh() {
        scope.launch {
            loading = true
            channels = repository.getSportsChannels()
            loading = false
        }
    }

    LaunchedEffect(Unit) {
        refresh()
    }

    val liveCnt = channels.count { it.status == "live" }
    val upCnt = channels.count { it.status == "upcoming" }
    val tvCnt = channels.count { it.status == "channel" }

    val sportsList = remember(channels, statusTab) {
        val subset = if (statusTab == "all") channels else channels.filter { it.status == statusTab }
        val counts = subset.groupingBy { (it.sport.ifBlank { it.group.ifBlank { "Sports" } }) }.eachCount()
        listOf("all" to subset.size) + counts.entries.sortedByDescending { it.value }.map { it.key to it.value }
    }

    val filtered = remember(channels, statusTab, sportFilter) {
        channels.filter { c ->
            (statusTab == "all" || c.status == statusTab) &&
                (sportFilter == "all" || c.sport.equals(sportFilter, ignoreCase = true) || c.group.equals(sportFilter, ignoreCase = true))
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(top = 86.dp, start = 48.dp, end = 48.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Box(modifier = Modifier.size(10.dp).clip(CircleShape).background(Color(0xFFEF4444)))
                Text(
                    text = "Live Sports",
                    style = MaterialTheme.typography.headlineLarge,
                    color = CinemaColors.TextPrimary,
                    fontWeight = FontWeight.ExtraBold,
                )
            }
            Button(
                onClick = { refresh() },
                colors = ButtonDefaults.colors(
                    containerColor = CinemaColors.GlassSurface,
                    contentColor = CinemaColors.TextPrimary,
                    focusedContainerColor = CinemaColors.ElectricCyan,
                    focusedContentColor = CinemaColors.ObsidianBg,
                ),
            ) {
                Text("Refresh")
            }
        }

        Spacer(modifier = Modifier.height(12.dp))

        // Status tabs (Live, Upcoming, 24/7 TV, All)
        LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            val tabs = listOf(
                "live" to "Live ($liveCnt)",
                "upcoming" to "Upcoming ($upCnt)",
                "channel" to "24/7 TV ($tvCnt)",
                "all" to "All (${channels.size})",
            )
            items(tabs) { (id, label) ->
                val active = statusTab == id
                Button(
                    onClick = {
                        statusTab = id
                        sportFilter = "all"
                    },
                    modifier = if (id == "live") Modifier.focusRequester(contentFocusRequester) else Modifier,
                    colors = ButtonDefaults.colors(
                        containerColor = if (active) CinemaColors.PrimeBlue else CinemaColors.GlassSurface,
                        contentColor = Color.White,
                        focusedContainerColor = CinemaColors.ElectricCyan,
                        focusedContentColor = CinemaColors.ObsidianBg,
                    ),
                    shape = ButtonDefaults.shape(RoundedCornerShape(10.dp)),
                ) {
                    Text(label, fontWeight = FontWeight.Bold)
                }
            }
        }

        Spacer(modifier = Modifier.height(10.dp))

        // Sport category filter pills with counts
        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(sportsList) { (sp, cnt) ->
                val active = sportFilter.equals(sp, ignoreCase = true)
                Button(
                    onClick = { sportFilter = sp },
                    colors = ButtonDefaults.colors(
                        containerColor = if (active) Color(0xFF1E3A8A) else CinemaColors.DeepSurface,
                        contentColor = CinemaColors.TextPrimary,
                        focusedContainerColor = CinemaColors.ElectricCyan,
                        focusedContentColor = CinemaColors.ObsidianBg,
                    ),
                    shape = ButtonDefaults.shape(RoundedCornerShape(999.dp)),
                ) {
                    Text(if (sp == "all") "All ($cnt)" else "$sp ($cnt)")
                }
            }
        }

        Spacer(modifier = Modifier.height(16.dp))

        if (loading) {
            CinemaLoadingView("Loading live sports matches…")
        } else if (filtered.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("No matches available in this category right now.", color = CinemaColors.TextSecondary)
            }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Adaptive(minSize = 320.dp),
                contentPadding = PaddingValues(bottom = 32.dp),
                horizontalArrangement = Arrangement.spacedBy(14.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                items(filtered, key = { it.id }) { ch ->
                    val isLive = ch.status == "live"
                    Card(
                        onClick = { onPlaySport(ch) },
                        colors = CardDefaults.colors(
                            containerColor = CinemaColors.DeepSurface,
                            focusedContainerColor = Color(0xFF1E293B),
                        ),
                        shape = CardDefaults.shape(RoundedCornerShape(14.dp)),
                    ) {
                        Column(modifier = Modifier.fillMaxWidth().padding(14.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = ch.league.ifBlank { ch.sport.ifBlank { ch.group } },
                                    style = MaterialTheme.typography.labelMedium,
                                    color = CinemaColors.TextSecondary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                Spacer(modifier = Modifier.width(8.dp))
                                Text(
                                    text = if (isLive) "● LIVE" else ch.matchTime.ifBlank { "24/7" },
                                    style = MaterialTheme.typography.labelMedium,
                                    color = if (isLive) Color(0xFFF87171) else CinemaColors.ElectricCyan,
                                    fontWeight = FontWeight.Bold,
                                )
                            }

                            Spacer(modifier = Modifier.height(12.dp))

                            if (ch.team2.isNotBlank()) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    SportTeamCell(
                                        name = ch.team1.ifBlank { ch.name },
                                        logoUrl = ch.logo1,
                                        modifier = Modifier.weight(1f),
                                    )
                                    Text(
                                        text = "VS",
                                        style = MaterialTheme.typography.labelLarge,
                                        color = CinemaColors.TextSecondary,
                                        fontWeight = FontWeight.Black,
                                        modifier = Modifier.padding(horizontal = 8.dp),
                                    )
                                    SportTeamCell(
                                        name = ch.team2,
                                        logoUrl = ch.logo2,
                                        modifier = Modifier.weight(1f),
                                    )
                                }
                            } else {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                    val fallbackLogo = ch.logo1.ifBlank { CinemaApiService.resolveImageUrl(ch.poster) }
                                    SportCrest(name = ch.name, logoUrl = fallbackLogo)
                                    Text(
                                        text = ch.name,
                                        style = MaterialTheme.typography.titleMedium,
                                        color = CinemaColors.TextPrimary,
                                        fontWeight = FontWeight.Bold,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SportTeamCell(name: String, logoUrl: String, modifier: Modifier = Modifier) {
    Column(
        modifier = modifier,
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        SportCrest(name = name, logoUrl = logoUrl)
        Text(
            text = name,
            style = MaterialTheme.typography.bodyMedium,
            color = CinemaColors.TextPrimary,
            fontWeight = FontWeight.Bold,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center,
        )
    }
}

@Composable
private fun SportCrest(name: String, logoUrl: String) {
    Box(
        modifier = Modifier
            .size(42.dp)
            .clip(CircleShape)
            .background(Color.White.copy(alpha = 0.08f))
            .border(1.dp, Color.White.copy(alpha = 0.14f), CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        if (logoUrl.isNotBlank()) {
            AsyncImage(
                model = logoUrl,
                contentDescription = null,
                contentScale = ContentScale.Fit,
                modifier = Modifier.size(30.dp),
            )
        } else {
            val words = name.trim().split(Regex("\\s+")).filter { it.isNotBlank() }
            val mono = when {
                words.isEmpty() -> "TV"
                words.size == 1 -> words[0].take(2).uppercase()
                else -> "${words[0].first()}${words[1].first()}".uppercase()
            }
            Text(text = mono, style = MaterialTheme.typography.labelMedium, color = CinemaColors.TextPrimary, fontWeight = FontWeight.Bold)
        }
    }
}
