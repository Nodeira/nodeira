package com.deranjer.nodeira.notes

import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import kotlinx.serialization.*
import kotlinx.serialization.json.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.RequestBody.Companion.asRequestBody

class Transport(device: Device) {
    private val endpoint = device.url.toHttpUrl().also {
        require(it.isHttps && it.encodedPath == "/" && it.query == null && it.fragment == null)
        require(it.username.isEmpty() && it.password.isEmpty() && device.token.length >= 32)
    }.newBuilder().addPathSegments("v3/sync").build()
    private val authorization = "Bearer ${device.token}"
    internal val client: OkHttpClient

    init {
        val builder = OkHttpClient.Builder()
        // Caddy profiles omit ca and use Android's HTTPS trust store.
        device.ca?.let { pem ->
            val cert = CertificateFactory.getInstance("X.509").generateCertificate(pem.byteInputStream())
            val roots = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
                load(null)
                setCertificateEntry("nodeira", cert)
            }
            val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
            factory.init(roots)
            val trust = factory.trustManagers.filterIsInstance<X509TrustManager>().single()
            val context = SSLContext.getInstance("TLS")
            context.init(null, arrayOf(trust), null)
            builder.sslSocketFactory(context.socketFactory, trust)
        }
        client = builder
            .followRedirects(false).followSslRedirects(false)
            .callTimeout(30, TimeUnit.SECONDS).build()
    }

    fun exportAccount(output: java.io.OutputStream, backupPassword: String? = null) {
        val url = endpoint.newBuilder().encodedPath(if (backupPassword == null) "/v3/export" else "/v3/backup").build()
        val request = Request.Builder().url(url).header("Authorization", authorization)
        if (backupPassword != null) {
            require(backupPassword.isNotEmpty())
            val payload = buildJsonObject { put("action","backup"); put("password",backupPassword) }
            request.post(payload.toString().toRequestBody("application/json".toMediaType()))
        }
        val req = request.build()
        val mime = if (backupPassword == null) "application/zip" else "application/x-tar"
        client.newBuilder().readTimeout(30, TimeUnit.MINUTES).callTimeout(30, TimeUnit.MINUTES)
            .build().newCall(req).execute().use {
                val body = requireNotNull(it.body)
                check(it.code == 200 && it.header("Content-Type") == mime)
                check(body.contentLength() > 0 && body.byteStream().copyTo(output) == body.contentLength())
            }
    }

    fun api(path:String, data:JsonObject?):JsonElement {
        val request=Request.Builder().url(endpoint.newBuilder().encodedPath("/v3/"+path).build()).header("Authorization",authorization)
        if(data!=null)request.post(data.toString().toRequestBody("application/json".toMediaType()))
        return client.newCall(request.build()).execute().use {
            check(it.isSuccessful)
            Json.parseToJsonElement(requireNotNull(it.body).string().ifBlank { "null" })
        }
    }

    fun logout() {
        val url = endpoint.newBuilder().encodedPath("/v3/auth/logout").build()
        val req = Request.Builder().url(url).header("Authorization", authorization)
            .post("{}".toRequestBody("application/json".toMediaType())).build()
        client.newCall(req).execute().close()
    }

    private fun asset(id: String): Request.Builder {
        val url = endpoint.newBuilder().encodedPath("/v3/assets")
            .addPathSegment(java.util.UUID.fromString(id).toString()).build()
        return Request.Builder().url(url).header("Authorization", authorization)
    }

    fun upload(id: String, assets: Assets, server: String, cursor: Long) {
        // Asset PUT has no feed cursor. Probe the current endpoint before sending bytes.
        require(server.isNotBlank())
        exchange(Batch(server, cursor, emptyList()))
        val file = assets.file(id)
        if (!file.isFile || file.length() > MAX_ASSET) throw SyncError("Attachment missing or larger than 64 MiB.")
        val request = asset(id).put(file.asRequestBody("application/octet-stream".toMediaType())).build()
        client.newCall(request).apply { timeout().timeout(3, TimeUnit.MINUTES) }.execute().use {
            if (it.code != 204) throw SyncError("Attachment upload failed (HTTP ${it.code}).")
        }
    }

    fun download(id: String, assets: Assets): java.io.File {
        val saved = assets.file(id)
        if (saved.isFile) return saved
        return client.newCall(asset(id).build()).apply { timeout().timeout(3, TimeUnit.MINUTES) }.execute().use {
            if (it.code != 200) throw SyncError("Attachment download failed (HTTP ${it.code}).")
            val body = requireNotNull(it.body)
            assets.receive(id, body.byteStream(), body.contentLength())
        }
    }

    private fun history(server: String, id: String, rev: Long?): String {
        val url = endpoint.newBuilder().encodedPath("/v3/history")
            .addPathSegment(java.util.UUID.fromString(id).toString())
            .addQueryParameter("server", server)
        if (rev != null) url.addQueryParameter("rev", rev.toString())
        val req = Request.Builder().url(url.build()).header("Authorization", authorization).build()
        return client.newCall(req).execute().use {
            if (it.code != 200) throw SyncError("History unavailable (HTTP ${it.code})")
            requireNotNull(it.body).string()
        }
    }

    fun revisions(server: String, id: String): List<Revision> =
        Json.decodeFromString(history(server, id, null))

    fun revision(server: String, id: String, rev: Long): JsonObject =
        Json.parseToJsonElement(history(server, id, rev)).jsonObject.also {
            require(it.text("id") == id && it.text("schemaVersion") == "1")
        }

    fun enroll(): String {
        val req = Request.Builder().url(endpoint.newBuilder().encodedPath("/v3/enroll").build())
            .header("Authorization", authorization).post(ByteArray(0).toRequestBody()).build()
        return client.newCall(req).execute().use {
            if (it.code == 401) throw SyncError("Pairing code expired or already used. Request a new code.")
            if (it.code != 200) throw SyncError("Pairing failed (HTTP ${it.code})")
            Json.parseToJsonElement(requireNotNull(it.body).string().ifBlank { "null" }).jsonObject.text("token")
                .also { token -> require(token.length >= 32 && !token.startsWith("invite_")) }
        }
    }

    fun exchange(batch: Batch): ResponsePage {
        val req = Request.Builder().url(endpoint).header("Authorization", authorization)
            .post(Json.encodeToString(batch).toRequestBody("application/json".toMediaType())).build()
        val page = client.newCall(req).execute().use {
            if (batch.changes.isNotEmpty() && it.code in setOf(400, 413)) throw RejectedUpload()
            if (it.code != 200) throw SyncError(when (it.code) {
                401 -> "Session expired. Sign in again or import a new device file."
                409 -> "This profile belongs to a different server."
                else -> "Sync failed (HTTP ${it.code})"
            })
            Json.decodeFromString<ResponsePage>(requireNotNull(it.body).string()).copy(
                releaseCode = productionUpdate(it.header("Nodeira-Android-Code"), BuildConfig.VERSION_CODE,
                    BuildConfig.BUILD_TYPE == "release")
            )
        }
        if (batch.server.isNotEmpty() && batch.server != page.server)
            throw SyncError("This profile belongs to a different server.")
        return page
    }
}

class SyncError(message: String) : Exception(message)

class RejectedUpload : Exception("Upload rejected. Your edits are saved locally. Check note size and formatting, then retry.")

@Serializable data class Revision(val rev: Long, val date: String)
