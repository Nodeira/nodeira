package com.deranjer.nodeira.notes

import java.util.UUID
import kotlinx.serialization.json.*

internal fun JsonObject.folderMap() = items("folders").associateBy { it.text("id") }

internal fun Map<String, JsonObject>.acceptsParent(id: String, target: String): Boolean {
    var parent = target
    var remaining = size
    while (parent.isNotEmpty()) {
        if (parent == id || remaining-- == 0) return false
        parent = get(parent)?.text("parent") ?: return false
    }
    return true
}

internal fun Map<String, JsonObject>.path(id: String): String {
    val names = ArrayDeque<String>()
    var cursor = id
    while (cursor.isNotEmpty() && names.size < size) {
        val folder = get(cursor) ?: break
        names.addFirst(folder.text("name"))
        cursor = folder.text("parent")
    }
    return names.joinToString(" / ").ifEmpty { "Vault root" }
}

private fun String?.reference() = if (isNullOrEmpty()) JsonNull else JsonPrimitive(this)

// A stale dialog cannot rename an item changed by sync while the user was typing.
internal fun Replica.saveFolder(vault: String, original: JsonObject?, label: String, parent: String?): Replica {
    val row = rows[vault] ?: return this
    val name = label.trim()
    if (!row.current.isVault || row.conflict || name.isBlank() || name.length > 120 || name.any { it.isISOControl() }) return this
    val folders = row.current.folderMap().toMutableMap()
    val id = original?.text("id") ?: UUID.randomUUID().toString()
    val hidden = row.current.hiddenFolders()
    if (folders[id] != original || id in hidden || parent in hidden || !folders.acceptsParent(id, parent.orEmpty())) return this
    val folder = original ?: buildJsonObject { put("id", id) }
    folders[id] = folder.set("name", name).set("parent", parent.reference())
    val next = row.current.set("folders", JsonArray(folders.values.toList()))
    return copy(rows = rows + (vault to row.copy(current = next)))
}

internal fun Replica.moveEntry(id: String, from: String, target: String?): Replica {
    val row = rows[id] ?: return this
    val item = row.current
    val vault = rows[item.text("vault")]?.current ?: return this
    val hidden = vault.hiddenFolders()
    if (item.isVault || row.conflict || item.hiddenIn(hidden) || item.obj("entry").text("folder") != from ||
        target in hidden || (!target.isNullOrEmpty() && target !in vault.folderMap())) return this
    val moved = item.set("entry", item.obj("entry").set("folder", target.reference()))
    return copy(rows = rows + (id to row.copy(current = moved)))
}

// Start from the validated server tree. Keep field-level alternatives outside the
// wire payload so a restart or a later server revision cannot discard a choice.
internal fun Row.mergeVault(rev: Long, remote: JsonObject): Row {
    val tree = remote.folderMap().toMutableMap()
    val old = base?.folderMap().orEmpty()
    val local = current.folderMap()
    val review = mutableMapOf<String, JsonObject>()
    for ((id, folder) in local) if (id !in tree) tree[id] = folder
    val moves = mutableMapOf<String, JsonElement>()
    for ((id, folder) in local) {
        val server = tree.getValue(id)
        for (key in listOf("name", "parent", "trashed")) {
            val pending = folderChoices[id]?.get(key)
            val value = pending ?: folder[key] ?: continue
            if (value == server[key] || (pending == null && value == old[id]?.get(key))) continue
            when {
                pending != null || server[key] != old[id]?.get(key) ->
                    review[id] = (review[id] ?: buildJsonObject {}).set(key, value)
                key == "parent" -> moves[id] = value
                else -> tree[id] = tree.getValue(id).set(key, value)
            }
        }
    }
    // Apply moves together so reordering a branch never creates a transient cycle.
    val proposed = tree.toMutableMap()
    for ((id, parent) in moves) proposed[id] = tree.getValue(id).set("parent", parent)
    for ((id, parent) in moves) {
        if (proposed.acceptsParent(id, proposed.getValue(id).text("parent"))) tree[id] = proposed.getValue(id)
        else review[id] = (review[id] ?: buildJsonObject {}).set("parent", parent)
    }
    val merged = mergeSettings(remote.set("folders", JsonArray(tree.values.toList())))
    return Row(rev, remote, merged, review.isNotEmpty(), review)
}

internal fun Replica.chooseFolder(vault: String, expected: Row, id: String, phone: Boolean): Replica {
    if (rows[vault] != expected) return this
    val choice = expected.folderChoices[id] ?: return this
    val tree = expected.current.folderMap().toMutableMap()
    if (phone) {
        val folder = JsonObject(tree.getValue(id) + choice)
        if (!tree.acceptsParent(id, folder.text("parent"))) return this
        tree[id] = folder
    }
    val remaining = expected.folderChoices - id
    val data = expected.current.set("folders", JsonArray(tree.values.toList()))
    return copy(rows = rows + (vault to expected.copy(current = data, conflict = remaining.isNotEmpty(), folderChoices = remaining)))
}
