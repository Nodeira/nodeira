package com.deranjer.nodeira.notes

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

// Passwords and provider tokens never enter the app. Only the poller knows
// the redemption secret. Discard it on cancellation or process death.
internal class AccountLogin(raw: String, builder: OkHttpClient.Builder = OkHttpClient.Builder()) {
    val origin = raw.trim().toHttpUrl().also {
        require(it.isHttps && it.encodedPath == "/" && it.query == null && it.fragment == null)
        require(it.username.isEmpty() && it.password.isEmpty())
    }
    private val client = builder.followRedirects(false).followSslRedirects(false)
        .callTimeout(15, TimeUnit.SECONDS).build()

    private suspend fun post(action: String, body: JsonObject): JsonObject? = withContext(Dispatchers.IO) {
        val url = origin.newBuilder().encodedPath("/v3/auth/$action").build()
        val req = Request.Builder().url(url)
            .post(body.toString().toRequestBody("application/json".toMediaType())).build()
        client.newCall(req).execute().use {
            when (it.code) {
                202 -> null
                200 -> Json.parseToJsonElement(requireNotNull(it.body).string()).jsonObject
                410 -> throw SyncError("Code expired. Start sign-in again.")
                else -> throw SyncError("Sign-in unavailable. Check your server address.")
            }
        }
    }

    suspend fun signIn(display: (String) -> Unit): Device {
        val pending = requireNotNull(post("start", buildJsonObject { put("device", "Android") }))
        val code = pending.text("code")
        require(code.matches(Regex("[A-Z2-7]{10}")) && pending.text("secret").length >= 32)
        display(code.chunked(5).joinToString("-"))
        repeat(100) {
            delay(3000)
            val session = post("poll", pending) ?: return@repeat
            return Device(origin.toString().removeSuffix("/"), session.text("token"))
        }
        throw SyncError("Code expired. Start sign-in again.")
    }
}

@Composable
internal fun AccountDialog(book: Notebook, close: () -> Unit) {
    val scope = rememberCoroutineScope()
    val browser = LocalUriHandler.current
    var address by remember { mutableStateOf(book.accountOrigin()) }
    var code by remember { mutableStateOf("") }
    var error by remember { mutableStateOf("") }
    var waiting by remember { mutableStateOf(false) }
    AlertDialog(onDismissRequest = close, title = { Text(if (book.connected()) "Switch account" else "Sign in to Nodeira") }, text = {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            OutlinedTextField(address, { address = it }, enabled = !waiting, singleLine = true,
                label = { Text("Server") }, placeholder = { Text("https://notes.example.org") })
            if (code.isNotEmpty()) {
                Text(code, style = MaterialTheme.typography.headlineMedium, color = Mint)
                Text("Open your server and enter this code within five minutes. Return here after approving this phone.")
            } else Text("Sign in with your password in the browser. Pending edits stay on this phone until you sign back in.")
            if (book.connected() && !waiting) {
                Text("If offline, revoke this session later from the web app.", style = MaterialTheme.typography.bodySmall)
                TextButton(onClick = { book.signOut(); close() }) { Text("Sign out on this phone", color = Peach) }
            }
            if (error.isNotEmpty()) Text(error, color = Peach)
        }
    }, confirmButton = {
        if (code.isNotEmpty()) Button(onClick = {
            runCatching { browser.openUri(AccountLogin(address).origin.toString() + "#connect") }
                .onFailure { error = "Open your server in a browser and choose Account." }
        }) { Text("Open browser") }
        else Button(enabled = !waiting, onClick = {
            waiting = true
            error = ""
            scope.launch {
                try {
                    val device = AccountLogin(address).signIn { code = it }
                    book.switchAccount(device)
                    close()
                } catch (e: CancellationException) { throw e }
                catch (e: Exception) {
                    error = (e as? SyncError)?.message ?: "Could not connect. Enter an HTTPS server address."
                    code = ""
                    waiting = false
                }
            }
        }) { Text(if (waiting) "Connecting…" else "Continue") }
    }, dismissButton = { TextButton(close) { Text("Cancel") } })
}
