package com.deranjer.nodeira.notes

import kotlinx.serialization.json.*

internal const val VAULT_LIMIT = 6 * 1024 * 1024
internal fun Replica.saveVault(id: String, original: JsonObject?, label: String, icon: String): Replica {
    val previous = rows[id]
    val name = label.trim()
    if (previous?.current != original || previous?.conflict == true || original?.isVault == false ||
        name.isEmpty() || name.length > 120 || name.any { it.isISOControl() } || icon.isBlank()) return this
    val vault = original ?: buildJsonObject { put("vault", id); putJsonArray("folders") {} }
    val next = vault.set("name",name).set("icon",icon)
    if (next.toString().toByteArray().size > VAULT_LIMIT) return this
    return copy(rows = rows + (id to (previous?.copy(current = next) ?: Row(0,null,next))))
}

internal val JsonObject.disabledIds get() = (get("disabledPlugins") as? JsonArray).orEmpty()
    .filterIsInstance<JsonPrimitive>().map { it.content }.toSet()

internal fun JsonObject.catalog(journal: JsonObject) = if ("pagePlugins" in this) obj("pagePlugins")
    else buildJsonObject { put(JOURNAL, journal) }

internal fun Replica.updatePlugins(vault: JsonObject, journal: JsonObject, plugin: String, install: JsonObject? = null): Replica {
    val id = vault.text("vault")
    val row = rows[id] ?: return this
    if (row.conflict || row.current != vault) return this
    val catalog = vault.catalog(journal)
    val disabled = vault.disabledIds.toMutableSet()
    val updated = if (install != null) {
        if (plugin in catalog || PagePlugin.parse(install.toString())?.id != plugin) return this
        disabled.remove(plugin)
        catalog.set(plugin,install)
    } else {
        if (PagePlugin.parse(catalog[plugin].toString())?.id != plugin) return this
        if (!disabled.add(plugin)) disabled.remove(plugin)
        catalog
    }
    val next = vault.set("pagePlugins",updated).set("disabledPlugins",JsonArray(disabled.sorted().map(::JsonPrimitive)))
    if (next.toString().toByteArray().size > VAULT_LIMIT) return this
    return copy(rows = rows + (id to row.copy(current = next)))
}

internal fun JsonObject.folderSiblings(parent: String): List<JsonObject> {
    val quickNotes = inbox()
    return explorerFolders().filter { it.text("parent") == parent && it.text("id") != quickNotes }
}

internal fun Replica.fileSiblings(vault: JsonObject, parent: String): List<Row> {
    val hidden = vault.hiddenFolders()
    return rows.values.filter {
        val entry = it.current
        !entry.isVault && entry.text("vault") == vault.text("vault") && !entry.hiddenIn(hidden) &&
            entry.obj("entry").text("folder") == parent && !entry.isTaskPage && !entry.quick(vault)
    }.sortedWith(explorerOrder(emptyList()))
}

internal fun Replica.reorder(vault: JsonObject, parent: String, folder: Boolean, expected: List<String>,
                             from: Int, to: Int): Replica {
    val id = vault.text("vault")
    val owner = rows[id] ?: return this
    if (owner.current != vault || owner.conflict || from !in expected.indices || to !in expected.indices || from == to) return this
    if (folder) {
        val siblings = vault.folderSiblings(parent)
        if (siblings.map { it.text("id") } != expected) return this
        val list = vault.items("folders").toMutableList()
        list.remove(siblings[from])
        list.add(list.indexOf(siblings[to]) + if (from < to) 1 else 0, siblings[from])
        return copy(rows = rows + (id to owner.copy(current = vault.set("folders",JsonArray(list)))))
    }
    val ordered = fileSiblings(vault,parent).toMutableList()
    if (ordered.map { it.current.page.text("id") } != expected || ordered.any { it.conflict }) return this
    ordered.add(to,ordered.removeAt(from))
    val ranks = ordered.map { it.rank() }
    val prev = ranks.getOrNull(to-1)
    val next = ranks.getOrNull(to+1)
    val position = when {
        prev == null -> (next ?: 1024L) - 1024L
        next == null -> prev + 1024L
        else -> Math.floorDiv(prev + next, 2L)
    }
    val sparse = ranks.indices.all { it == to || ranks[it] != null } &&
        position in safeRanks && (prev == null || position > prev) && (next == null || position < next)
    val changed = rows.toMutableMap()
    ordered.forEachIndexed { i, row ->
        if (sparse && i != to) return@forEachIndexed
        val value = if (sparse) position else (i+1)*1024L
        if (value == ranks[i]) return@forEachIndexed
        val page = row.current.page
        val update = page.set("properties", page.obj("properties").set("treePosition", JsonPrimitive(value)))
        if (update.toString().toByteArray().size >= 4*1024*1024) return this
        changed[page.text("id")] = row.copy(current = row.current.withPage(update))
    }
    return copy(rows = changed)
}

