package com.deranjer.nodeira.notes

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.io.File
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

@Composable
fun ImportMenu(book: Notebook, vault: String, folder: String?, create: (Boolean) -> Unit, showFiles: () -> Unit) {
    val context = LocalContext.current
    var menu by remember { mutableStateOf(false) }
    var cameraName by rememberSaveable { mutableStateOf("") }
    var destination by rememberSaveable { mutableStateOf(vault) }
    var parent by rememberSaveable { mutableStateOf(folder) }
    val importError by book.importError.collectAsStateWithLifecycle()
    var problem by remember { mutableStateOf("") }
    val busy by book.importing.collectAsStateWithLifecycle()
    val picker = rememberLauncherForActivityResult(OpenDocument()) { uri ->
        if (uri != null) {
            book.importFile(destination, parent, uri)
            showFiles()
        }
    }
    fun uri(file: File): Uri = FileProvider.getUriForFile(context, context.packageName + ".attachments", file)
    val camera = rememberLauncherForActivityResult(TakePicture()) { captured ->
        if (cameraName.isNotEmpty()) {
            val photo = File(context.cacheDir, "photos/$cameraName")
            if (captured && photo.length() > 0) {
                book.importFile(destination, parent, uri(photo), photo)
                showFiles()
            } else photo.delete()
            cameraName = ""
        }
    }
    fun takePhoto() {
        try {
            val dir = File(context.cacheDir, "photos").apply { mkdirs() }
            val photo = File.createTempFile("capture-", ".jpg", dir)
            cameraName = photo.name
            camera.launch(uri(photo))
        } catch (_: Exception) { problem = "No camera available." }
    }
    val permission = rememberLauncherForActivityResult(RequestPermission()) {
        if (it) takePhoto() else problem = "Camera permission is required for photos."
    }
    Box {
        PrimaryAction("New") { destination = vault; parent = folder; menu = true }
        DropdownMenu(menu, { menu = false }) {
            DropdownMenuItem(text = { Text("New note") }, leadingIcon = { Icon(Icons.Outlined.Description, null) }, onClick = { menu = false; create(false) })
            DropdownMenuItem(text = { Text("New canvas") }, leadingIcon = { Icon(Icons.Outlined.Dashboard, null) }, onClick = { menu = false; create(true) })
            DropdownMenuItem(enabled = !busy, leadingIcon = { Icon(Icons.Outlined.AttachFile, null) }, text = { Text(if (busy) "Importing…" else "Import file") }, onClick = { menu = false; picker.launch(arrayOf("*/*")) })
            DropdownMenuItem(enabled = !busy, leadingIcon = { Icon(Icons.Outlined.PhotoCamera, null) }, text = { Text("Take photo") }, onClick = {
                menu = false
                permission.launch(android.Manifest.permission.CAMERA)
            })
        }
    }
    if (importError.isNotEmpty()) AlertDialog(onDismissRequest = { book.importError.value = "" },
        text = { Text(importError) }, confirmButton = { TextButton(onClick = { book.importError.value = "" }) { Text("OK") } })
    if (problem.isNotEmpty()) AlertDialog(onDismissRequest = { problem = "" },
        text = { Text(problem) }, confirmButton = { TextButton(onClick = { problem = "" }) { Text("OK") } })
}

@Composable
fun FileScreen(book: Notebook, row: Row, close: () -> Unit, state: Replica, open: (String) -> Unit) {
    var links by remember(row.current.page.text("id")) { mutableStateOf(false) }
    if (links) PageLinks(state, row.current, { links = false }, open)
    val data = row.current
    val context = LocalContext.current
    val name = data.attachment.text("name").substringAfterLast('/').substringAfterLast('\\')
    val kind = data.attachment.text("kind")
    val id = data.page.text("id")
    val scope = rememberCoroutineScope()
    var busy by remember(id) { mutableStateOf(false) }
    var status by remember(id) { mutableStateOf("") }
    fun runTransfer(action: suspend () -> String) {
        scope.launch {
            busy = true
            status = ""
            try { status = action() }
            catch (_: android.content.ActivityNotFoundException) { status = "No viewer available. Save a copy instead." }
            catch (e: SyncError) { status = e.message.orEmpty() }
            catch (_: Exception) { status = "Could not access file. Check connectivity and free space." }
            finally { busy = false }
        }
    }
    val create = rememberLauncherForActivityResult(CreateDocument("application/octet-stream")) { uri ->
        if (uri != null) runTransfer { book.export(data, uri); "Copy saved" }
    }
    Column(Modifier.fillMaxSize().padding(18.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Action(Icons.AutoMirrored.Outlined.ArrowBack, "Back", Ink, close)
            Text(kind, Modifier.weight(1f), color = Soft)
            Action(Icons.Outlined.Link, "Page links") { links = true }
            if (!row.conflict) Action(Icons.Outlined.DeleteOutline, "Move to Trash") { book.trash(id, true); close() }
        }
        Text(data.page.text("title"), style = MaterialTheme.typography.headlineSmall, maxLines = 3, overflow = TextOverflow.Ellipsis)
        if (row.conflict) {
            Text("Another device changed this attachment.", color = Peach)
            Row {
                TextButton(onClick = { book.resolve(id, true) }) { Text("Keep phone") }
                TextButton(onClick = { book.resolve(id, false); close() }) { Text("Use server") }
            }
        } else if (row.dirty) Text("Saved on this device · Pending sync", color = Soft)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (kind == "Pdf" || kind == "Image") Button(enabled = !busy, onClick = {
                runTransfer {
                    val file = book.attachmentFile(data)
                    val uri = FileProvider.getUriForFile(context, context.packageName + ".attachments", file, name)
                    val type = if (kind == "Pdf") "application/pdf" else "image/*"
                    context.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, type)
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
                    "Available offline"
                }
            }) { Text("Open with…") }
            OutlinedButton(enabled = !busy, onClick = { create.launch(name) }) { Text("Save a copy") }
        }
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (status.isNotEmpty()) Text(status, color = Soft)
        if (kind == "Markdown") {
            val preview = remember(data) { data.blocks.joinToString("\n") { it.words } }
            if (preview.length > 32000) Text("Preview · Save a copy for the full file", color = Soft)
            Text(preview.take(32000), Modifier.verticalScroll(rememberScrollState()))
        }
    }
}
