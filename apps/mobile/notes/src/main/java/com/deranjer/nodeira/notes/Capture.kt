package com.deranjer.nodeira.notes

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.RemoteViews
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.lifecycle.ViewModel
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.util.UUID
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

// Match the desktop's per-vault Inbox. A trashed Inbox stays hidden.
internal fun Replica.capture(vault: String, id: String, text: String): Replica {
    require(text.isNotBlank())
    val row = rows.getValue(vault)
    require(row.current.isVault)
    val folderId = dailyId(vault, "nodeira/inbox")
    val folders = row.current.items("folders")
    val existing = folders.find {
        it.text("id") == folderId || (it.text("parent").isEmpty() && it.text("name") == "Inbox")
    }
    val target = existing?.text("id") ?: folderId
    val updated = if (existing == null) {
        val folder = buildJsonObject { put("id", folderId); put("name", "Inbox"); put("parent", JsonNull) }
        val next = row.current.set("folders", JsonArray(folders + folder))
        copy(rows = rows + (vault to row.copy(current = next)))
    } else this
    val draft = note(vault, target.takeUnless { it in row.current.hiddenFolders() })
    val blocks = text.lineSequence().take(10_001).map { block(it) }.toList()
    return updated.edit(draft.withPage(draft.page.set("id", id)).withBlocks(blocks))
}

class CaptureWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val launch = PendingIntent.getActivity(context, 0, Intent(context, CaptureActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val views = RemoteViews(context.packageName, R.layout.capture_widget)
        views.setOnClickPendingIntent(R.id.capture, launch)
        manager.updateAppWidget(ids, views)
    }
}

// Keep pasted text out of the size-limited saved-instance-state Bundle.
class CaptureDraft : ViewModel() {
    var body by mutableStateOf<String?>(null)
}

class CaptureActivity : PrivateActivity() {
    private val draft by viewModels<CaptureDraft>()
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val dark = androidx.activity.SystemBarStyle.dark(android.graphics.Color.TRANSPARENT)
        enableEdgeToEdge(statusBarStyle = dark, navigationBarStyle = dark)
        val shared = if (intent.action == Intent.ACTION_SEND && intent.type == "text/plain")
            intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty() else ""
        if (draft.body == null) draft.body = shared
        val book = (application as NotesApp).book
        setContent {
            MaterialTheme(colorScheme = darkColorScheme(primary = Mint, surface = Night, onSurface = Ink)) {
                val current by (application as NotesApp).active.collectAsStateWithLifecycle()
                if (current !== book) {
                    LaunchedEffect(Unit) { finish() }
                    return@MaterialTheme
                }
                Surface(Modifier.fillMaxSize()) { PrivateContent { CaptureForm(book, draft, ::finish) } }
            }
        }
    }
}

@Composable private fun CaptureForm(book: Notebook, draft: CaptureDraft, finish: () -> Unit) {
    val ready by book.ready.collectAsStateWithLifecycle()
    val state by book.state.collectAsStateWithLifecycle()
    val failure by book.diskError.collectAsStateWithLifecycle()
    val vaults = state.rows.values.map { it.current }.filter { it.isVault }
    var selected by rememberSaveable { mutableStateOf("") }
    val vault = vaults.find { it.text("vault") == selected } ?: vaults.firstOrNull()
    var menu by remember { mutableStateOf(false) }
    val id = rememberSaveable { UUID.randomUUID().toString() }
    val body = draft.body.orEmpty()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val focus = remember { FocusRequester() }
    Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding().padding(18.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            TextButton(onClick = finish) { Text("Cancel") }
            Button(enabled = !busy && body.isNotBlank() && vault != null, onClick = {
                val target = vault ?: return@Button
                busy = true
                scope.launch {
                    if (book.capture(target.text("vault"), id, body)) finish()
                    else { error = "Could not save. Check note length and free space."; busy = false }
                }
            }) { Text(if (busy) "Saving…" else "Save note") }
        }
        Text("Quick note", style = MaterialTheme.typography.headlineMedium)
        when {
            !ready -> Text(failure ?: "Opening notes…")
            vault == null -> Text("Pair Nodeira and sync a vault before capturing notes.")
            else -> {
                Box {
                    TextButton(enabled = !busy, onClick = { menu = true }) { Text(vault.text("name") + "  ▾") }
                    DropdownMenu(menu, { menu = false }) {
                        vaults.forEach { item ->
                            DropdownMenuItem(text = { Text(item.text("name")) }, onClick = {
                                selected = item.text("vault"); menu = false
                            })
                        }
                    }
                }
                if (error.isNotBlank()) Text(error, color = Peach)
                OutlinedTextField(body, { draft.body = it }, enabled = !busy,
                    placeholder = { Text("Write a note…") },
                    modifier = Modifier.fillMaxWidth().weight(1f).focusRequester(focus))
                LaunchedEffect(Unit) { focus.requestFocus() }
            }
        }
    }
}
