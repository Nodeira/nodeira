package com.deranjer.nodeira.notes

import kotlinx.serialization.*
import kotlinx.serialization.json.*

@Serializable data class Device(val url: String, val token: String, val ca: String? = null)
@Serializable data class Change(val id: String, val rev: Long, val data: JsonObject)
@Serializable data class Batch(val server: String, val after: Long, val changes: List<Change>)
@Serializable data class ResponsePage(
    val server: String, val changes: List<Change>, val more: Boolean,
    @Transient val releaseCode: Int? = null
)

// A production APK cannot update the separate pilot installation.
internal fun productionUpdate(header: String?, installed: Int, production: Boolean): Int? {
    if (!production || header == null || header.length !in 1..10 || header.first() == '0' ||
        header.any { it !in '0'..'9' }) return null
    return header.toIntOrNull()?.takeIf { it > installed && it <= 2_100_000_000 }
}
@Serializable data class Row(
    val rev: Long, val base: JsonObject?, val current: JsonObject, val conflict: Boolean = false,
    val folderChoices: Map<String, JsonObject> = emptyMap(),
    val vaultChoices: Map<String, JsonElement> = emptyMap()
) {
    val dirty get() = current != base
}
@Serializable data class Replica(
    val server: String = "",
    val cursor: Long = 0,
    val rows: Map<String, Row> = emptyMap(),
    val pending: Batch? = null
) {
    fun edit(data: JsonObject): Replica {
        val id = data.page.text("id")
        require(data.isNote && id.isNotEmpty() && data.blocks.size in 1..10_000)
        require(data.page.toString().toByteArray().size < 4 * 1024 * 1024)
        val prior = rows[id]
        val row = prior?.copy(current = data) ?: Row(0, null, data)
        return copy(rows = rows + (id to row))
    }

    private fun waitingForFolder(row: Row): Boolean {
        val data = row.current
        if (!data.isVault && rows[data.text("vault")]?.rev == 0L) return true
        val folder = data.obj("entry").text("folder")
        if (folder.isEmpty() || row.base?.obj("entry")?.text("folder") == folder) return false
        val vault = rows[data.text("vault")] ?: return true
        return vault.dirty && vault.base?.items("folders").orEmpty().none { it.text("id") == folder }
    }

    // Revision-zero file records form a durable queue. A pending batch
    // contains only file IDs whose immutable originals were already accepted.
    fun uploads() = rows.filterValues { it.rev == 0L && !it.conflict && it.current.isAttachment && !waitingForFolder(it) }.keys

    fun request(uploaded: String? = null): Batch {
        pending?.let { return it }
        val changes = mutableListOf<Change>()
        var bytes = 0
        for ((id, row) in rows) {
            if (!row.dirty || row.conflict) continue
            // Publish a new folder before sending pages referencing it.
            if (row.rev == 0L && row.current.isAttachment && id != uploaded) continue
            if (waitingForFolder(row)) continue
            val change = Change(id, row.rev, row.current)
            bytes += Json.encodeToString(change).toByteArray().size
            if (bytes > 10 * 1024 * 1024 || changes.size == 128) break
            changes.add(change)
        }
        return Batch(server, cursor, changes)
    }

    fun merge(sent: Batch, result: ResponsePage): Replica {
        require(server.isEmpty() || result.server == server)
        require(result.server.isNotEmpty() && sent.after == cursor && (!result.more || result.changes.isNotEmpty()))
        val next = rows.toMutableMap()
        var mark = cursor
        for (remote in result.changes) {
            require(remote.rev > mark)
            mark = remote.rev
            val data = remote.data
            require(remote.id == if (data.isVault) data.text("vault") else data.page.text("id"))
            val local = next[remote.id]
            val acknowledged = sent.changes.any { it.id == remote.id && it.data == data }
            val row = when {
                local == null || (local.current == data && local.folderChoices.isEmpty() && local.vaultChoices.isEmpty()) -> Row(mark, data, data)
                acknowledged -> Row(mark, data, local.current)
                !local.dirty && local.folderChoices.isEmpty() && local.vaultChoices.isEmpty() -> Row(mark, data, data)
                data.isVault -> local.mergeVault(mark, data)
                else -> local.mergeNote(data)?.let { Row(mark, data, it) }
                    ?: Row(mark, data, local.current, true)
            }
            next[remote.id] = row
        }
        // Keep outstanding acknowledgements across response pages. The server
        // compares each expected revision, so replay after restart is idempotent.
        val resume = if (result.more) {
            val observed = result.changes.mapTo(hashSetOf()) { it.id }
            Batch(result.server, mark, sent.changes.filterNot { it.id in observed })
        } else null
        return Replica(result.server, mark, next, resume)
    }

    fun resolve(id: String, keepPhone: Boolean): Replica {
        val row = rows.getValue(id)
        require(row.conflict)
        val chosen = when {
            !keepPhone -> requireNotNull(row.base)
            row.base?.trashed == true && !row.current.trashed ->
                row.current.set("entry", row.current.obj("entry").set("trashed", JsonPrimitive(false)))
            else -> row.current
        }
        return copy(rows = rows + (id to row.copy(current = chosen, conflict = false)))
    }
}
