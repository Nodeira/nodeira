package com.deranjer.nodeira.notes

import android.app.Application
import android.content.Context
import android.net.Uri
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import androidx.work.*
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.*
import kotlinx.serialization.json.*

class NotesApp : Application() {
    internal val prefs by lazy {
        val key = MasterKey.Builder(this).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build()
        EncryptedSharedPreferences.create(this, "device", key,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM)
    }
    val active by lazy { MutableStateFlow(Notebook(this)) }
    val book get() = active.value
    private val background = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    fun revoke(client: Transport) {
        background.launch { runCatching { client.logout() } }
    }
}

class RefreshWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val book = (applicationContext as NotesApp).book
        return if (book.refresh()) Result.success() else Result.retry()
    }
}

// Scope both SQLite and attachments to the server origin and immutable feed.
// An empty prefix preserves the pre-account database on existing installations.
internal fun profileKey(url: String, feed: String): String {
    require(feed.isNotBlank())
    val bytes = (url.trimEnd('/') + "\n" + feed).toByteArray()
    return java.security.MessageDigest.getInstance("SHA-256").digest(bytes)
        .joinToString("") { "%02x".format(it) } + "-"
}

class Notebook(private val app: NotesApp) {
    private val prefs get() = app.prefs
    @Volatile var profile = ""
        private set
    @Volatile private var retired = false
    val manifests = listOf("journal.json","habits.json").map { path ->
        app.assets.open(path).bufferedReader().use { Json.parseToJsonElement(it.readText()).jsonObject }
    }.associateBy { it.text("id") }
    val journal = manifests.getValue(JOURNAL)
    val bundled = requireNotNull(PagePlugin.parse(journal.toString()))
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val store by lazy { ReplicaStore(app, profile) }
    private val disk = Mutex()
    private val network = Mutex()
    private val attachmentDir by lazy { java.io.File(app.filesDir, "attachments").resolve(profile) }
    private val assets by lazy { Assets(attachmentDir) }
    private var lastUpload: String? = null
    val importError = MutableStateFlow("")
    val importing = MutableStateFlow(false)

    fun canvasImage(vault:String,uri:Uri,attach:(String)->Unit){
        val owner=state.value.rows[vault]?.current?:return
        var folder=owner.items("folders").find{it.text("parent").isEmpty()&&it.text("name")=="Attachments"&&it.text("trashed")!="true"}?.text("id")
        if(folder==null){
            folder=java.util.UUID.randomUUID().toString()
            val add=buildJsonObject{put("id",folder);put("name","Attachments");put("parent",JsonNull)}
            if(!organize{state->
                val row=state.rows.getValue(vault)
                state.copy(rows=state.rows+(vault to row.copy(current=row.current.set("folders",JsonArray(row.current.items("folders")+add)))))
            })return
        }
        importFile(vault,folder,uri,onImage=attach)
    }

