package com.deranjer.nodeira.notes

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.DriveFileMove
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.serialization.json.JsonObject

@Composable
internal fun Destination(vault: JsonObject, moving: String?, current: String, close: () -> Unit, pick: (String) -> Unit) {
    val tree = remember(vault) { vault.folderMap() }
    val targets = remember(vault, moving) {
        val hidden = vault.hiddenFolders()
        listOf("") + tree.keys.filter { it !in hidden && (moving == null || tree.acceptsParent(moving, it)) }
            .sortedBy { tree.path(it).lowercase() }
    }
    AlertDialog(onDismissRequest = close, title = { Text("Move to") }, text = {
        LazyColumn(Modifier.fillMaxWidth().heightIn(max = 420.dp)) {
            items(targets, key = { it }) { id ->
                Row(Modifier.fillMaxWidth().clickable { pick(id) }.padding(vertical = 14.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.Folder, null, tint = Mint)
                    Text(tree.path(id), Modifier.weight(1f).padding(horizontal = 10.dp))
                    if (current == id) Icon(Icons.Outlined.Check, "Current folder")
                }
            }
        }
    }, confirmButton = { TextButton(onClick = close) { Text("Cancel") } })
}

@Composable
internal fun FolderManager(book: Notebook, row: Row, selected: String?, close: () -> Unit, select: (String?) -> Unit) {
    val vault = row.current
    val key = vault.text("vault")
    val tree = remember(vault) { vault.folderMap() }
    val visible = remember(vault) {
        val hidden = vault.hiddenFolders()
        tree.keys.filterNot { it in hidden }.sortedBy { tree.path(it).lowercase() }
    }
    var editing by rememberSaveable { mutableStateOf<String?>(null) }
    var snapshot by rememberSaveable { mutableStateOf<String?>(null) }
    val original = remember(snapshot) { snapshot?.let { kotlinx.serialization.json.Json.decodeFromString<JsonObject>(it) } }
    var label by rememberSaveable { mutableStateOf("") }
    var moving by remember { mutableStateOf<JsonObject?>(null) }
    var problem by remember { mutableStateOf("") }
    fun start(folder: JsonObject?) {
        snapshot = folder?.toString()
        editing = folder?.text("id").orEmpty()
        label = folder?.text("name").orEmpty()
        problem = ""
    }
    fun save(parent: String?) {
        if (book.organize { it.saveFolder(key, original, label, parent) }) {
            editing = null
            problem = ""
        } else problem = "Check the name or reopen the folder if it changed."
    }
    @Composable fun editor(parent: String?) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(label, { if (it.length <= 120) label = it }, Modifier.weight(1f),
                singleLine = true, label = { Text("Folder name") })
            Action(Icons.Outlined.Check, "Save folder", Mint) { save(parent) }
            Action(Icons.Outlined.Close, "Cancel edit") { editing = null; problem = "" }
        }
    }
    Dialog(close, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Column(Modifier.fillMaxSize().background(Night).safeDrawingPadding().imePadding().padding(horizontal = 18.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Folders", Modifier.weight(1f), style = MaterialTheme.typography.headlineSmall)
                Action(Icons.Outlined.Close, "Close folders", Ink, close)
            }
            if (problem.isNotEmpty()) Text(problem, color = Peach)
            LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(bottom = 24.dp)) {
                items(row.folderChoices.keys.toList()) { id ->
                    val server = tree.getValue(id)
                    val phone = JsonObject(server + row.folderChoices.getValue(id))
                    fun describe(f: JsonObject) = tree.path(f.text("parent")) + " / " + f.text("name") +
                        if (f["trashed"].toString() == "true") " (Trash)" else ""
                    val valid = tree.acceptsParent(id, phone.text("parent"))
                    Text("Review folder changes", color = Peach)
                    Text("Phone · " + describe(phone))
                    Text("Server · " + describe(server))
                    if (!valid) Text("The phone move would put a folder inside itself.", color = Peach)
                    Row {
                        TextButton(enabled = valid, onClick = { book.organize { it.chooseFolder(key, row, id, true) } }) { Text("Keep phone") }
                        TextButton(onClick = { book.organize { it.chooseFolder(key, row, id, false) } }) { Text("Use server") }
                    }
                }
                item {
                    TextButton(onClick = { select(null) }) { Text("All folders") }
                    if (!row.conflict) {
                        if (editing == "") editor(selected)
                        else TextButton(onClick = { start(null) }) {
                            Icon(Icons.Outlined.CreateNewFolder, null)
                            Text("New folder in " + tree.path(selected.orEmpty()), Modifier.padding(start = 8.dp))
                        }
                    }
                }
                items(visible, key = { it }) { id ->
                    val folder = tree.getValue(id)
                    if (editing == id && original != null) editor(original?.text("parent"))
                    else Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text(tree.path(id), Modifier.weight(1f).clickable { select(id) }.padding(vertical = 16.dp),
                            color = if (selected == id) Mint else Ink)
                        if (!row.conflict) {
                            Action(Icons.Outlined.Edit, "Rename " + folder.text("name")) { start(folder) }
                            Action(Icons.AutoMirrored.Outlined.DriveFileMove, "Move " + folder.text("name")) { moving = folder }
                        }
                    }
                }
            }
        }
        moving?.let { folder ->
            Destination(vault, folder.text("id"), folder.text("parent"), { moving = null }) { parent ->
                if (parent != folder.text("parent")) {
                    if (!book.organize { it.saveFolder(key, folder, folder.text("name"), parent) })
                        problem = "Folder changed. Select it again."
                }
                moving = null
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun QuickActions(row: Row, book: Notebook, move: () -> Unit, content: @Composable () -> Unit) {
    if (row.conflict) { content(); return }
    val data = row.current
    val latest by rememberUpdatedState(data)
    val openMove by rememberUpdatedState(move)
    val state = rememberSwipeToDismissBoxState(confirmValueChange = { direction ->
        when (direction) {
            SwipeToDismissBoxValue.StartToEnd -> book.togglePin(latest)
            SwipeToDismissBoxValue.EndToStart -> openMove()
            else -> Unit
        }
        false
    })
    SwipeToDismissBox(state, enableDismissFromStartToEnd = data.isNote, backgroundContent = {
        val pin = state.dismissDirection == SwipeToDismissBoxValue.StartToEnd
        Box(Modifier.fillMaxSize().background(Green, shape).padding(18.dp),
            contentAlignment = if (pin) Alignment.CenterStart else Alignment.CenterEnd) {
            Text(if (!pin) "Move" else if (data.pin) "Unpin" else "Pin", color = Mint)
        }
    }) { content() }
}
