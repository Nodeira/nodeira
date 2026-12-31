package com.deranjer.nodeira.notes

import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import android.os.Bundle
import androidx.activity.compose.*
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts.OpenDocument
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.DriveFileMove
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.*
import androidx.lifecycle.repeatOnLifecycle
import java.time.LocalDate
import kotlinx.coroutines.delay
import kotlinx.serialization.json.*

val Ink = Color(0xFFF3F5F6)
val Soft = Color(0xFFA4AEBC)
val Mint = Color(0xFF78E2C1)
val Night = Color(0xFF11151A)
val Panel = Color(0xFF1B2129)
val Edge = Color(0xFF303841)
val Green = Color(0xFF193B35)
val Peach = Color(0xFFFFC88D)
val Lavender = Color(0xFFB5B6FF)
val shape = RoundedCornerShape(17.dp)

class MainActivity : PrivateActivity() {
    override fun onPause() {
        (application as NotesApp).book.persist()
        super.onPause()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(statusBarStyle = androidx.activity.SystemBarStyle.dark(android.graphics.Color.TRANSPARENT), navigationBarStyle = androidx.activity.SystemBarStyle.dark(android.graphics.Color.TRANSPARENT))
        val app = application as NotesApp
        setContent {
            MaterialTheme(colorScheme = darkColorScheme(primary = Mint, background = Night,
                surface = Panel, onSurface = Ink, onBackground = Ink, onPrimary = Night)) {
                Surface(color = Night, modifier = Modifier.fillMaxSize()) {
                    PrivateContent {
                        val book by app.active.collectAsStateWithLifecycle()
                        key(book) {
                            val ready by book.ready.collectAsStateWithLifecycle()
                            val issue by book.diskError.collectAsStateWithLifecycle()
                            if (!ready && issue == null) CircularProgressIndicator(Modifier.padding(32.dp))
                            else key(book.profile) { App(book) }
                        }
                    }
                }
            }
        }
    }
}

