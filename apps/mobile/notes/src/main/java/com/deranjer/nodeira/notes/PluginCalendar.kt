package com.deranjer.nodeira.notes

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import java.time.*
import java.time.format.*
import java.util.Locale
import kotlinx.serialization.json.JsonObject

@Composable
fun PluginCalendar(
    plugin: PagePlugin,
    state: Replica, vault: JsonObject, selected: LocalDate,
    settings: () -> Unit, select: (LocalDate) -> Unit, back: () -> Unit, open: (LocalDate) -> Unit
) {
    val today = LocalDate.now()
    val month = YearMonth.from(selected)
    val id = vault.text("vault")
    val entries = remember(state.rows, id, plugin, month) { state.pluginMonth(id, plugin, month) }
    var stats by androidx.compose.runtime.saveable.rememberSaveable(id, plugin.id) { mutableStateOf(false) }
    var fieldKey by androidx.compose.runtime.saveable.rememberSaveable(id, plugin.id) { mutableStateOf("mood") }
    val field = if (stats) plugin.fields.find { it.key == fieldKey } ?: plugin.fields.firstOrNull() else null
    val values = remember(entries, field) {
        entries.mapNotNull { (day, data) -> field?.category(data)?.let { day to it } }.toMap()
    }
    var filter by remember(values, field, month) { mutableStateOf<Category?>(null) }
    val fullDate = DateTimeFormatter.ofLocalizedDate(FormatStyle.FULL)
    Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Action(Icons.AutoMirrored.Outlined.ArrowBack, "Back to notes", Ink, back)
        Column(Modifier.weight(1f)) {
            Text(plugin.name, fontWeight = FontWeight.Bold, fontSize = 24.sp)
            Text(vault.text("name"), color = Soft, fontSize = 13.sp, maxLines = 1,
                overflow = TextOverflow.Ellipsis)
        }
        if (plugin.choices.isNotEmpty()) Action(Icons.Outlined.Settings, "${plugin.name} settings", Lavender, settings)
        TextButton({ open(LocalDate.now()) }) { Text("Open today") }
    }
    if (plugin.id == JOURNAL && plugin.fields.isNotEmpty()) {
        Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(!stats, { stats = false }, { Text("Entries") })
            FilterChip(stats, { stats = true }, { Text("Stats") })
        }
    }
    key(month, stats) {
        LazyColumn(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (field != null) item { StatsFields(plugin.fields, field) { fieldKey = it } }
            item {
                Column(Modifier.fillMaxWidth().background(Panel, shape).padding(8.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconButton({ select(selected.minusMonths(1)) }, enabled = month.year > 1 || month.monthValue > 1) {
                            Icon(Icons.Outlined.ChevronLeft, "Previous month")
                        }
                        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                            Text(month.format(DateTimeFormatter.ofPattern("LLLL yyyy")),
                                fontWeight = FontWeight.SemiBold, fontSize = 19.sp)
                        }
                        IconButton({ select(selected.plusMonths(1)) }, enabled = month.year < 9999 || month.monthValue < 12) {
                            Icon(Icons.Outlined.ChevronRight, "Next month")
                        }
                    }
                    Row(Modifier.padding(vertical = 8.dp)) {
                        DayOfWeek.values().forEach { weekday ->
                            Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                                Text(weekday.getDisplayName(TextStyle.SHORT, Locale.getDefault()),
                                    color = Soft, fontSize = 12.sp)
                            }
                        }
                    }
                    month.weeks().forEach { week ->
                        Row {
                            week.forEach { day ->
                                val cell = Modifier.weight(1f).height(48.dp)
                                if (day == null) Spacer(cell)
                                else {
                                    val exists = day in entries
                                    val active = !stats && day == selected
                                    val value = values[day]?.takeIf { filter == null || it == filter }
                                    val label = day.format(fullDate) + (values[day]?.let { ", ${it.label}" } ?: "") + if (exists) ", open entry" else ", no entry"
                                    Box(cell.semantics {
                                        contentDescription = label
                                        this.selected = active
                                    }.clickable(role = Role.Button) {
                                        if (exists) open(day) else { stats = false; select(day) }
                                    }, contentAlignment = Alignment.Center) {
                                        Box(Modifier.size(40.dp).then(when {
                                            value != null -> Modifier.background(value.color, CircleShape)
                                            active -> Modifier.background(Mint, CircleShape)
                                            day == today -> Modifier.border(1.dp, Mint, CircleShape)
                                            else -> Modifier
                                        }), contentAlignment = Alignment.Center) {
                                            Text(day.dayOfMonth.toString(), fontSize = 15.sp,
                                                color = when { active || value != null -> Night; exists -> Lavender; else -> Ink },
                                                fontWeight = if (exists || active) FontWeight.Bold else FontWeight.Normal)
                                            if (exists && value == null) Box(Modifier.align(Alignment.BottomCenter).padding(bottom = 4.dp)
                                                .size(5.dp).background(if (active) Night else Lavender, CircleShape))
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if (field != null) {
                item { Distribution(field, values, filter) { filter = if (filter == it) null else it } }
                return@LazyColumn
            }
            item {
                val exists = selected in entries
                Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(selected.format(DateTimeFormatter.ofPattern("EEE, MMM d")), fontWeight = FontWeight.SemiBold)
                        Text(if (exists) "Entry saved" else "No entry yet", fontSize = 13.sp, color = Soft)
                    }
                    Button({ open(selected) }) {
                        if (!exists) Icon(Icons.Outlined.Add, null, Modifier.size(18.dp))
                        Text(if (exists) "Open entry" else "Add entry")
                    }
                }
            }
            item {
                HorizontalDivider(color = Edge)
                Row(Modifier.padding(top = 16.dp, start = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(7.dp).background(Lavender, CircleShape))
                    Text("Entries this month · ${entries.size}", Modifier.padding(start = 9.dp), color = Lavender,
                        fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                }
            }
            items(entries.keys.sortedDescending(), key = { it.toEpochDay() }) { day ->
                val data = entries.getValue(day)
                val preview = data.blocks.firstOrNull { it.words.isNotBlank() }?.words
                Column(Modifier.fillMaxWidth().clip(shape).background(Panel).clickable { open(day) }.padding(16.dp)) {
                    Text(data.page.text("title").ifBlank { day.format(fullDate) }, fontWeight = FontWeight.SemiBold,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (plugin.summary(data).isNotBlank()) Text(plugin.summary(data), color = Lavender,
                        fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (preview != null) Text(preview, color = Soft, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}
