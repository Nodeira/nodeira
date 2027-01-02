package com.deranjer.nodeira.notes

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.CreateDocument
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

private val actionLabels = mapOf("create" to "Add user", "reset" to "Reset password", "promote" to "Make admin",
    "demote" to "Make member", "settings" to "Server settings", "backup" to "Database backup")

@Composable internal fun Administration(book: Notebook) {
    var data by remember { mutableStateOf<JsonObject?>(null) }
    var reload by remember { mutableIntStateOf(0) }
    var action by remember { mutableStateOf("") }
    var target by remember { mutableStateOf("") }
    var feedback by remember { mutableStateOf("") }
    var failed by remember { mutableStateOf(false) }
    var output by remember { mutableStateOf<Uri?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(reload) {
        try { data=book.api("admin").jsonObject }
        catch(e: CancellationException) { throw e }
        catch(_: Exception) { failed=true }
    }
    if(failed) {
        Text("Check your connection and administrator access.",color=Peach)
        OutlinedButton({ failed=false; reload++ }) { Text("Retry") }
        return
    }
    val info = data ?: run { LinearProgressIndicator(); return }
    val owner=info.text("owner")=="true"
    fun start(name:String,user:String="") {
        feedback=""
        action=name
        target=user
    }
    val picker=rememberLauncherForActivityResult(CreateDocument("application/x-tar")) { uri ->
        if(uri!=null) { output=uri; start("backup") }
    }
    if(feedback.isNotEmpty()) Text(feedback,color=Mint)
    SectionLabel("Server health")
    Column(Modifier.fillMaxWidth().background(Panel,shape).padding(14.dp),verticalArrangement=Arrangement.spacedBy(8.dp)) {
        val size="%.1f MiB".format((info.text("bytes").toLongOrNull() ?: 0L)/1048576.0)
        for((label,value) in listOf("Go service" to info.text("version"),"PostgreSQL" to "Schema "+info.text("schema"),
            "Database" to size,"Desktop" to info.text("desktop"),"Android" to info.text("android"),
            "Sign-in" to if(info.text("oidc")=="true") "Password and SSO" else "Password")) {
            Row { Text(label,Modifier.weight(1f),color=Soft); Text(value.ifBlank { "Unannounced" }) }
        }
    }
    Row(verticalAlignment=Alignment.CenterVertically) {
        Box(Modifier.weight(1f)) { SectionLabel("Users") }
        OutlinedButton({ start("create") }) { Text("Add user") }
    }
    info.items("users").forEach { user ->
        val name=user.text("username")
        val isOwner=user.text("owner")=="true"
        val admin=user.text("admin")=="true"
        Row(Modifier.fillMaxWidth().background(Panel,shape).padding(12.dp),verticalAlignment=Alignment.CenterVertically) {
            Icon(Icons.Outlined.Person,null,tint=Mint)
            Column(Modifier.weight(1f).padding(horizontal=12.dp)) {
                Text(name+if(user.text("current")=="true") " (you)" else "")
                Text(if(isOwner) "Owner" else if(admin) "Administrator" else "Member",color=Soft)
            }
            if(!isOwner && (owner || !admin)) {
                var menu by remember(name) { mutableStateOf(false) }
                Box {
                    Action(Icons.Outlined.MoreVert,"Manage $name") { menu=true }
                    DropdownMenu(menu,{ menu=false }) {
                        for(key in listOfNotNull("reset",if(!owner) null else if(admin) "demote" else "promote"))
                            DropdownMenuItem({ Text(actionLabels.getValue(key)) },{ menu=false; start(key,name) })
                    }
                }
            }
        }
    }
    MenuLine(Icons.Outlined.Settings,"Server settings",if(owner) "ntfy, MCP and native sign-in" else "Only the owner can edit these settings") { start("settings") }
    MenuLine(Icons.Outlined.Storage,"Database backup","Download all accounts as an unencrypted TAR") { picker.launch("nodeira-backup.tar") }

    if(action.isEmpty()) return
    var password by remember { mutableStateOf("") }
    var newPassword by remember { mutableStateOf("") }
    var policy by remember { mutableStateOf(info.obj("policy")) }
    var waiting by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    fun cancel() { if(!waiting) { action=""; output=null } }
    val label=actionLabels.getValue(action)
    val needsNew=action=="create" || action=="reset"
    ManagementPage(label,::cancel) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom=24.dp),verticalArrangement=Arrangement.spacedBy(12.dp)) {
            when(action) {
                "create" -> OutlinedTextField(target,{ target=it },Modifier.fillMaxWidth(),label={ Text("Username") },singleLine=true,enabled=!waiting)
                "settings" -> {
                    OutlinedTextField(policy.text("origin"),{ policy=policy.set("origin",it) },Modifier.fillMaxWidth(),
                        label={ Text("ntfy server") },singleLine=true,enabled=owner && !waiting)
                    Text("Leave blank to disable delivery. Changing the host requires everyone to set up topics again.",color=Soft)
                    Text("Token storage "+if(info.text("tokenStorage")=="true") "enabled" else "unavailable",color=Soft)
                    SettingToggle("Allow MCP via OAuth",policy.text("mcp")=="true",owner && !waiting) { policy=policy.set("mcp",JsonPrimitive(it)) }
                    SettingToggle("Allow new desktop and Android password sign-ins",policy.text("nativeLogin")=="true",owner && !waiting) { policy=policy.set("nativeLogin",JsonPrimitive(it)) }
                }
                "backup" -> Text("This unencrypted archive includes all users, notes, files, history and password verifiers. Store it privately.",color=Peach)
                else -> Text("$label · $target")
            }
            if(action=="promote") Text("Administrators can download every account’s data.",color=Peach)
            if(action!="settings" || owner) {
                @Composable fun secret(title:String,value:String,edit:(String)->Unit) {
                    OutlinedTextField(value,edit,Modifier.fillMaxWidth(),label={ Text(title) },singleLine=true,enabled=!waiting,
                        visualTransformation=PasswordVisualTransformation(),keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Password))
                }
                if(needsNew) secret("New password (15+ characters)",newPassword) { newPassword=it }
                secret("Your current password",password) { password=it }
                if(error.isNotEmpty()) Text(error,color=Peach)
                Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(10.dp,Alignment.End)) {
                    OutlinedButton(::cancel,enabled=!waiting) { Text("Cancel") }
                    Button({
                        waiting=true
                        error=""
                        val confirm=password
                        val replacement=newPassword
                        password=""
                        newPassword=""
                        scope.launch {
                            try {
                                if(action=="backup") {
                                    book.exportAccount(requireNotNull(output),confirm)
                                    feedback="Database backup saved."
                                } else {
                                    book.api("admin",buildJsonObject {
                                        put("action",action); put("password",confirm)
                                        if(action=="settings") put("policy",policy) else put("username",target.trim())
                                        if(needsNew) put("newPassword",replacement)
                                    })
                                    feedback="Changes saved."
                                    reload++
                                }
                                output=null
                                action=""
                            } catch(e:CancellationException) { throw e }
                            catch(_:Exception) {
                                error=if(action=="backup") "Backup failed. Check your password and discard any partial file."
                                    else "Check the values, your current password and permissions."
                            } finally { waiting=false }
                        }
                    },enabled=!waiting && password.isNotBlank() && (!needsNew || (target.isNotBlank() && newPassword.length>=15))
                        && (action!="settings" || policy!=info.obj("policy"))) {
                        Text(if(waiting) "Working…" else if(action=="backup") "Download" else "Save")
                    }
                }
            }
        }
    }
}