@Composable fun App(book: Notebook) {
    val state by book.state.collectAsStateWithLifecycle()
    val ready by book.ready.collectAsStateWithLifecycle()
    val error by book.error.collectAsStateWithLifecycle()
    val diskError by book.diskError.collectAsStateWithLifecycle()
    val saving by book.saving.collectAsStateWithLifecycle()
    val busy by book.busy.collectAsStateWithLifecycle()
    val chooser = rememberLauncherForActivityResult(OpenDocument()) { it?.let(book::pair) }
    val recoveryPicker = rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.CreateDocument("application/octet-stream")
    ) { it?.let(book::exportRecovery) }
    var explainExport by rememberSaveable { mutableStateOf(false) }
    if (explainExport) AlertDialog(
        onDismissRequest = { explainExport = false },
        title = { Text("Export all vaults?") },
        text = { Text("This unencrypted copy includes current notes, drafts, Trash and cached files. Save only to trusted private storage. Uncached files require the restored server. Keep this phone intact until desktop recovery is verified.") },
        confirmButton = { TextButton({
            explainExport = false
            recoveryPicker.launch("nodeira-${java.time.LocalDate.now()}.nodeira")
        }) { Text("Choose location") } },
        dismissButton = { TextButton({ explainExport = false }) { Text("Cancel") } }
    )
    val recoveryStatus by book.recoveryStatus.collectAsStateWithLifecycle()
    recoveryStatus?.let { status ->
        val done = status.done
        val dismiss = { if (done) book.recoveryStatus.value = null }
        AlertDialog(onDismissRequest = dismiss, title = { Text("Recovery copy") },
            text = { Text(status.message) }, confirmButton = { if (done) TextButton(dismiss) { Text("OK") } })
    }
    val scanner = rememberLauncherForActivityResult(ScanContract()) { it.contents?.let(book::scan) }
    var account by remember { mutableStateOf(false) }
    if (account) AccountDialog(book) { account = false }
    var pairing by rememberSaveable { mutableStateOf(false) }
    val pair = { pairing = true }
    if (pairing) AlertDialog(
        onDismissRequest = { pairing = false },
        title = { Text("Pair this phone") },
        text = { Text("Only use a code or file from your own Nodeira server. A paired server can read your notes.") },
        confirmButton = { TextButton(onClick = {
            pairing = false
            scanner.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                .setPrompt("Scan your one-time Nodeira code").setBeepEnabled(false))
        }) { Text("Scan QR code") } },
        dismissButton = { TextButton(onClick = {
            pairing = false
            chooser.launch(arrayOf("*/*"))
        }) { Text("Import file") } }
    )
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(owner) {
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) { book.refresh(); delay(6500) }
        }
    }
    var collection by rememberSaveable{mutableStateOf("")}
    var selected by rememberSaveable { mutableStateOf("") }
    var opened by rememberSaveable { mutableStateOf("") }
    var draft by remember { mutableStateOf<JsonObject?>(null) }
    val vaults = state.rows.values.map { it.current }.filter { it.isVault }
    val vault = vaults.find { it.text("vault") == selected } ?: vaults.firstOrNull()
    val plugins = remember(vault) { vault?.plugins(book.bundled).orEmpty() }
    var settingsId by rememberSaveable { mutableStateOf("") }
    if (vault != null) plugins[settingsId]?.let { plugin ->
        key(vault.text("vault"), settingsId) {
            PluginSettings(plugin, vault.text("name"), { settingsId = "" }) { original, items ->
                if (book.saveSettings(vault.text("vault"), original, items)) settingsId = ""
            }
        }
    }
    var calendarId by rememberSaveable { mutableStateOf("") }
    val daily = plugins[calendarId]?.takeIf { it.daily }
    var calendar by rememberSaveable { mutableStateOf<LocalDate?>(null) }
    var history by remember(opened) { mutableStateOf(false) }
    val row = state.rows[opened]
    if (history && row != null) HistoryDialog(book, opened, row) { history = false }
    val data = row?.current ?: draft
    var trash by remember { mutableStateOf(false) }
    if (trash && vault != null) TrashDialog(state, vault, book) { trash = false }
    var trail by rememberSaveable { mutableStateOf(arrayListOf<String>()) }
    fun follow(id: String) {
        if (opened in state.rows) trail = ArrayList((trail + opened).takeLast(32))
        draft = null
        opened = id
    }
    fun close() {
        opened = trail.lastOrNull().orEmpty()
        trail = ArrayList(trail.dropLast(1))
        draft = null
        book.retry()
    }
    BackHandler(collection.isNotEmpty() || data != null || (calendar != null && daily != null)) {
        if (data != null) close() else if(calendar!=null)calendar=null else collection=""
    }
    Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
        val issue = diskError ?: error
        if (issue != null) {
            Row(Modifier.fillMaxWidth().background(Color(0xFF412E27)).padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text(issue, Modifier.weight(1f), fontSize = 13.sp, color = Peach)
                TextButton(onClick = if (issue.contains("Sign in")) ({ account = true }) else if (state.server.isEmpty() || issue.contains("Pairing")) pair else book::retry) {
                    Text("Retry")
                }
            }
        }
        if(ready&&vault!=null&&state.server.isNotEmpty())PageTabs(book,state,vault,opened,{opened=it;draft=null;trail=arrayListOf()})
        when {
            !ready -> CircularProgressIndicator(Modifier.padding(32.dp))
            state.server.isEmpty() -> PairScreen(busy, pair) { account = true }
            vault == null -> Column(Modifier.padding(24.dp)) {
                Text("Create a vault on desktop to get started.")
                TextButton(onClick = { account = true }) { Text("Account") }
            }
            data != null && row?.conflict != true && data.hiddenIn(vault.hiddenFolders()) -> {
                Column(Modifier.padding(24.dp)) {
                    Text("This note or its folder is in Trash.")
                    TextButton(onClick = { close(); trash = true }) { Text("View Trash") }
                    TextButton(onClick = ::close) { Text("Back") }
                }
            }
            row?.current?.isAttachment == true -> FileScreen(book, row, ::close, state, ::follow)
            data != null -> Editor(book,state, data, plugins[data.pluginId], row, saving, issue != null, ::close, { settingsId = data.pluginId }, { history = true }, { book.trash(opened, true); close() }, book::edit, ::follow) {
                book.resolve(opened, it)
            }
            calendar != null && daily != null -> PluginCalendar(daily, state, vault, requireNotNull(calendar),
                settings = { settingsId = daily.id }, select = { calendar = it }, back = { calendar = null },
                open = { day ->
                    calendar = day
                    opened = book.openPlugin(vault.text("vault"), daily, day)
                })
            collection.isNotEmpty()->CollectionScreen(collection,book,state,vault,{key->
                state.rows[key]?.let{selected=it.current.text("vault");opened=key}
            }){collection=""}
            else -> Library(book, state, vaults, vault, busy, issue != null, showCollection={collection=it}, accountLogin = { account = true }, pair = pair, retry = book::retry,
                exportRecovery = { explainExport = true }, showTrash = { trash = true }, trashFolder = { book.folderTrash(vault.text("vault"), it, true) },
                onVault = { selected = it; calendar = null },
                plugins = plugins,
                onSettings = { settingsId = it.id },
                onPlugin = { opened = book.openPlugin(vault.text("vault"), it, LocalDate.now()) },
                onCalendar = { calendarId = it.id; calendar = LocalDate.now() },
                onOpen = { opened = it },
                onCreate = { folder, canvas ->
                    val new = if (canvas) canvasPage(vault.text("vault"), folder) else note(vault.text("vault"), folder)
                    draft = new
                    opened = new.page.text("id")
                })
        }
    }
}

