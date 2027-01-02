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
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.zIndex
import kotlin.math.roundToInt
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.JsonObject

@Composable
internal fun Destination(vault: JsonObject, moving: String?, current: String, close: () -> Unit, pick: (String) -> Unit) {
    val tree = remember(vault) { vault.folderMap() }
    val targets = remember(vault, moving) {
        listOf("") + vault.explorerFolders().map { it.text("id") }
            .filter { moving == null || tree.acceptsParent(moving, it) }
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
internal fun FolderManager(book: Notebook, state: Replica, row: Row, selected: String?, close: () -> Unit, select: (String?) -> Unit) {
    val vault = row.current
    val key = vault.text("vault")
    val tree = remember(vault) { vault.folderMap() }
    var location by rememberSaveable { mutableStateOf(selected.orEmpty()) }
    val parent = location.takeIf { it in tree && it !in vault.hiddenFolders() }.orEmpty()
    val folders = remember(vault,parent) { vault.folderSiblings(parent).map { it.text("id") } }
    val files = remember(state,parent) { state.fileSiblings(vault,parent).map { it.current.page.text("id") } }
    var fileMove by remember { mutableStateOf<String?>(null) }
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
    ManagementPage("Folders & files",close,{
        if (!row.conflict) Action(Icons.Outlined.CreateNewFolder,"New folder",Mint) { start(null) }
    }) {
            Row(verticalAlignment=Alignment.CenterVertically) {
                if (parent.isNotEmpty()) Action(Icons.Outlined.ArrowUpward,"Parent folder") {
                    location=tree[parent]?.text("parent").orEmpty()
                    editing=null
                }
                Text(if(parent.isEmpty()) vault.text("name") else tree.path(parent),Modifier.weight(1f),style=MaterialTheme.typography.titleMedium)
                OutlinedButton({ select(parent.ifEmpty { null }) }) { Text(if(parent.isEmpty()) "All notes" else "View notes") }
            }
            if (problem.isNotEmpty()) Text(problem, color = Peach)
            if (editing=="") editor(parent)
            Text("Drag a handle to reorder. Use the menu to move items between folders.",color=Soft,style=MaterialTheme.typography.bodyMedium)
            LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(bottom = 24.dp)) {
                items(row.vaultChoices.keys.toList()) { field ->
                    val local=row.vaultChoices.getValue(field)
                    fun describe(value: kotlinx.serialization.json.JsonElement?) = when {
                        field=="order" -> value?.jsonArray?.mapNotNull { tree[it.jsonPrimitive.content]?.text("name") }?.joinToString()
                        else -> value.toString().take(180)
                    }
                    val server=when {
                        field=="order" -> kotlinx.serialization.json.JsonArray(tree.keys.map { kotlinx.serialization.json.JsonPrimitive(it) })
                        field.startsWith("plugin:") -> vault.obj("pagePlugins")[field.substringAfter(':')]
                        else -> vault[field]
                    }
                    Text("Review vault $field",color=Peach)
                    Text("Phone · "+describe(local))
                    Text("Server · "+describe(server))
                    Row {
                        OutlinedButton({ book.organize { it.resolveVaultField(row,field,true) } }) { Text("Keep phone") }
                        OutlinedButton({ book.organize { it.resolveVaultField(row,field,false) } }) { Text("Use server") }
                    }
                }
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
                for (folder in listOf(true,false)) {
                    val group = if (folder) folders else files
                    item { SectionLabel((if (folder) "Folders" else "Files") + " · " + group.size) }
                    itemsIndexed(group,key={ _,id -> "$folder:$id" }) { index,id ->
                        val data = if (folder) tree.getValue(id) else state.rows.getValue(id).current
                        val title = (if(folder) data.text("name") else data.page.text("title")).ifBlank { "Untitled" }
                        if (folder && editing==id) editor(parent)
                        else {
                            val locked = row.conflict || (!folder && state.rows.getValue(id).conflict)
                            var options by remember { mutableStateOf(false) }
                            fun move(to:Int) {
                                options=false
                                if (to!=index) problem=if (book.organize { it.reorder(vault,parent,folder,group,index,to) }) ""
                                    else "Order changed or a conflict needs review. Try again."
                            }
                            var offset by remember { mutableFloatStateOf(0f) }
                            Row(Modifier.fillMaxWidth().height(62.dp).zIndex(if(offset==0f) 0f else 1f)
                                .graphicsLayer { translationY=offset }.padding(vertical=3.dp)
                                .background(if(offset==0f) Panel else Green,shape),
                                verticalAlignment=Alignment.CenterVertically) {
                                if(!locked && group.size>1) Icon(Icons.Outlined.DragIndicator,"Drag $title",Modifier.size(46.dp)
                                    .pointerInput(group, index, vault) {
                                        val stride=62.dp.toPx()
                                        try {
                                            detectDragGestures(onDragEnd={
                                                move((index+(offset/stride).roundToInt()).coerceIn(group.indices))
                                                offset=0f
                                            },onDragCancel={ offset=0f }) { event,delta ->
                                                event.consume()
                                                offset=(offset+delta.y).coerceIn(-index*stride,(group.lastIndex-index)*stride)
                                            }
                                        } finally { offset=0f }
                                    }.padding(11.dp),tint=Soft)
                                else Spacer(Modifier.width(14.dp))
                                val icon=when {
                                    folder -> Icons.Outlined.Folder
                                    data.isAttachment -> Icons.Outlined.AttachFile
                                    data.isCanvasPage -> Icons.Outlined.AccountTree
                                    else -> Icons.Outlined.Description
                                }
                                Row(Modifier.weight(1f).fillMaxHeight().clickable {
                                    if(folder) { location=id; editing=null } else if (!locked) options=true
                                },verticalAlignment=Alignment.CenterVertically) {
                                    Icon(icon,null,tint=if(folder) Mint else Soft)
                                    Text(title,Modifier.padding(horizontal=10.dp), maxLines=2,overflow=androidx.compose.ui.text.style.TextOverflow.Ellipsis)
                                }
                                if(!locked) Box {
                                    Action(Icons.Outlined.MoreVert,"Actions for $title") { options=true }
                                    DropdownMenu(options,{ options=false }) {
                                        if(index>1) DropdownMenuItem({ Text("Move to top") },{ move(0) })
                                        if(index>0) DropdownMenuItem({ Text("Move up") },{ move(index-1) })
                                        if(index<group.lastIndex) DropdownMenuItem({ Text("Move down") },{ move(index+1) })
                                        if(index<group.lastIndex-1) DropdownMenuItem({ Text("Move to bottom") },{ move(group.lastIndex) })
                                        DropdownMenuItem({ Text("Move to…") },{ options=false; if(folder) moving=data else fileMove=id })
                                        if(folder) {
                                            DropdownMenuItem({ Text("Rename") },{ options=false; start(data) })
                                            DropdownMenuItem({ Text("Move to Trash",color=Peach) },{ options=false; book.folderTrash(key,id,true) })
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                if(files.isEmpty() && folders.isEmpty()) item { Text("This folder is empty.",color=Soft) }
            }
        fileMove?.let { id ->
            Destination(vault,null,parent,{ fileMove=null }) { target ->
                if (parent!=target && !book.organize { it.moveEntry(id,parent,target) }) problem="File changed. Select it again."
                fileMove=null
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