    fun importFile(vault: String, folder: String?, uri: Uri, photo: java.io.File? = null,onImage:((String)->Unit)?=null) {
        if (!importing.compareAndSet(false, true)) return
        scope.launch {
            val id = java.util.UUID.randomUUID().toString()
            try {
                loaded.await()
                require(ready.value)
                val name = if (photo != null) "Photo-${java.time.LocalDate.now()}-${id.take(6)}.jpg" else
                    app.contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME),
                        null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null } ?: "Attachment"
                val file = requireNotNull(app.contentResolver.openInputStream(uri)).use { assets.receive(id, it) }
                val data = attachmentRecord(vault, folder, id, name, file)
                if (onImage != null && data.attachment.text("kind") != "Image") throw SyncError("Choose a PNG, JPEG, GIF, WebP or BMP image.")
                disk.withLock {
                    synchronized(this@Notebook) {
                        val before = state.value
                        val destination = before.rows.getValue(vault).current
                        require(folder == null || (folder !in destination.hiddenFolders() &&
                            destination.items("folders").any { it.text("id") == folder }))
                        val next = before.copy(rows = before.rows + (id to Row(0, null, data)))
                        store.save(next)
                        state.value = next
                        diskError.value = null
                        saving.value = false
                    }
                }
                if(onImage!=null&&data.attachment.text("kind")=="Image")withContext(Dispatchers.Main){onImage(id)}
                photo?.delete()
                retry()
            } catch (e: Exception) {
                if (id !in state.value.rows) assets.file(id).delete()
                importError.value = (e as? SyncError)?.message ?: "Could not import file. Check the folder and available space."
            } finally { importing.value = false }
        }
    }

    suspend fun attachmentFile(data: JsonObject): java.io.File = withContext(Dispatchers.IO) {
        val id = data.page.text("id")
        val file = assets.file(id)
        if (file.isFile) file else requireNotNull(transport).download(id, assets)
    }

    suspend fun export(data: JsonObject, uri: Uri) = withContext(Dispatchers.IO) {
        val markdown = data.attachment.text("kind") == "Markdown"
        val file = if (markdown) null else attachmentFile(data)
        requireNotNull(app.contentResolver.openOutputStream(uri, "wt")).use { output ->
            if (file == null) output.write(data.markdownBytes())
            else file.inputStream().use { it.copyTo(output) }
        }
    }

    data class RecoveryStatus(val message: String, val done: Boolean = true)
    val recoveryStatus = MutableStateFlow<RecoveryStatus?>(null)

    fun exportRecovery(uri: Uri) {
        if (!recoveryStatus.compareAndSet(null, RecoveryStatus("Saving recovery copy…", false))) return
        scope.launch {
            recoveryStatus.value = RecoveryStatus(try {
                // The picker can return to a new process before the replica has loaded.
                loaded.await()
                require(ready.value)
                val snapshot = state.value
                val missing = requireNotNull(app.contentResolver.openOutputStream(uri, "wt")).use {
                    snapshot.writeRecovery(it, assets)
                }
                "Saved ${snapshot.rows.size} records from ${snapshot.server}. " +
                    if (missing == 0) "All attachments included."
                    else "$missing uncached files need originals from the restored server."
            } catch (_: Exception) {
                "Recovery export failed. Discard the partial copy. Check storage and local attachments."
            })
        }
    }

    val state = MutableStateFlow(Replica())
    val ready = MutableStateFlow(false)
    val busy = MutableStateFlow(false)
    val releaseCode = MutableStateFlow<Int?>(null)
    val dismissedRelease = MutableStateFlow<Int?>(null)
    val error = MutableStateFlow<String?>(null)
    val diskError = MutableStateFlow<String?>(null)
    val saving = MutableStateFlow(false)
    @Volatile private var transport: Transport? = null
    private var scheduled: Job? = null
    private var savingDraft: Job? = null
    @Volatile private var accountSession = false
    @Volatile private var accountUrl = ""
    private val loaded = scope.async {
        try {
            profile = prefs.getString("profile", "").orEmpty()
            // Single application instance, before any import or download can start.
            attachmentDir.listFiles()?.forEach {
                if (it.name.startsWith("incoming-") && it.name.endsWith(".part")) it.delete()
            }
            state.value = store.load()
            accountSession = prefs.getBoolean("accountSession", false)
            prefs.getString("config", null)?.let { val device = Json.decodeFromString<Device>(it); transport = Transport(device); accountUrl = device.url }
            ready.value = true
        } catch (_: Exception) {
            if (state.value.server.isNotEmpty()) {
                error.value = "Sign in again or import the device file to reconnect."
                ready.value = true
            } else diskError.value = "Cannot open local notes. Your files have been kept."
        }
    }

    private fun schedule() {
        val request = PeriodicWorkRequestBuilder<RefreshWorker>(15, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        WorkManager.getInstance(app).enqueueUniquePeriodicWork("pages", ExistingPeriodicWorkPolicy.KEEP, request)
    }

    fun pair(uri: Uri) = connect {
        requireNotNull(app.contentResolver.openInputStream(uri)).bufferedReader().use {
            val chars = CharArray(32769)
            var n = 0
            while (n < chars.size) {
                val count = it.read(chars, n, chars.size - n)
                if (count < 0) break
                n += count
            }
            require(n < chars.size)
            String(chars, 0, n)
        }
    }

    fun accountOrigin() = accountUrl

    internal fun lastVault() = prefs.getString("lastVault:$profile","").orEmpty()

    internal fun rememberVault(id: String) {
        if (!retired && state.value.rows[id]?.current?.isVault == true && id != lastVault())
            prefs.edit().putString("lastVault:$profile",id).apply()
    }

    fun scan(code: String) = connect { code }

    suspend fun exportAccount(uri: Uri, backupPassword: String? = null) = withContext(Dispatchers.IO) {
        val client = requireNotNull(transport)
        requireNotNull(app.contentResolver.openOutputStream(uri, "wt")).use { client.exportAccount(it,backupPassword) }
    }

    suspend fun api(path:String, data:JsonObject?=null)=withContext(Dispatchers.IO){
        requireNotNull(transport).api(path,data)
    }
    fun connected() = state.value.server.isNotEmpty()
    fun switchAccount(device: Device) = connect(true) { Json.encodeToString(device) }

    fun signOut() {
        scope.launch {
            loaded.await()
            network.withLock {
                if (!ready.value || retired) return@withLock
                try { activate("signed-out-", null, false) }
                catch (_: Exception) { error.value = "Could not sign out. Check local storage and retry." }
            }
        }
    }

    // Hold the network lock throughout. Commit the outgoing drafts before
    // atomically replacing the encrypted credential and profile selector.
    private suspend fun activate(target: String, device: Device?, account: Boolean) {
        disk.withLock {
            synchronized(this@Notebook) {
                check(!retired && !importing.value && app.book === this@Notebook)
                store.save(state.value)
                val editor = prefs.edit().putString("profile", target).putBoolean("accountSession", account)
                if (profile.isEmpty() && connected() && accountUrl.isNotEmpty())
                    editor.putString("legacy", profileKey(accountUrl, state.value.server))
                if (device == null) editor.remove("config")
                else editor.putString("config", Json.encodeToString(device))
                check(editor.commit())
                retired = true
                val previous = transport
                transport = null
                store.close()
                val next = Notebook(app)
                app.active.value = next
                if (device != null) { next.schedule(); next.retry() }
                if (previous != null && accountSession) app.revoke(previous)
                scope.cancel()
            }
        }
    }

    private fun connect(switch: Boolean = false, read: () -> String) {
        scope.launch {
            loaded.await()
            if (!ready.value) return@launch
            network.withLock {
                if (retired) return@withLock
                busy.value = true
                error.value = null
                try {
                    val config = Json.decodeFromString<Device>(read().also { require(it.length <= 32768) })
                    val device = if (config.token.startsWith("invite_")) {
                        config.copy(token = Transport(config).enroll())
                    } else config
                    val client = Transport(device)
                    // Probe before exposing a pending write to a replacement endpoint.
                    val s = state.value
                    if (switch || profile == "signed-out-") {
                        val discovery = client.exchange(Batch("", 0, emptyList()))
                        val key = profileKey(device.url, discovery.server)
                        val legacy = if (profile.isEmpty() && connected() && accountUrl.isNotEmpty())
                            profileKey(accountUrl, s.server) else prefs.getString("legacy", null)
                        val target = if (legacy == key) "" else key
                        if (target != profile) {
                            ReplicaStore(app, target).use { candidate ->
                                val stored = candidate.load()
                                check(stored.server.isEmpty() || stored.server == discovery.server)
                                val probe = Batch(discovery.server, stored.cursor, emptyList())
                                val result = client.exchange(probe)
                                if (stored.pending == null) candidate.save(stored.merge(probe, result))
                            }
                            activate(target, device, switch || config.token.startsWith("invite_"))
                            return@withLock
                        }
                    }
                    val probe = Batch(s.server, s.cursor, emptyList())
                    val result = client.exchange(probe)
                    val account = switch || config.token.startsWith("invite_")
                    check(prefs.edit().putString("config", Json.encodeToString(device)).putBoolean("accountSession", account).commit())
                    if (accountSession && switch) transport?.let(app::revoke)
                    accountSession = account
                    transport = client
                    accountUrl = device.url
                    releaseCode.value = result.releaseCode
                    if (s.pending == null) {
                        synchronized(this@Notebook) { state.value = state.value.merge(probe, result) }
                        flush()
                    }
                    schedule()
                    if (result.more || s.pending != null) retry()
                } catch (e: Exception) {
                    error.value = message(e)
                } finally { busy.value = false }
            }
        }
    }

    private fun message(e: Exception) = when (e) {
        is SyncError -> e.message
        is javax.net.ssl.SSLPeerUnverifiedException -> "Certificate check failed. Check your device file."
        is javax.net.ssl.SSLHandshakeException -> "Could not establish TLS. Check the server and device file."
        is java.io.IOException -> "Server unreachable. Check your connection and retry."
        else -> "Check the device file and server version."
    }

    suspend fun revisions(id: String) = withContext(Dispatchers.IO) {
        requireNotNull(transport).revisions(state.value.server, id)
    }

    suspend fun revision(id: String, rev: Long) = withContext(Dispatchers.IO) {
        requireNotNull(transport).revision(state.value.server, id, rev)
    }

    @Synchronized fun restore(id: String, expected: Long, page: JsonObject): Boolean {
        val row = state.value.rows[id] ?: return false
        if (row.rev != expected || row.dirty || row.conflict || page.text("id") != id) return false
        val next = row.current.withPage(page)
        edit(next)
        return state.value.rows[id]?.current == next
    }

    suspend fun capture(vault: String, id: String, text: String): Boolean = withContext(Dispatchers.IO) {
        loaded.await()
        if (!ready.value) return@withContext false
        try {
            disk.withLock {
                synchronized(this@Notebook) {
                    check(!retired)
                    val current = state.value
                    if (id !in current.rows) {
                        val next = current.capture(vault, id, text)
                        // Publish only after committing the folder and page together.
                        store.save(next)
                        state.value = next
                        saving.value = false
                        diskError.value = null
                    }
                }
            }
            retry()
            true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) { false }
    }

    @Synchronized fun trash(id: String, deleted: Boolean) {
        state.value = state.value.trash(id, deleted)
        saveSoon()
    }

    @Synchronized fun togglePin(expected: JsonObject) {
        val existing = state.value.rows[expected.page.text("id")] ?: return
        if (existing.current == expected && !existing.conflict && expected.isNote) edit(expected.togglePin())
    }

    @Synchronized fun organize(change: (Replica) -> Replica): Boolean {
        val before = state.value
        val after = change(before)
        if (before == after) return false
        state.value = after
        saveSoon()
        return true
    }

    @Synchronized fun folderTrash(vault: String, id: String, deleted: Boolean) {
        state.value = state.value.folderTrash(vault, id, deleted)
        saveSoon()
    }

    @Synchronized fun saveSettings(vault: String, plugin: PagePlugin, items: List<SettingItem>): Boolean {
        val row = state.value.rows[vault] ?: return false
        if (row.conflict || row.current.set("disabledPlugins", JsonArray(emptyList())).plugins(bundled)[plugin.id] != plugin) return false
        state.value = state.value.withSettings(vault, plugin, items)
        saveSoon()
        return true
    }

    @Synchronized fun openPlugin(vault: String, plugin: PagePlugin, date: java.time.LocalDate): String {
        val (next, id) = state.value.openPlugin(vault, plugin, date)
        val target = next.rows[id]?.current
        if (target != null && target.hiddenIn(next.rows.getValue(vault).current.hiddenFolders())) {
            error.value = "Restore the entry or its folder from Trash first."
            return ""
        }
        if (next !== state.value) {
            state.value = next
            saveSoon()
        }
        return id
    }

    @Synchronized fun edit(data: JsonObject): Boolean {
        return try {
            state.value = state.value.edit(data)
            saveSoon()
            true
        } catch (_: IllegalArgumentException) {
            error.value = "Note too large. Split it into smaller notes."
            false
        }
    }

    @Synchronized fun resolve(id: String, keepPhone: Boolean) {
        val before = state.value
        if (before.rows[id]?.conflict != true) return
        var after = before.resolve(id, keepPhone)
        // Preserve the local draft as a separate note when accepting the server.
        if (!keepPhone && before.rows.getValue(id).current.isNote) {
            val old = before.rows.getValue(id).current
            val page = old.page.set("id", java.util.UUID.randomUUID().toString())
                .set("title", "Phone copy · " + old.page.text("title"))
            val copy = if (old.pluginId.isNotEmpty() && old.meta.text("date").isNotEmpty()) {
                page.set("properties", JsonObject(page.obj("properties") - "pluginId" - "kind"))
            } else page
            after = after.edit(old.withPage(copy))
        }
        state.value = after
        saveSoon()
    }

    private fun saveSoon() {
        saving.value = true
        // Collapse rapid IME events while keeping the local write ahead of sync.
        savingDraft?.cancel()
        savingDraft = scope.launch { delay(65); flush() }
        scheduled?.cancel()
        scheduled = scope.launch { delay(850); refresh() }
    }

    private suspend fun flush(): Boolean = disk.withLock {
        if (retired) return@withLock false
        val snapshot = state.value
        try {
            store.save(snapshot)
            diskError.value = null
            if (state.value === snapshot) saving.value = false
            true
        } catch (_: Exception) {
            diskError.value = "Could not save locally. Check free space."
            false
        }
    }

    fun retry() { scope.launch { if (saving.value) flush(); refresh() } }
    fun persist() { if (saving.value) scope.launch { flush() } }

    suspend fun refresh(): Boolean = withContext(Dispatchers.IO) {
        loaded.await()
        network.withLock {
            val client = transport ?: return@withLock true
            busy.value = true
            try {
                var uploadError: String? = null
                val before = state.value
                val ordinary = before.request()
                val uploaded = if (before.pending == null && ordinary.changes.isEmpty()) {
                    val queue = before.uploads().toList()
                    if (queue.isEmpty()) null else {
                        val id = queue[(queue.indexOf(lastUpload) + 1) % queue.size]
                        lastUpload = id
                        try {
                            client.upload(id, assets, before.server, before.cursor)
                            id
                        } catch (e: java.io.IOException) {
                            uploadError = "Attachment upload interrupted. Your file is saved locally."
                            null
                        } catch (e: SyncError) {
                            uploadError = e.message
                            null
                        }
                    }
                } else null
                val sent = synchronized(this@Notebook) {
                    val s = state.value
                    val request = if (s === before && uploaded == null) ordinary else s.request(uploaded)
                    if (request.changes.isNotEmpty()) state.value = s.copy(pending = request)
                    request
                }
                if ((sent.changes.isNotEmpty() || diskError.value != null) && !flush()) return@withLock false
                var request = sent
                var continuing = false
                do {
                    val result = client.exchange(if (continuing) request.copy(changes = emptyList()) else request)
                    releaseCode.value = result.releaseCode
                    continuing = true
                    if (result.changes.isNotEmpty() || state.value.pending != null || request.changes.isNotEmpty()) {
                        synchronized(this@Notebook) { state.value = state.value.merge(request, result) }
                        if (!flush()) return@withLock false
                    }
                    if (result.more) {
                        // The first request already submitted all writes. Keep pending
                        // values solely for matching acknowledgements on later pages.
                        request = requireNotNull(state.value.pending)
                    }
                } while (result.more)
                if (uploadError != null) {
                    error.value = uploadError
                    return@withLock false
                }
                if ((sent.changes.isNotEmpty() || before.pending != null) && state.value.rows.values.any { it.dirty && !it.conflict }) {
                    retry()
                }
                error.value = null
                true
            } catch (e: Exception) {
                if (e is RejectedUpload) {
                    // Keep the latest draft. Only a definitive rejection allows
                    // replacing the upload before its acknowledgment arrives.
                    synchronized(this@Notebook) { state.value = state.value.copy(pending = null) }
                    flush()
                    error.value = e.message
                } else error.value = message(e)
                false
            } finally { busy.value = false }
        }
    }
}