@Composable fun Brand() {
    Canvas(Modifier.size(27.dp)) {
        val s = size.width
        drawPath(Path().apply {
            moveTo(s*.13f, s*.9f); lineTo(s*.13f, s*.1f)
            lineTo(s*.87f, s*.9f); lineTo(s*.87f, s*.1f)
        }, Mint, style = androidx.compose.ui.graphics.drawscope.Stroke(s*.14f,
            cap = StrokeCap.Round, join = StrokeJoin.Round))
    }
}

@Composable fun PairScreen(busy: Boolean, pair: () -> Unit, signIn: () -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(26.dp),
        verticalArrangement = Arrangement.Center) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Brand()
            Text("Nodeira", Modifier.padding(start = 10.dp), fontWeight = FontWeight.Bold, fontSize = 21.sp)
        }
        Spacer(Modifier.height(42.dp))
        Text("Your notes,\non the go.", fontSize = 43.sp, lineHeight = 48.sp, letterSpacing = (-1.5).sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(16.dp))
        Text("Connect to your server to open your vaults. You can keep writing offline after the first sync.", color = Soft, lineHeight = 24.sp)
        Spacer(Modifier.height(28.dp))
        Button(onClick = signIn, enabled = !busy, modifier = Modifier.fillMaxWidth().height(56.dp), shape = shape) {
            Text("Sign in", fontSize = 16.sp)
        }
        Spacer(Modifier.height(12.dp))
        OutlinedButton(onClick = pair, enabled = !busy, modifier = Modifier.fillMaxWidth().height(56.dp), shape = shape) {
            Text(if (busy) "Connecting…" else "Pair this phone", fontSize = 16.sp)
        }
    }
}

@Composable fun Action(icon: ImageVector, label: String, tint: Color = Soft, onClick: () -> Unit) {
    IconButton(onClick) { Icon(icon, label, tint = tint) }
}

