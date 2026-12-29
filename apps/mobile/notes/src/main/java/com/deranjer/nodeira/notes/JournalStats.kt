package com.deranjer.nodeira.notes

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.*
import java.time.LocalDate
import kotlinx.serialization.json.*

private val palette = listOf(0xff63dbc4, 0xffa8bafa, 0xffffcc80, 0xffdfa5fa,
    0xffff999f, 0xff8ed4ff, 0xffb6de81, 0xfffaa97d)

internal data class Category(val label: String, val index: Int) {
    val color get() = Color(palette[index % palette.size])
}

internal fun PluginField.category(data: JsonObject): Category? {
    val meta = data.meta
    if (checkbox) return when (meta[key]) {
        JsonPrimitive(true) -> Category("Yes", 0)
        JsonPrimitive(false) -> Category("No", 1)
        else -> null
    }
    val value = meta.text(key).trim().ifEmpty { return null }
    val index = options.indexOfFirst { stored(it) == value }
    if (index >= 0) return Category(options[index], index)
    val label = if (options.isEmpty() && retired.isEmpty()) value else "${retired[value] ?: value} · Removed"
    // Stable palette for free text across months and clients.
    val color = value.toByteArray().fold(0) { n, byte -> (n * 31 + byte) and 7 }
    return Category(label, color)
}

@Composable
internal fun StatsFields(fields: List<PluginField>, selected: PluginField, choose: (String) -> Unit) {
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        fields.forEach { field ->
            FilterChip(field == selected, { choose(field.key) }, { Text(field.label) })
        }
    }
}

@Composable
internal fun Distribution(field: PluginField, values: Map<LocalDate, Category>,
    filter: Category?, highlight: (Category) -> Unit
) {
    Column(Modifier.fillMaxWidth().background(Panel, shape).padding(16.dp)) {
        Text(field.label, fontWeight = FontWeight.SemiBold, fontSize = 18.sp)
        Text(if (values.isEmpty()) "No values recorded this month" else
            "${values.size} days recorded · Tap a value to highlight its days", color = Soft, fontSize = 13.sp)
        val counts = values.toSortedMap().values.groupingBy { it }.eachCount()
        for ((category, count) in counts.entries.sortedByDescending { it.value }) {
            Column(Modifier.fillMaxWidth().clickable { highlight(category) }
                .padding(vertical = 9.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(category.label, Modifier.weight(1f), fontSize = 14.sp,
                        color = if (filter == category) category.color else Ink)
                    Text("$count", color = category.color, fontWeight = FontWeight.Bold)
                }
                Box(Modifier.fillMaxWidth().padding(top = 5.dp).height(8.dp).background(Edge, CircleShape)) {
                    Box(Modifier.fillMaxHeight().fillMaxWidth(count.toFloat() / values.size)
                        .background(if (filter == null || filter == category) category.color else Soft, CircleShape))
                }
            }
        }
    }
}
