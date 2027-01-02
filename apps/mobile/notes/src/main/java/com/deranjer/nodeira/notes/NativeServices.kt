package com.deranjer.nodeira.notes

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import java.time.*

import android.graphics.Bitmap
import android.util.Base64
import androidx.compose.ui.platform.LocalContext
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.OpenDocument
import androidx.compose.ui.text.input.PasswordVisualTransformation

@Composable internal fun ReminderEditor(book:Notebook,data:JsonObject,close:()->Unit){
    var issue by remember{mutableStateOf("")}
    var busy by remember{mutableStateOf(false)}
    val scope=rememberCoroutineScope()
    if(busy||issue.isNotEmpty()){
        AlertDialog(onDismissRequest=close,text={Text(issue.ifEmpty{"Saving reminder…"})},confirmButton={TextButton(close){Text("Close")}})
    }else ScheduleDialog("Set reminder",buildJsonObject{},data.displayName.take(100),reminder=true,close=close){value,_->
        busy=true
        scope.launch{
            try{
                book.api("reminders",buildJsonObject{
                    put("action","save")
                    put("reminder",value.set("vault",data.text("vault")).set("page",data.page.text("id")))
                })
                close()
            }catch(_:Exception){issue="Sync this note and try again."}
        }
        false
    }
}

@Composable internal fun Reminders(book:Notebook,id:String,completed:Boolean,all:Boolean,query:String,open:(String)->Unit,
    creating: Boolean, close: () -> Unit, noTasks: Boolean, taskRows: LazyListScope.() -> Unit) {
    val scope=rememberCoroutineScope()
    var rows by remember{mutableStateOf(listOf<JsonObject>())}
    var issue by remember{mutableStateOf("")}
    var editing by remember{mutableStateOf<JsonObject?>(null)}
    fun load(action:String="",r:JsonObject?=null){
        scope.launch{
            issue=""
            try{
                rows=book.api("reminders",r?.let{buildJsonObject{put("action",action);put("reminder",it)}}).jsonArray.map{it.jsonObject}
            }catch(_:Exception){issue="Could not update reminders. Check sync and refresh."}
        }
    }
    LaunchedEffect(id){load()}
    val visible = rows.filter { (all || it.text("vault") == id) &&
        completed == (it.text("completed") == "true") && it.text("label").contains(query, true) }
        .sortedBy { it.text("due") }
    LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp), contentPadding = PaddingValues(bottom = 24.dp)) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                SectionLabel("Note reminders")
                Spacer(Modifier.weight(1f))
                Action(Icons.Outlined.Refresh, "Refresh reminders") { load() }
            }
            if (issue.isNotEmpty()) Text(issue, color = Peach, style = MaterialTheme.typography.bodyMedium)
            else if (visible.isEmpty() && noTasks) EmptyView(Icons.Outlined.NotificationsNone,
                "No reminders here", "Use New to schedule one or add a reminder from a note.")
        }
        items(visible) { r ->
            Column(Modifier.fillMaxWidth().background(Panel, shape).padding(14.dp)) {
                Text(r.text("label"), style = MaterialTheme.typography.titleMedium)
                Text(timeLabel(r.text("due")) + " · " + r.text("frequency"), color = Mint)
                Row(Modifier.horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
                    if (!completed) {
                        OutlinedButton({ load("complete", r) }) { Text("Done") }
                        Spacer(Modifier.width(6.dp))
                        OutlinedButton({ load("snooze", r.set("due", Instant.now().plusSeconds(900).toString())) }) { Text("+15 min") }
                    }
                    if (r.text("page").isNotEmpty()) Action(Icons.Outlined.Description, "Open note") { open(r.text("page")) }
                    Action(Icons.Outlined.Edit, "Edit reminder") { editing = r }
                    Action(Icons.Outlined.DeleteOutline, "Remove reminder") { load("remove", r) }
                }
            }
        }
        taskRows()
    }
    val current = if (creating) buildJsonObject { put("vault", id) } else editing
    current?.let { r ->
        ScheduleDialog("Reminder", r, r.text("label"), reminder = true, close = { editing = null; close() }) { value, _ ->
            load("save", value)
            true
        }
    }
}