@Composable fun Library(
    book: Notebook, state: Replica, vaults: List<JsonObject>, vault: JsonObject, busy: Boolean, offline: Boolean,
    exportRecovery: () -> Unit, showTrash: () -> Unit, trashFolder: (String) -> Unit, showCollection:(String)->Unit, accountLogin: () -> Unit, pair: () -> Unit, retry: () -> Unit, onVault: (String) -> Unit,
    plugins: Map<String, PagePlugin>, onPlugin: (PagePlugin) -> Unit,
    onSettings: (PagePlugin) -> Unit, onCalendar: (PagePlugin) -> Unit, onOpen: (String) -> Unit, onCreate: (String?, Boolean) -> Unit
) {
    var menu by remember { mutableStateOf(false) }
    val id = vault.text("vault")
    var query by rememberSaveable(id) { mutableStateOf("") }
    var folder by rememberSaveable(id) { mutableStateOf<String?>(null) }
    var pins by rememberSaveable(id) { mutableStateOf(false) }
    var files by rememberSaveable(id) { mutableStateOf(false) }
    val hidden = remember(vault) { vault.hiddenFolders() }
    val folders = remember(vault) { vault.explorerFolders() }
    LaunchedEffect(hidden, folder) { if (folder in hidden) folder = null }
    var manage by rememberSaveable(id) { mutableStateOf(false) }
    val owner = state.rows.getValue(id)
    if (manage) FolderManager(book, owner, folder, { manage = false }) {
        folder = it
        pins = false
        query = ""
        manage = false
    }
    var moving by remember(id) { mutableStateOf<JsonObject?>(null) }
    var moveFailed by remember { mutableStateOf(false) }
    moving?.let { item ->
        val from = item.obj("entry").text("folder")
        Destination(vault, null, from, { moving = null }) { target ->
            if (from != target) moveFailed = !book.organize { it.moveEntry(item.page.text("id"), from, target) }
            moving = null
        }
    }
    if (moveFailed) AlertDialog(onDismissRequest = { moveFailed = false }, text = { Text("This item changed. Select it again to move it.") },
        confirmButton = { TextButton(onClick = { moveFailed = false }) { Text("OK") } })
    var kind by rememberSaveable(id){mutableStateOf("All")}
    val notes = remember(state, id, folder, pins, query, files,kind) {
        state.rows.values.filter { row ->
            val item = row.current
            (row.conflict||!item.isTaskPage&&!item.quick(vault))&&
            (if (files) item.isAttachment && (kind=="All"||item.attachment.text("kind")==kind) else item.isNote && (kind=="All"||kind=="Canvas"&&item.isCanvasPage||kind=="Plugin"&&item.pluginId.isNotEmpty()||kind=="Note"&&!item.isCanvasPage&&item.pluginId.isEmpty())) && item.text("vault") == id && (row.conflict || !item.hiddenIn(hidden)) && (!pins || item.pin) &&
                (folder == null || item.obj("entry").text("folder") == folder) &&
                (query.isBlank() || item.page.text("title").contains(query, true) ||
                    (plugins[item.pluginId]?.summary(item)?.contains(query, true) == true) ||
                    item.blocks.any { it.words.contains(query, true) })
        }.sortedWith(
            if (query.isBlank() && !pins) explorerOrder(folders)
            else compareByDescending<Row> { it.conflict }.thenByDescending { it.dirty }
                .thenByDescending { it.current.pin }.thenByDescending { it.rev }
        )
    }
    Box(Modifier.fillMaxSize()) {
        Column(Modifier.padding(horizontal = 20.dp)) {
            Row(Modifier.fillMaxWidth().height(64.dp), verticalAlignment = Alignment.CenterVertically) {
                Brand()
                Box(Modifier.weight(1f)) {
                    Row(Modifier.clickable { menu = true }.padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(vault.text("name"), Modifier.weight(1f, false), maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.SemiBold, fontSize = 17.sp)
                        Icon(Icons.Outlined.KeyboardArrowDown, "Switch vault", tint = Soft)
                    }
                    DropdownMenu(menu, { menu = false }) {
                        vaults.forEach { v ->
                            DropdownMenuItem(text = { Text(v.text("name")) }, onClick = { onVault(v.text("vault")); menu = false },
                                leadingIcon = { Icon(Icons.Outlined.Folder, null, tint = if (v == vault) Mint else Soft) })
                        }
                        HorizontalDivider()
                        DropdownMenuItem(text = { Text("Trash") }, onClick = { menu = false; showTrash() })
                        folder?.let { selectedFolder ->
                            DropdownMenuItem(text = { Text("Move selected folder to Trash") }, onClick = {
                                menu = false; trashFolder(selectedFolder); folder = null
                            })
                        }
                        val privacy = LocalAppLock.current
                        if (privacy.lockEnabled) DropdownMenuItem(text = { Text("Lock now") },
                            onClick = { menu = false; privacy.lockNow() })
                        DropdownMenuItem(text = { Text(if (privacy.lockEnabled) "Disable app lock" else "Enable app lock") },
                            onClick = { menu = false; privacy.changeLock() })
                        DropdownMenuItem(text = { Text("Export recovery copy") }, onClick = { menu = false; exportRecovery() })
                        DropdownMenuItem(text = { Text("Account") }, onClick = { menu = false; accountLogin() })
                        DropdownMenuItem(text = { Text("Pair this device again") }, onClick = { menu = false; pair() })
                    }
                }
                val waiting = state.rows.values.any { it.dirty && !it.conflict }
                val label = when { offline -> "Offline"; busy -> "Syncing"; waiting -> "Pending"; else -> "Synced" }
                TextButton(onClick = retry) {
                    Icon(if (offline) Icons.Outlined.CloudOff else if (busy || waiting) Icons.Outlined.Sync else Icons.Outlined.CloudDone, "Sync now", Modifier.size(18.dp))
                    Text(label, Modifier.padding(start = 6.dp), fontSize = 13.sp)
                }
            }
            Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(6.dp)){
                listOf("Quick Notes","Tasks","Reminders").forEach{OutlinedButton({showCollection(it)}){Text(it)}}
            }
            val release by book.releaseCode.collectAsStateWithLifecycle()
            val dismissed by book.dismissedRelease.collectAsStateWithLifecycle()
            release?.takeUnless { it == dismissed }?.let { code ->
                Row(Modifier.fillMaxWidth().background(Panel, RoundedCornerShape(12.dp)).padding(start = 12.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Update available · build $code", color = Mint, fontSize = 14.sp)
                        Text("Sync before installing the signed APK.", color = Soft, fontSize = 12.sp)
                    }
                    TextButton(onClick = { book.dismissedRelease.value = code }) { Text("Later") }
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(if (files) "Files" else "Notes", fontWeight = FontWeight.Bold, fontSize = 36.sp, letterSpacing = (-1).sp)
                Text(notes.size.toString(), Modifier.padding(start = 12.dp).background(Panel, CircleShape)
                    .padding(horizontal = 10.dp, vertical = 4.dp), color = Soft, fontSize = 14.sp)
                Spacer(Modifier.weight(1f))
                plugins[JOURNAL]?.takeIf { !files && it.daily }?.let { journal ->
                    Row(Modifier.clip(CircleShape).background(Lavender.copy(alpha = .12f)),
                    verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = { onPlugin(journal) }, contentPadding = PaddingValues(horizontal = 13.dp)) {
                        Text("Today’s journal", color = Lavender)
                    }
                    VerticalDivider(Modifier.height(20.dp), color = Lavender.copy(alpha = .3f))
                    Action(Icons.Outlined.CalendarMonth, "Journal calendar", Lavender) { onCalendar(journal) }
                    }
                }
            }
            if (!files) plugins.values.filter { it.reviewSettings }.forEach { plugin ->
                TextButton({ onSettings(plugin) }) { Text("Review ${plugin.name} settings", color = Peach) }
            }
            val extra = plugins.values.filterNot { it.id == JOURNAL && it.daily }
            if (!files && extra.isNotEmpty()) {
                Row(Modifier.horizontalScroll(rememberScrollState()).padding(top = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    extra.forEach { plugin ->
                        Row(Modifier.clip(CircleShape).background(Panel), verticalAlignment = Alignment.CenterVertically) {
                            TextButton(onClick = { onPlugin(plugin) }) {
                                Icon(if (plugin.daily) Icons.Outlined.Today else Icons.Outlined.Add,
                                    null, Modifier.size(18.dp), tint = Lavender)
                                Text(plugin.name, Modifier.padding(start = 6.dp), color = Lavender)
                            }
                            if (plugin.daily) {
                                VerticalDivider(Modifier.height(20.dp), color = Edge)
                                Action(Icons.Outlined.CalendarMonth, "${plugin.name} calendar", Lavender) { onCalendar(plugin) }
                            }
                            if (plugin.choices.isNotEmpty()) {
                                Action(Icons.Outlined.Settings, "${plugin.name} settings", Lavender) { onSettings(plugin) }
                            }
                        }
                    }
                }
            }
            Spacer(Modifier.height(18.dp))
            Row(Modifier.fillMaxWidth().background(Panel, shape).padding(horizontal = 14.dp).height(52.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.Search, null, tint = Soft)
                BasicTextField(query, { query = it }, Modifier.weight(1f).padding(start = 10.dp),
                    textStyle = TextStyle(color = Ink, fontSize = 16.sp), singleLine = true, cursorBrush = SolidColor(Mint),
                    decorationBox = { field -> Box { if (query.isEmpty()) Text(if (files) "Search files" else "Search this vault", color = Soft); field() } })
                if (query.isNotEmpty()) Action(Icons.Outlined.Close, "Clear") { query = "" }
            }
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(vertical = 14.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Filter(if (owner.conflict) "Review folders" else "Folders", owner.conflict, Icons.Outlined.FolderOpen) { manage = true }
                Filter("All notes", !files && !pins && folder == null) { kind="All"; files = false; pins = false; folder = null }
                Filter("Files", files, Icons.Outlined.AttachFile) { files = !files; kind="All"; pins = false }
                Filter("Pinned", pins, Icons.Outlined.PushPin) { kind="All"; files = false; pins = true; folder = null }
                folders.filterNot{it.text("id")==vault.inbox()&&state.rows.values.none{r->r.current.obj("entry").text("folder")==vault.inbox()&&!r.current.quick(vault)}}.forEach { f ->
                    Filter(f.text("name"), folder == f.text("id"), Icons.Outlined.Folder) { folder = f.text("id").takeUnless { it == folder }; pins = false }
                }
            }
            Options(if(files)listOf("All")+state.rows.values.map{it.current}.filter{it.text("vault")==id&&it.isAttachment}.map{it.attachment.text("kind")}.distinct() else listOf("All","Note","Canvas","Plugin"),kind){kind=it}
            if (notes.isEmpty()) Text(if (query.isNotBlank()) "No matches" else if (files) "No files here yet" else "No notes here yet", Modifier.padding(vertical = 28.dp), color = Soft)
            key(id, pins, folder, query, files) {
                LazyColumn(contentPadding = PaddingValues(bottom = 108.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    items(notes, key = { it.current.page.text("id") }) { row ->
                        val data = row.current
                        val name = folders.find { it.text("id") == data.obj("entry").text("folder") }?.text("name")
                        QuickActions(row, book, { moving = data }) {
                            CardRow(row, plugins[data.pluginId], name ?: vault.text("name"), { moving = data }) {
                                onOpen(data.page.text("id"))
                            }
                        }
                    }
                }
            }
        }
        Row(Modifier.align(Alignment.BottomEnd).padding(20.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            ImportMenu(book, id, folder) { files = true; pins = false; query = "" }
            FloatingActionButton(onClick = { onCreate(folder, true) }, containerColor = Panel, contentColor = Mint) {
                Icon(Icons.Outlined.Gesture, "New canvas")
            }
            ExtendedFloatingActionButton(onClick = { onCreate(folder, false) },
            containerColor = Mint, contentColor = Night,
            icon = { Icon(Icons.Outlined.Add, "New note") }, text = { Text("New note", fontWeight = FontWeight.SemiBold) })
        }
    }
}

@Composable fun Filter(label: String, selected: Boolean, icon: ImageVector? = null, click: () -> Unit) {
    Row(Modifier.clip(CircleShape).background(if (selected) Green else Night)
        .border(1.dp, if (selected) Green else Edge, CircleShape).clickable(onClick = click)
        .padding(horizontal = 15.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        val color = if (selected) Mint else Soft
        if (icon != null) Icon(icon, null, Modifier.padding(end = 6.dp).size(16.dp), tint = color)
        Text(label, color = color, fontSize = 14.sp)
    }
}

@Composable fun CardRow(row: Row, plugin: PagePlugin?, folder: String, move: () -> Unit, click: () -> Unit) {
    val data = row.current
    val tasks = data.blocks.filter { it.text("kind") == "core.check" }
    val daily = plugin?.daily == true
    val summary = plugin?.summary(data).orEmpty()
    val tint = when { daily -> Lavender; tasks.isNotEmpty() -> Peach; else -> Mint }
    val preview = if (data.isAttachment) data.attachment.text("kind") else data.blocks.map { it.words }.filter { it.isNotBlank() }.joinToString("  ").trim()
    Column(Modifier.fillMaxWidth().clip(shape).background(Panel).clickable(onClick = click).padding(17.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(when { data.isCanvasPage -> Icons.Outlined.Gesture; daily -> Icons.Outlined.CalendarToday; tasks.isNotEmpty() -> Icons.Outlined.Checklist; else -> Icons.Outlined.Description },
                null, Modifier.size(17.dp), tint = tint)
            Text(folder, Modifier.padding(start = 7.dp).weight(1f), color = tint, fontSize = 13.sp, maxLines = 1)
            if (row.conflict) Text("Review edits", color = Peach)
            else if (row.dirty) Icon(Icons.Outlined.CloudUpload, "Pending", Modifier.size(18.dp), tint = Soft)
            if (data.pin) Icon(Icons.Outlined.PushPin, "Pinned", Modifier.size(18.dp), tint = Mint)
            if (!row.conflict) Action(Icons.AutoMirrored.Outlined.DriveFileMove, "Move " + data.page.text("title"), Soft, move)
        }
        Spacer(Modifier.height(9.dp))
        val title = data.page.text("title")
        Text(title.ifBlank { preview.ifBlank { if (data.isCanvasPage) "Untitled canvas" else "Untitled" } }, fontSize = 19.sp, maxLines = 1, fontWeight = FontWeight.SemiBold, overflow = TextOverflow.Ellipsis)
        if (summary.isNotEmpty()) Text(summary,
            Modifier.padding(top = 5.dp), color = Lavender, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (title.isNotBlank() && preview.isNotEmpty()) Text(preview, Modifier.padding(top = 5.dp),
            color = Soft, maxLines = 2, fontSize = 15.sp, lineHeight = 21.sp, overflow = TextOverflow.Ellipsis)
        if (tasks.isNotEmpty()) Text("${tasks.count { it.obj("props").text("checked") == "true" }} of ${tasks.size} complete",
            Modifier.padding(top = 9.dp), color = Peach, fontSize = 13.sp)
    }
}
