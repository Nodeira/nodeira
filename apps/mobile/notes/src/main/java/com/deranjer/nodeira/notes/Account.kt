package com.deranjer.nodeira.notes

import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.CreateDocument
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

internal class AccountLogin(raw: String, builder: OkHttpClient.Builder = OkHttpClient.Builder()) {
    val origin = raw.trim().toHttpUrl().also {
        require(it.isHttps && it.encodedPath == "/" && it.query == null && it.fragment == null)
        require(it.username.isEmpty() && it.password.isEmpty())
    }
    private val client = builder.followRedirects(false).followSslRedirects(false)
        .callTimeout(15, TimeUnit.SECONDS).build()

    suspend fun signIn(username: String, password: String): Device = withContext(Dispatchers.IO) {
        val body = buildJsonObject {
            put("username", username.trim())
            put("password", password)
            put("device", "Android")
        }
        val req = Request.Builder().url(origin.newBuilder().encodedPath("/v3/auth/native").build())
            .post(body.toString().toRequestBody("application/json".toMediaType())).build()
        client.newCall(req).execute().use {
            when (it.code) {
                200 -> {
                    val session = Json.parseToJsonElement(requireNotNull(it.body).string()).jsonObject
                    require(session.text("token").length >= 32 && session.text("server").isNotBlank())
                    Device(origin.toString().removeSuffix("/"), session.text("token"))
                }
                401 -> throw SyncError("Check your username and password.")
                429 -> throw SyncError("Too many attempts. Try again in a minute.")
                404 -> throw SyncError("This server needs an update for direct sign-in.")
                else -> throw SyncError("Sign-in unavailable. Check the server address.")
            }
        }
    }
}

@Composable
internal fun AccountDialog(book: Notebook, recovery: () -> Unit, pair: () -> Unit, close: () -> Unit) {
    val scope = rememberCoroutineScope()
    var address by remember { mutableStateOf(book.accountOrigin()) }
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var error by remember { mutableStateOf("") }
    var waiting by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf("") }
    val picker = rememberLauncherForActivityResult(CreateDocument("application/zip")) { uri ->
        if (uri != null) scope.launch {
            waiting = true
            status = "Exporting synced data…"
            error = ""
            try {
                book.exportAccount(uri)
                status = "Account export saved."
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) {
                status = ""
                error = "Export failed. Discard the partial file and check your connection."
            } finally { waiting = false }
        }
    }
    var page by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf(if(book.connected()) "Account" else "Sign in") }
    fun back() {
        if (waiting) return
        password = ""
        error = ""
        status = ""
        if (page == "Account" || page == "Sign in") close() else page = "Account"
    }
    ManagementPage(page,::back) {
        val scroll = key(page) { rememberScrollState() }
        Column(Modifier.verticalScroll(scroll).fillMaxWidth().padding(bottom=24.dp),verticalArrangement=Arrangement.spacedBy(12.dp)) {
            if (page == "Data & backups") {
                MenuLine(androidx.compose.material.icons.Icons.Outlined.Download,"Export everything","Save synced vaults, files and history as a private ZIP. Sync first to include recent edits.") {
                    if (!waiting) picker.launch("nodeira-account.zip")
                }
                MenuLine(androidx.compose.material.icons.Icons.Outlined.Save,"Export recovery copy","Include local edits from this phone.") { if(!waiting) recovery() }
                if (status.isNotEmpty()) Text(status, color = Mint)
            } else if (page == "Administration") {
                Administration(book)
            } else if (page!="Switch account" && page!="Sign in") {
                AccountServices(book,page,{ page=it },pair) { book.signOut(); close() }
            } else {
                Text("Sign in with your Nodeira server account.",color=Soft)
                OutlinedTextField(address, { address = it }, Modifier.fillMaxWidth(), enabled = !waiting, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                    label = { Text("Server") }, placeholder = { Text("https://notes.example.org") })
                OutlinedTextField(username, { username = it }, Modifier.fillMaxWidth(), enabled = !waiting, singleLine = true,
                    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false),
                    label = { Text("Username") })
                OutlinedTextField(password, { password = it }, Modifier.fillMaxWidth(), enabled = !waiting, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    visualTransformation = PasswordVisualTransformation(), label = { Text("Password") })
                Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(10.dp,androidx.compose.ui.Alignment.End)) {
                    OutlinedButton(::back,enabled=!waiting) { Text("Cancel") }
                    Button(enabled = !waiting && address.isNotBlank() && username.isNotBlank() && password.isNotEmpty(), onClick = {
                        waiting = true
                        error = ""
                        val secret = password
                        password = ""
                        scope.launch {
                            try {
                                val device = AccountLogin(address).signIn(username, secret)
                                book.switchAccount(device)
                                close()
                            } catch (e: CancellationException) { throw e }
                            catch (e: Exception) {
                                error = (e as? SyncError)?.message ?: "Could not connect. Enter an HTTPS server address."
                                waiting = false
                            }
                        }
                    }) { Text(if (waiting) "Working…" else "Sign in") }
                }
            }
            if (error.isNotEmpty()) Text(error, color = Peach)
        }
    }
}