@Composable internal fun AccountServices(book:Notebook, page:String, navigate:(String)->Unit, pair:()->Unit, signOut:()->Unit){
    val scope=rememberCoroutineScope()
    val context=LocalContext.current
    var profile by remember{mutableStateOf(buildJsonObject{})}
    var settings by remember{mutableStateOf(buildJsonObject{})}
    var apps by remember{mutableStateOf(listOf<JsonObject>())}
    var error by remember{mutableStateOf("")}
    var supportsToken by remember{mutableStateOf(false)}
    var token by remember{mutableStateOf("")}
    fun run(job:suspend ()->Unit){
        scope.launch {
            error=""
            try { job() }
            catch(e: CancellationException) { throw e }
            catch(_:Exception) { error="Account update failed. Check the server and try again." }
        }
    }
    fun avatar(value:String){
        run{profile=profile.set("avatar",book.api("auth/avatar",buildJsonObject{put("avatar",value)}).jsonObject["avatar"]?:JsonNull)}
    }
    val picker=rememberLauncherForActivityResult(OpenDocument()){uri->
        if(uri!=null)run{
            val picture=withContext(Dispatchers.IO){
                val source=android.graphics.ImageDecoder.createSource(context.contentResolver,uri)
                val bmp=android.graphics.ImageDecoder.decodeBitmap(source){decoder,info,_->
                    decoder.allocator=android.graphics.ImageDecoder.ALLOCATOR_SOFTWARE
                    val size=info.size
                    decoder.setTargetSampleSize((minOf(size.width,size.height)/256).coerceAtLeast(1))
                    require(maxOf(size.width,size.height).toLong()*minOf(size.width,size.height)<=60000000L)
                }
                val side=minOf(bmp.width,bmp.height)
                val crop=Bitmap.createBitmap(bmp,(bmp.width-side)/2,(bmp.height-side)/2,side,side)
                val bytes=java.io.ByteArrayOutputStream()
                Bitmap.createScaledBitmap(crop,256,256,true).compress(Bitmap.CompressFormat.JPEG,90,bytes)
                Base64.encodeToString(bytes.toByteArray(),Base64.NO_WRAP)
            }
            avatar(picture)
        }
    }
    var loaded by remember(page) { mutableStateOf(false) }
    var success by remember(page) { mutableStateOf("") }
    var reload by remember { mutableIntStateOf(0) }
    LaunchedEffect(page,reload) {
        error=""
        token=""
        try {
            when(page) {
                "Account" -> profile=book.api("auth/profile").jsonObject
                "Notifications" -> {
                    val response=book.api("notifications").jsonObject
                    supportsToken=response.text("tokenSupported")=="true"
                    settings=response.obj("settings")
                }
                "Connected apps" -> apps=book.api("connectors").jsonArray.map { it.jsonObject }
            }
            loaded=true
        } catch(e: CancellationException) { throw e }
        catch(_:Exception) { error="Can't load account details. Check your connection." }
    }
    if(error.isNotEmpty()) {
        Text(error,color=Peach)
        OutlinedButton({ reload++ }) { Text("Retry") }
    } else if(!loaded) LinearProgressIndicator(Modifier.fillMaxWidth())
    val origin=book.accountOrigin().trimEnd('/')
    if(page=="Account") {
        val syncing by book.busy.collectAsState()
        val syncError by book.error.collectAsState()
        val diskError by book.diskError.collectAsState()
        val replica by book.state.collectAsState()
        val status = when {
            diskError!=null -> "Storage error"
            syncError!=null || error.isNotEmpty() -> "Offline"
            replica.rows.values.any { it.conflict } -> "Changes need review"
            syncing -> "Syncing…"
            replica.rows.values.any { it.dirty } -> "Pending upload"
            loaded -> "Connected"
            else -> "Connecting…"
        }
        val picture=profile.text("avatar")
        fun choose() = picker.launch(arrayOf("image/jpeg","image/png","image/webp"))
        Column(Modifier.fillMaxWidth().background(Panel,shape).padding(14.dp),verticalArrangement=Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment=Alignment.CenterVertically) {
                AccountButton(profile,::choose)
                Column(Modifier.padding(start=10.dp)) {
                    Text(profile.text("username").ifBlank { "This phone" },style=MaterialTheme.typography.titleLarge)
                    Text(origin,color=Soft,style=MaterialTheme.typography.bodySmall)
                    Text(status,color=if(syncError!=null || diskError!=null || error.isNotEmpty()) Peach else Mint,style=MaterialTheme.typography.bodySmall)
                }
            }
            Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                OutlinedButton(::choose) { Text(if(picture.isEmpty()) "Upload avatar" else "Replace avatar") }
                if(picture.isNotEmpty()) OutlinedButton({ avatar("") }) { Text("Remove") }
            }
        }
        MenuLine(Icons.Outlined.Notifications,"Notifications","ntfy delivery and privacy") { navigate("Notifications") }
        MenuLine(Icons.Outlined.Link,"Connected apps","ChatGPT, Codex and MCP access") { navigate("Connected apps") }
        MenuLine(Icons.Outlined.Archive,"Data & backups","Export notes and recovery copies") { navigate("Data & backups") }
        if(profile.text("admin")=="true") MenuLine(Icons.Outlined.AdminPanelSettings,"Administration","Users, server and database backups") { navigate("Administration") }
        MenuLine(Icons.Outlined.Devices,"Devices & security","App lock, sessions and pairing") { navigate("Devices & security") }
        HorizontalDivider(color=Edge)
        Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
            OutlinedButton({ navigate("Switch account") }) { Text("Switch account") }
            OutlinedButton(signOut) { Text("Sign out",color=Peach) }
        }
    } else if (page=="Devices & security") {
        val privacy=LocalAppLock.current
        val browser=androidx.compose.ui.platform.LocalUriHandler.current
        SectionLabel("This phone")
        MenuLine(Icons.Outlined.Lock,if(privacy.lockEnabled) "Disable app lock" else "Enable app lock") { privacy.changeLock() }
        if(privacy.lockEnabled) OutlinedButton({ privacy.lockNow() }) { Text("Lock now") }
        if(origin.isNotEmpty()) MenuLine(Icons.Outlined.OpenInNew,"Manage sessions on web","Open Account on the web to revoke devices.") {
            runCatching { browser.openUri(origin) }.onFailure { error="No browser available." }
        }
        SectionLabel("Advanced")
        Text("Use a pairing file or QR code only if your server requires it.",color=Soft)
        OutlinedButton(pair) { Text("Pair with a code or file") }
    } else if(page=="Notifications" && loaded) {
        Text(settings.text("origin").ifEmpty { "Ask an administrator to configure ntfy." },color=Soft)
        fun toggle(key:String,value:Boolean) {
            settings=settings.set(key,JsonPrimitive(value))
        }
        SettingToggle("Enable ntfy",settings.text("enabled")=="true") { toggle("enabled",it) }
        OutlinedTextField(settings.text("topic"),{ settings=settings.set("topic",it) },Modifier.fillMaxWidth(),
            label={ Text("Private topic") },shape=shape,singleLine=true)
        if(supportsToken) OutlinedTextField(token,{token=it},Modifier.fillMaxWidth(),label={Text("Publish token (optional)")},
            shape=shape,singleLine=true,visualTransformation=PasswordVisualTransformation())
        if(settings.text("hasToken")=="true") SettingToggle("Clear stored token",settings.text("clear")=="true") { toggle("clear",it) }
        SectionLabel("Priority")
        val levels=listOf("Min","Low","Normal","High","Max")
        Row(horizontalArrangement=Arrangement.spacedBy(5.dp),modifier=Modifier.horizontalScroll(rememberScrollState())) {
            levels.forEachIndexed { index,name ->
                FilterChip(settings.text("priority")==(index+1).toString(),{ settings=settings.set("priority",JsonPrimitive(index+1)) },{ Text(name) })
            }
        }
        SettingToggle("Include reminder title",settings.text("title")=="true") { toggle("title",it) }
        SettingToggle("Include note preview",settings.text("preview")=="true") { toggle("preview",it) }
        val valid = settings.text("origin").isNotBlank() && settings.text("topic").matches(validKey)
        if (!valid && settings.text("origin").isNotBlank()) Text("Use 1–64 letters, digits, underscores or hyphens.",color=Soft)
        var saving by remember { mutableStateOf(false) }
        Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(10.dp,Alignment.End)) {
            for(test in listOf(true,false)) {
                val send = {
                    saving=true
                    success=""
                    run {
                        try {
                            val result=book.api("notifications",settings.set("token",token).set("test",JsonPrimitive(test)))
                            if(!test) { settings=result.jsonObject.obj("settings"); token="" }
                            success=if(test) "Test sent" else "Saved"
                        } finally { saving=false }
                    }
                }
                if(test) OutlinedButton(send,enabled=valid && !saving) { Text("Send test") }
                else Button(send,enabled=valid && !saving) { Text("Save") }
            }
        }
        if(success.isNotEmpty()) Text(success,color=Mint)
    } else if(page=="Connected apps") {
        val url="$origin/mcp"
        SectionLabel("ChatGPT · OAuth")
        CopyValue(url)
        Text("Add the server URL in ChatGPT and approve access to selected vaults in your browser.",color=Soft)
        SectionLabel("Codex")
        CopyValue("codex mcp add nodeira --url $url --oauth-client-id nodeira-codex")
        CopyValue("codex mcp login nodeira")
        SectionLabel("Authorized apps")
        if(loaded && apps.isEmpty()) Text("No connected apps.",color=Soft)
        apps.forEach { app ->
            Text((if(app.text("client")=="nodeira-codex") "Codex" else "ChatGPT")+if(app.text("write")=="true") " · Edit" else " · Read only")
            val vaults=(app["vaults"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.content }.map { id ->
                book.state.value.rows[id]?.current?.text("name") ?: id
            }
            if(vaults.isNotEmpty()) Text(vaults.joinToString(),color=Soft)
            if(app.text("created").isNotEmpty()) Text("Connected "+app.text("created").take(10),color=Soft)
            app.items("recent").forEach { Text(it.text("tool")+" · "+it.text("at"),color=Soft) }
            OutlinedButton({ run {
                book.api("connectors",buildJsonObject { put("action","revoke"); put("id",app.text("id")) })
                apps=apps-app
            } }) { Text("Revoke access",color=Peach) }
        }
    }
}

@Composable internal fun SettingToggle(label:String, checked:Boolean, enabled:Boolean=true, change:(Boolean)->Unit) {
    Row(Modifier.fillMaxWidth().background(Panel,shape).clickable(enabled=enabled) { change(!checked) }.padding(horizontal=12.dp),
        verticalAlignment=Alignment.CenterVertically) {
        Text(label,Modifier.weight(1f).padding(end=12.dp))
        Switch(checked,change,enabled=enabled)
    }
}

@Composable private fun CopyValue(value:String) {
    val clipboard=androidx.compose.ui.platform.LocalClipboardManager.current
    Row(Modifier.fillMaxWidth().background(Panel,shape).padding(start=12.dp),verticalAlignment=Alignment.CenterVertically) {
        Text(value,Modifier.weight(1f).padding(vertical=12.dp),style=MaterialTheme.typography.bodyMedium)
        Action(Icons.Outlined.ContentCopy,"Copy",Mint) { clipboard.setText(androidx.compose.ui.text.AnnotatedString(value)) }
    }
}
