package com.deranjer.nodeira.notes

import androidx.compose.foundation.layout.*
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
internal fun AccountDialog(book: Notebook, close: () -> Unit) {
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
    AlertDialog(onDismissRequest = { if (!waiting) close() },
        title = { Text(if (book.connected()) "Account" else "Sign in to Nodeira") }, text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (book.connected()) {
                AccountServices(book)
                Text("Sync first to include recent edits. The ZIP contains your synced vaults, files and history.", style = MaterialTheme.typography.bodySmall)
                TextButton(enabled = !waiting, onClick = { picker.launch("nodeira-account.zip") }) { Text("Export everything") }
                if (status.isNotEmpty()) Text(status, color = Mint)
                TextButton(enabled = !waiting, onClick = { book.signOut(); close() }) { Text("Sign out on this phone", color = Peach) }
                Text("Switch account", style = MaterialTheme.typography.titleMedium)
            }
            OutlinedTextField(address, { address = it }, enabled = !waiting, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                label = { Text("Server") }, placeholder = { Text("https://notes.example.org") })
            OutlinedTextField(username, { username = it }, enabled = !waiting, singleLine = true,
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false),
                label = { Text("Username") })
            OutlinedTextField(password, { password = it }, enabled = !waiting, singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                visualTransformation = PasswordVisualTransformation(), label = { Text("Password") })
            if (error.isNotEmpty()) Text(error, color = Peach)
        }
    }, confirmButton = {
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
    }, dismissButton = { TextButton(enabled = !waiting, onClick = close) { Text("Cancel") } })
}
