package com.deranjer.nodeira.notes

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.*

val JsonObject.trashed get() = obj("entry")["trashed"] == JsonPrimitive(true)

fun JsonObject.hiddenFolders(): Set<String> {
    val folders = items("folders")
    val hidden = folders.filter { it["trashed"] == JsonPrimitive(true) }.mapTo(mutableSetOf()) { it.text("id") }
    val children = folders.groupBy { it.text("parent") }
    val queue = ArrayDeque(hidden)
    while (queue.isNotEmpty()) {
        children[queue.removeFirst()].orEmpty().forEach {
            if (hidden.add(it.text("id"))) queue.addLast(it.text("id"))
        }
    }
    return hidden
}

fun JsonObject.hiddenIn(hidden: Set<String>) = trashed || obj("entry").text("folder") in hidden

fun Replica.trash(id: String, deleted: Boolean): Replica {
    val row = rows[id] ?: return this
    if (row.current.isVault || row.conflict) return this
    val next = row.current.set("entry", row.current.obj("entry").set("trashed", JsonPrimitive(deleted)))
    return copy(rows = rows + (id to row.copy(current = next)))
}

fun Replica.folderTrash(vault: String, id: String, deleted: Boolean): Replica {
    val row = rows.getValue(vault)
    val items = row.current.items("folders").map {
        if (it.text("id") == id) it.set("trashed", JsonPrimitive(deleted)) else it
    }
    return copy(rows = rows + (vault to row.copy(current = row.current.set("folders", JsonArray(items)))))
}

@Composable
fun TrashDialog(state: Replica, vault: JsonObject, book: Notebook, close: () -> Unit) {
    val id = vault.text("vault")
    val hidden = vault.hiddenFolders()
    val folders = vault.items("folders").filter { it["trashed"] == JsonPrimitive(true) && it.text("parent") !in hidden }
    val entries = state.rows.values.filter {
        it.current.text("vault") == id && it.current.trashed && it.current.obj("entry").text("folder") !in hidden
    }
    AlertDialog(onDismissRequest = close, title = { Text("Trash") }, text = {
        LazyColumn(Modifier.fillMaxWidth().heightIn(max = 400.dp)) {
            if (folders.isEmpty() && entries.isEmpty()) item { Text("Trash is empty.") }
            items(folders) { folder ->
                RestoreRow("Folder · " + folder.text("name")) { book.folderTrash(id, folder.text("id"), false) }
            }
            items(entries) { row ->
                val data = row.current
                val title = data.page.text("title").ifBlank { data.blocks.firstOrNull()?.words.orEmpty().take(60).ifBlank { "Untitled" } }
                RestoreRow(title, !row.conflict) { book.trash(data.page.text("id"), false) }
            }
        }
    }, confirmButton = { TextButton(onClick = close) { Text("Done") } })
}

@Composable private fun RestoreRow(title: String, enabled: Boolean = true, restore: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(title, Modifier.weight(1f), maxLines = 3)
        TextButton(enabled = enabled, onClick = restore) { Text(if (enabled) "Restore" else "Conflict") }
    }
}