internal val safeRanks = -9007199254740991L..9007199254740991L
internal fun Row.rank(): Long? = (current.page.obj("properties")["treePosition"] as? JsonPrimitive)
    ?.takeUnless { it.isString }?.longOrNull?.takeIf { it in safeRanks }

private fun JsonObject.folderIds() = items("folders").map { it.text("id") }
private fun JsonObject.inOrder(ids: List<String>): JsonObject {
    val tree = folderMap()
    return set("folders",JsonArray((ids + tree.keys).distinct().mapNotNull { tree[it] }))
}

// Preserve changes to different fields and different plugins. Keep competing values outside
// the wire record until the user chooses which one should be published.
internal fun Row.mergeOrganization(rev: Long, remote: JsonObject, folders: JsonObject,
                                   choices: Map<String,JsonObject>): Row {
    val review = mutableMapOf<String,JsonElement>()
    var result = mergeSettings(folders)
    fun mergeField(key: String, old: JsonElement?, phone: JsonElement?, server: JsonElement?, apply: (JsonElement) -> Unit) {
        val value = vaultChoices[key] ?: phone ?: return
        if (value == server || (key !in vaultChoices && value == old)) return
        if (key !in vaultChoices && server == old) apply(value) else review[key] = value
    }
    for (key in listOf("name","icon")) mergeField(key,base?.get(key),current[key],remote[key]) { result = result.set(key,it) }
    for ((id,value) in current.obj("pagePlugins")) {
        mergeField("plugin:$id",base?.obj("pagePlugins")?.get(id),value,remote.obj("pagePlugins")[id]) {
            result = result.set("pagePlugins",result.obj("pagePlugins").set(id,it))
        }
    }
    val old = base?.disabledIds.orEmpty()
    val disabled = current.disabledIds
    if (old != disabled) {
        val merged = remote.disabledIds - (old - disabled) + (disabled - old)
        result = result.set("disabledPlugins",JsonArray(merged.sorted().map(::JsonPrimitive)))
    }
    val original = base?.folderIds().orEmpty()
    val local = current.folderIds()
    val server = remote.folderIds()
    val common = original.toSet().intersect(local.toSet()).intersect(server.toSet())
    val before = original.filter { it in common }
    val here = local.filter { it in common }
    val there = server.filter { it in common }
    val pending = vaultChoices["order"] as? JsonArray
    if (pending != null || (here != before && there != before && here != there)) {
        review["order"] = pending ?: JsonArray(local.map(::JsonPrimitive))
    } else if (here != before || (local.any { it !in original } && there == before)) {
        result = result.inOrder(local)
    }
    return Row(rev,remote,result,choices.isNotEmpty() || review.isNotEmpty(),choices,review)
}

internal fun Replica.resolveVaultField(expected: Row, key: String, phone: Boolean): Replica {
    val id = expected.current.text("vault")
    if (rows[id] != expected) return this
    val value = expected.vaultChoices[key] ?: return this
    val data = expected.current
    val result = when {
        !phone -> data
        key == "order" -> data.inOrder(value.jsonArray.map { it.jsonPrimitive.content })
        key.startsWith("plugin:") -> data.set("pagePlugins",data.obj("pagePlugins").set(key.substringAfter(':'),value))
        else -> data.set(key,value)
    }
    val rest = expected.vaultChoices - key
    return copy(rows = rows + (id to expected.copy(current=result, vaultChoices=rest,
        conflict=rest.isNotEmpty() || expected.folderChoices.isNotEmpty())))
}
