package com.deranjer.nodeira.notes

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonObject

@Composable
fun HistoryDialog(book: Notebook, id: String, row: Row, close: () -> Unit) {
    var list by remember(id) { mutableStateOf<List<Revision>?>(null) }
    var selected by remember(id) { mutableStateOf<Revision?>(null) }
    var preview by remember(id) { mutableStateOf<JsonObject?>(null) }
    var problem by remember(id) { mutableStateOf<String?>(null) }
    LaunchedEffect(id, selected) {
        preview = null
        problem = null
        try {
            val item = selected
            if (item == null) list = book.revisions(id)
            else preview = book.revision(id, item.rev)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            problem = "Could not load history. Check your connection and reopen history."
        }
    }
    val latest = list?.firstOrNull()?.rev
    val canRestore = latest == row.rev && !row.dirty && !row.conflict
    AlertDialog(
        onDismissRequest = close,
        title = { Text("Synced history") },
        text = {
            Column(Modifier.fillMaxWidth().heightIn(max = 390.dp).verticalScroll(rememberScrollState())) {
                val page = preview
                when {
                    problem != null -> Text(problem.orEmpty(), color = Peach)
                    selected == null && list != null -> {
                        Text("Up to 50 versions · UTC", color = Soft)
                        if (list.isNullOrEmpty()) Text("No synced versions yet.")
                        list.orEmpty().forEach { item ->
                            TextButton(onClick = { selected = item }) { Text("${item.date}  ·  #${item.rev}") }
                        }
                    }
                    page == null -> CircularProgressIndicator()
                    else -> {
                        Text("${selected?.date} UTC", color = Soft)
                        Text(page.text("title").ifBlank { "Untitled" }, style = MaterialTheme.typography.titleMedium)
                        page.items("blocks").take(100).forEach {
                            Text(it.words.ifEmpty { it.text("kind") }.take(2048))
                        }
                        Text("Partial preview. Restoring replaces the full note and properties, keeping its folder.", color = Soft)
                        if (!canRestore) Text("Sync changes and reopen history before restoring.", color = Peach)
                    }
                }
            }
        },
        confirmButton = {
            val page = preview
            if (page != null && selected != null && problem == null) {
                TextButton(enabled = canRestore && page != row.current.page, onClick = {
                    if (book.restore(id, row.rev, page)) close()
                    else problem = "The note changed or could not be restored. Reopen history."
                }) { Text("Restore version") }
            } else TextButton(onClick = close) { Text("Close") }
        },
        dismissButton = {
            if (selected != null) TextButton(onClick = { selected = null; preview = null }) { Text("Versions") }
        }
    )
}
