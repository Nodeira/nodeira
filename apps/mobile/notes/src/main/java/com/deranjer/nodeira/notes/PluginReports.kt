package com.deranjer.nodeira.notes

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import java.time.format.DateTimeFormatter
import kotlinx.serialization.json.JsonPrimitive

@Composable
fun PluginReports(plugin: PagePlugin, history: List<HistoryDay>) {
    val fields = plugin.fields.associateBy { it.key }
    val date = DateTimeFormatter.ofPattern("MMM d")
    for (view in plugin.views) {
        val days = history.take(view.days)
        val columns = view.fields.map { fields.getValue(it) }
        Spacer(Modifier.height(12.dp))
        Column(Modifier.fillMaxWidth().background(Panel, shape).padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(view.title, Modifier.weight(1f), fontWeight = FontWeight.SemiBold, fontSize = 17.sp)
                Text("${days.last().date.format(date)} – ${days.first().date.format(date)}",
                    color = Lavender, fontSize = 13.sp)
            }
            Spacer(Modifier.height(10.dp))
            if (view.type == "chart") {
                for (field in columns) {
                    val count = days.completed(field.key)
                    Row(Modifier.fillMaxWidth().heightIn(min = 33.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(field.label, Modifier.weight(1f), fontSize = 14.sp)
                        Box(Modifier.weight(1.75f).height(9.dp).background(Edge, CircleShape)) {
                            Box(Modifier.fillMaxHeight().fillMaxWidth(count.toFloat() / days.size)
                                .background(Mint, CircleShape))
                        }
                        Text("$count/${days.size}", Modifier.padding(start = 14.dp), fontSize = 14.sp,
                            color = if (count > 0) Mint else Soft)
                    }
                }
            } else {
                BoxWithConstraints(Modifier.fillMaxWidth()) {
                    val width = maxOf(62.dp, (maxWidth - 66.dp) / columns.size)
                    Column(Modifier.horizontalScroll(rememberScrollState())) {
                        Row {
                            Text("Date", Modifier.width(66.dp), color = Soft, fontSize = 13.sp)
                            columns.forEach { field ->
                                Box(Modifier.width(width), contentAlignment = Alignment.Center) {
                                    Text(field.label, color = Soft, fontSize = 13.sp)
                                }
                            }
                        }
                        for (day in days) {
                            Row(Modifier.heightIn(min = 34.dp), verticalAlignment = Alignment.CenterVertically) {
                                Text(day.date.format(date), Modifier.width(66.dp), color = Ink, fontSize = 13.sp)
                                for (field in columns) {
                                    Box(Modifier.width(width), contentAlignment = Alignment.Center) {
                                        val meta = day.meta
                                        when {
                                            meta == null -> Text("—", color = Soft)
                                            !field.checkbox -> Text(field.display(meta), maxLines = 2,
                                                overflow = TextOverflow.Ellipsis, fontSize = 13.sp)
                                            meta[field.key] == JsonPrimitive(true) ->
                                                Icon(Icons.Outlined.Check, "Yes", Modifier.size(18.dp), tint = Mint)
                                            else -> Icon(Icons.Outlined.Close, "No", Modifier.size(15.dp), tint = Soft)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                Text("—  No entry", color = Soft, fontSize = 12.sp)
            }
        }
    }
}
