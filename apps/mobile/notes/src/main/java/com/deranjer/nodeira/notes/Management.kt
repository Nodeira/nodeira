package com.deranjer.nodeira.notes

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.OpenDocument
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
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.*
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import java.util.UUID

@Composable internal fun ManagementPage(title: String, close: () -> Unit,
    actions: @Composable RowScope.() -> Unit = {}, content: @Composable ColumnScope.() -> Unit) {
    val root = LocalView.current.rootView
    val bars = ViewCompat.getRootWindowInsets(root)?.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
    val available = (root.height - (bars?.top ?: 0) - (bars?.bottom ?: 0)) / LocalDensity.current.density
    Dialog(close, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxWidth().height(available.dp), color = Night, contentColor = Ink) {
            Column(Modifier.imePadding().padding(horizontal = 16.dp)) {
                Row(Modifier.heightIn(min = 68.dp), verticalAlignment = Alignment.CenterVertically) {
                    Action(Icons.AutoMirrored.Outlined.ArrowBack, "Back", Ink, close)
                    Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                    actions()
                }
                HorizontalDivider(color = Edge)
                Spacer(Modifier.height(14.dp))
                content()
            }
        }
    }
}

@Composable internal fun MenuLine(icon: ImageVector, label: String, detail: String = "", click: () -> Unit) {
    Row(Modifier.fillMaxWidth().background(Panel,shape).clickable(onClick = click).padding(14.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Icon(icon,null,tint = Mint)
        Column(Modifier.weight(1f)) {
            Text(label,style = MaterialTheme.typography.titleMedium)
            if (detail.isNotEmpty()) Text(detail,color = Soft,style = MaterialTheme.typography.bodySmall)
        }
        Icon(Icons.Outlined.ChevronRight,null,tint = Soft)
    }
}

@Composable internal fun EditVault(book: Notebook, original: JsonObject?, close: () -> Unit, select: (String) -> Unit) {
    val id = rememberSaveable { original?.text("vault") ?: UUID.randomUUID().toString() }
    var name by rememberSaveable { mutableStateOf(original?.text("name").orEmpty()) }
    var icon by rememberSaveable { mutableStateOf(original?.text("icon").orEmpty().ifEmpty { "folder" }) }
    var search by rememberSaveable { mutableStateOf("") }
    var error by remember { mutableStateOf(false) }
    ManagementPage(if (original == null) "New vault" else "Edit vault", close, {
        Button({
            error = !book.organize { it.saveVault(id,original,name,icon) }
            if (!error) { close(); select(id) }
        },enabled = name.isNotBlank() && (original == null || name.trim()!=original.text("name") || icon!=original.text("icon"))) { Text("Save") }
    }) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Icon(vaultGlyphs[icon] ?: Icons.Outlined.Folder,null,Modifier.size(56.dp).background(Green,shape).padding(13.dp),tint=Mint)
            OutlinedTextField(name,{ if (it.length<=120) name=it },Modifier.weight(1f),label={ Text("Vault name") }, singleLine=true, shape=shape)
        }
        if (error) Text("Check the name or reopen this vault to review newer changes.",color=Peach)
        Spacer(Modifier.height(20.dp))
        SectionLabel("Vault icon")
        OutlinedTextField(search,{ search=it },Modifier.fillMaxWidth(),placeholder={ Text("Find an icon") },
            leadingIcon={ Icon(Icons.Outlined.Search,null) },shape=shape,singleLine=true)
        Spacer(Modifier.height(12.dp))
        val matches = vaultGlyphs.keys.filter { it.contains(search.trim(),true) }
        if (matches.isEmpty()) Text("No matching icons",color=Soft)
        BoxWithConstraints(Modifier.weight(1f)) {
            val columns = (maxWidth / 52.dp).toInt().coerceAtLeast(1)
            Column(Modifier.verticalScroll(rememberScrollState())) {
                matches.chunked(columns).forEach { group ->
                    Row(Modifier.fillMaxWidth()) {
                        group.forEach { key ->
                            IconToggleButton(icon==key,{ icon=key },Modifier.width(this@BoxWithConstraints.maxWidth/columns).height(54.dp).padding(3.dp)
                                .background(if(icon==key) Green else Panel,shape)) {
                                Icon(vaultGlyphs.getValue(key),key,tint=if(icon==key) Mint else Ink)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable internal fun PluginManager(book: Notebook, vault: JsonObject, close: () -> Unit, configure: (PagePlugin) -> Unit) {
    val catalog = remember(vault) { vault.catalog(book.journal) }
    val installed = remember(vault) { vault.set("disabledPlugins",JsonArray(emptyList())).plugins(book.bundled) }
    val scope = rememberCoroutineScope()
    val resolver = LocalContext.current.contentResolver
    var message by remember { mutableStateOf("") }
    fun change(id: String, manifest: JsonObject? = null) {
        message = when {
            manifest != null && id in catalog -> "Already installed in this vault."
            book.organize { it.updatePlugins(vault,book.journal,id,manifest) } -> ""
            else -> "Check the manifest and resolve any vault changes before trying again."
        }
    }
    val picker = rememberLauncherForActivityResult(OpenDocument()) { uri ->
        if (uri != null) scope.launch {
            try {
                val manifest = withContext(Dispatchers.IO) {
                    requireNotNull(resolver.openInputStream(uri)).buffered().use { input ->
                        val bytes = ByteArray(65537)
                        var count = 0
                        while (count < bytes.size) {
                            val read = input.read(bytes,count,bytes.size-count)
                            if (read <= 0) break
                            count += read
                        }
                        require(count <= 65536)
                        Json.parseToJsonElement(bytes.decodeToString(0,count,throwOnInvalidSequence=true)).jsonObject
                    }
                }
                change(manifest.text("id"),manifest)
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { message = "Choose a valid JSON manifest up to 64 KiB." }
        }
    }
    ManagementPage("Plugins",close) {
        Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(12.dp)) {
            Text("Changes sync across devices in " + vault.text("name") + ".",color=Soft)
            SectionLabel("Installed")
            for ((id,_) in catalog) {
                val plugin = installed[id]
                val enabled = id !in vault.disabledIds
                Column(Modifier.fillMaxWidth().background(Panel,shape).padding(14.dp)) {
                    Row(verticalAlignment=Alignment.CenterVertically) {
                        Icon(vaultGlyphs[plugin?.icon] ?: Icons.Outlined.Extension,null,tint=Mint)
                        Column(Modifier.weight(1f).padding(horizontal=12.dp)) {
                            Text(plugin?.name ?: id,style=MaterialTheme.typography.titleMedium)
                            Text(when { plugin==null -> "Unsupported manifest"; !enabled -> "Disabled"; plugin.daily -> "Daily entry"; else -> "Page plugin" },
                                color=Soft,style=MaterialTheme.typography.bodySmall)
                        }
                        Switch(enabled,{ change(id) },enabled=plugin!=null)
                    }
                    if (plugin!=null && plugin.choices.isNotEmpty()) OutlinedButton({ configure(plugin) }) {
                        Icon(Icons.Outlined.Tune,null,Modifier.size(18.dp))
                        Text("Settings",Modifier.padding(start=8.dp))
                    }
                }
            }
            SectionLabel("Add a plugin")
            for ((id,manifest) in book.manifests) if (id !in catalog)
                MenuLine(Icons.Outlined.Add,manifest.text("name"),"Install in this vault") { change(id,manifest) }
            MenuLine(Icons.Outlined.FileOpen,"Install from JSON","Declarative manifests up to 64 KiB") { picker.launch(arrayOf("application/json","text/plain","application/octet-stream")) }
            if (message.isNotEmpty()) Text(message,color=Peach)
            Text("Disabling a plugin keeps its entries and settings.",color=Soft)
            Spacer(Modifier.height(20.dp))
        }
    }
}

internal val vaultGlyphs = linkedMapOf(
    "folder" to Icons.Outlined.Folder,
    "home" to Icons.Outlined.Home,
    "flag" to Icons.Outlined.Flag,
    "code" to Icons.Outlined.Code,
    "calendar" to Icons.Outlined.CalendarMonth,
    "star" to Icons.Outlined.Star,
    "image" to Icons.Outlined.Image,
    "layers" to Icons.Outlined.Layers,
    "list" to Icons.Outlined.FormatListBulleted,
    "pin" to Icons.Outlined.PushPin,
    "success" to Icons.Outlined.CheckCircle,
    "file" to Icons.Outlined.Description,
    "book" to Icons.Outlined.Book,
    "notebook" to Icons.Outlined.MenuBook,
    "library" to Icons.Outlined.LocalLibrary,
    "school" to Icons.Outlined.School,
    "pencil" to Icons.Outlined.Edit,
    "pen" to Icons.Outlined.Draw,
    "note" to Icons.Outlined.StickyNote2,
    "bookmark" to Icons.Outlined.Bookmark,
    "tag" to Icons.Outlined.LocalOffer,
    "archive" to Icons.Outlined.Archive,
    "box" to Icons.Outlined.Inventory2,
    "work" to Icons.Outlined.Work,
    "building" to Icons.Outlined.Apartment,
    "business" to Icons.Outlined.Business,
    "team" to Icons.Outlined.Groups,
    "user" to Icons.Outlined.Person,
    "messages" to Icons.Outlined.Forum,
    "mail" to Icons.Outlined.Email,
    "inbox" to Icons.Outlined.Inbox,
    "send" to Icons.Outlined.Send,
    "world" to Icons.Outlined.Public,
    "map" to Icons.Outlined.Map,
    "compass" to Icons.Outlined.Explore,
    "travel" to Icons.Outlined.Flight,
    "car" to Icons.Outlined.DirectionsCar,
    "bike" to Icons.Outlined.PedalBike,
    "coffee" to Icons.Outlined.Coffee,
    "food" to Icons.Outlined.Restaurant,
    "heart" to Icons.Outlined.Favorite,
    "health" to Icons.Outlined.HealthAndSafety,
    "fitness" to Icons.Outlined.FitnessCenter,
    "run" to Icons.Outlined.DirectionsRun,
    "leaf" to Icons.Outlined.Eco,
    "garden" to Icons.Outlined.Yard,
    "sun" to Icons.Outlined.LightMode,
    "moon" to Icons.Outlined.DarkMode,
    "music" to Icons.Outlined.MusicNote,
    "headphones" to Icons.Outlined.Headphones,
    "camera" to Icons.Outlined.CameraAlt,
    "movie" to Icons.Outlined.Movie,
    "palette" to Icons.Outlined.Palette,
    "brush" to Icons.Outlined.Brush,
    "game" to Icons.Outlined.SportsEsports,
    "puzzle" to Icons.Outlined.Extension,
    "light" to Icons.Outlined.Lightbulb,
    "bolt" to Icons.Outlined.Bolt,
    "rocket" to Icons.Outlined.RocketLaunch,
    "target" to Icons.Outlined.TrackChanges,
    "tasks" to Icons.Outlined.TaskAlt,
    "clock" to Icons.Outlined.Schedule,
    "alarm" to Icons.Outlined.Alarm,
    "chart" to Icons.Outlined.BarChart,
    "wallet" to Icons.Outlined.AccountBalanceWallet,
    "money" to Icons.Outlined.Payments,
    "gift" to Icons.Outlined.CardGiftcard,
    "cart" to Icons.Outlined.ShoppingCart,
    "lock" to Icons.Outlined.Lock,
    "key" to Icons.Outlined.Key,
    "shield" to Icons.Outlined.Shield,
    "cloud" to Icons.Outlined.Cloud,
    "database" to Icons.Outlined.Storage,
    "terminal" to Icons.Outlined.Terminal,
    "laptop" to Icons.Outlined.Laptop,
    "server" to Icons.Outlined.Dns,
    "cpu" to Icons.Outlined.Memory,
    "flask" to Icons.Outlined.Science,
    "atom" to Icons.Outlined.Hub,
    "tools" to Icons.Outlined.Build,
    "hammer" to Icons.Outlined.Gavel,
    "git" to Icons.Outlined.AccountTree,
    "bug" to Icons.Outlined.BugReport,
    "robot" to Icons.Outlined.SmartToy,
)
