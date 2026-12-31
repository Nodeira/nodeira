package com.deranjer.nodeira.notes

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.util.UUID
import kotlinx.serialization.json.*

private const val key = "pageLinks"
internal data class PageTarget(
    val id: String, val title: String, val folder: String,
    val linked: Boolean, val backlink: Boolean, val available: Boolean = true, val inline: Boolean = false
)

private fun String.canonicalId() = runCatching { UUID.fromString(this).toString() == this }.getOrDefault(false)

private fun JsonObject.inlineTargets() = buildSet<String> {
    fun walk(items: List<JsonObject>) {
        for (block in items) {
            for (run in block.items("content")) {
                when (run.text("type")) {
                    "pageRef", "blockRef" -> if (run.text("pageId").canonicalId()) add(run.text("pageId"))
                }
            }
            walk(block.items("children"))
        }
    }
    walk(blocks)
}

internal fun Replica.targets(source: JsonObject): List<PageTarget> {
    val vault = source.text("vault")
    val metadata = rows[vault]?.current ?: return emptyList()
    val hidden = metadata.hiddenFolders()
    if (source.hiddenIn(hidden)) return emptyList()
    val folders = metadata.folderMap()
    val id = source.page.text("id")
    val explicit = source.page.obj("properties").obj(key).filter { (k, v) ->
        k != id && k.canonicalId() && v == JsonPrimitive(true)
    }.keys
    val inline = source.inlineTargets() - id
    val missing = (explicit + inline).toMutableSet()
    val result = mutableListOf<PageTarget>()
    for ((other, row) in rows) {
        val data = row.current
        if (other == id || data.text("vault") != vault || data.isVault || data.hiddenIn(hidden)) continue
        val title = data.page.text("title").ifBlank {
            data.blocks.firstOrNull { it.words.isNotBlank() }?.words ?: "Untitled"
        }.substringBefore('\n')
        missing.remove(other)
        result += PageTarget(other, title, folders.path(data.obj("entry").text("folder")),
            other in explicit, data.page.obj("properties").obj(key)[id] == JsonPrimitive(true) || id in data.inlineTargets(), inline = other in inline)
    }
    for (other in missing) result += PageTarget(other, "Unavailable page", "In Trash or awaiting sync", other in explicit, false, false, other in inline)
    return result.sortedWith(compareBy<PageTarget> { !it.linked && !it.inline && !it.backlink }.thenBy { it.title.lowercase() })
}

internal fun Replica.link(source: JsonObject, target: String, add: Boolean): JsonObject? {
    val id = source.page.text("id")
    if (!source.isNote || target == id || !target.canonicalId() || rows[id]?.let { it.current != source } == true) return null
    val props = source.page.obj("properties")
    if (key in props && props[key] !is JsonObject) return null
    val links = props.obj(key)
    if (add) {
        if (target in links || targets(source).none { it.id == target && it.available }) return null
    } else if (links[target] != JsonPrimitive(true)) return null
    val next = if (add) links.set(target, JsonPrimitive(true)) else JsonObject(links - target)
    return source.withPage(source.page.set("properties", props.set(key, next)))
}

@Composable
internal fun PageLinks(state: Replica, source: JsonObject, close: () -> Unit,
                       open: (String) -> Unit, edit: ((JsonObject) -> Boolean)? = null) {
    var query by remember { mutableStateOf("") }
    var error by remember { mutableStateOf(false) }
    val pages = remember(state.rows, source) { state.targets(source) }
    val matches = pages.filter { (edit != null || it.linked || it.inline || it.backlink) &&
        (it.title.contains(query.trim(), true) || it.folder.contains(query.trim(), true)) }
    AlertDialog(onDismissRequest = close, title = { Text("Page links") }, text = {
        Column {
            OutlinedTextField(query, { query = it }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                placeholder = { Text("Search this vault") })
            if (error) Text("Couldn't update links. Reopen the note and try again.", color = Peach)
            if (matches.isEmpty()) Text("No matching pages", Modifier.padding(vertical = 16.dp))
            LazyColumn(Modifier.heightIn(max = 380.dp)) {
                items(matches, key = { it.id }) { row ->
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f).clickable(enabled = row.available) { close(); open(row.id) }
                            .padding(vertical = 12.dp)) {
                            Text(row.title, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            val prefix = when {
                                row.linked && row.backlink -> "Both ways · "
                                !row.linked && row.inline && row.backlink -> "Inline + backlink · "
                                !row.linked && row.inline -> "Inline reference · "
                                row.linked -> "Linked · "
                                row.backlink -> "Backlink · "
                                else -> ""
                            }
                            Text(prefix + row.folder, style = MaterialTheme.typography.bodySmall,
                                color = if (prefix.isEmpty()) Soft else Mint, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                        if (edit != null && (!row.inline || row.linked)) TextButton(onClick = {
                            error = state.link(source, row.id, !row.linked)?.let(edit) != true
                            if (!error) query = ""
                        }) { Text(if (row.linked) "Unlink" else "Link") }
                    }
                    HorizontalDivider()
                }
            }
        }
    }, confirmButton = { TextButton(onClick = close) { Text("Done") } })
}
