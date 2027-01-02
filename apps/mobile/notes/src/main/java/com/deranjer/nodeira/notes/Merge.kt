package com.deranjer.nodeira.notes

import kotlinx.serialization.json.*

// Same boundaries as desktop merge.rs. Only descend through known containers.
// An unknown value, nested subtree or formatted block is always one atomic edit.
private enum class Level { Envelope, Entry, Editor, Properties, Fields }

private fun combine(level: Level, original: JsonElement?, local: JsonElement?, remote: JsonElement?): JsonObject? {
    val base = original as? JsonObject ?: return null
    val left = local as? JsonObject ?: return null
    val right = remote as? JsonObject ?: return null
    val result = mutableMapOf<String, JsonElement>()
    for (key in base.keys + left.keys + right.keys) {
        val a = base[key]
        val x = left[key]
        val y = right[key]
        val merged = when {
            x == y || a == y -> x
            a == x -> y
            else -> when (level to key) {
                Level.Envelope to "entry" -> combine(Level.Entry, a, x, y)
                Level.Entry to "editor" -> combine(Level.Editor, a, x, y)
                Level.Editor to "properties" -> combine(Level.Properties, a, x, y)
                Level.Properties to "pageLinks" -> combine(Level.Fields, a ?: JsonObject(emptyMap()), x, y)
                Level.Properties to "kindMeta" -> combine(Level.Fields, a, x, y)
                Level.Editor to "blocks" -> {
                    if (a !is JsonArray || x !is JsonArray || y !is JsonArray || a.size != x.size || x.size != y.size) return null
                    JsonArray(a.indices.map { i ->
                        val id = (a[i] as? JsonObject)?.text("id")?.takeIf { it.isNotEmpty() } ?: return null
                        if ((x[i] as? JsonObject)?.text("id") != id || (y[i] as? JsonObject)?.text("id") != id) return null
                        when {
                            x[i] == y[i] || a[i] == y[i] -> x[i]
                            a[i] == x[i] -> y[i]
                            else -> return null
                        }
                    })
                }
                else -> null
            } ?: return null
        }
        if (merged != null) result[key] = merged
    }
    return JsonObject(result)
}

internal fun Row.mergeNote(remote: JsonObject): JsonObject? {
    val original = base ?: return null
    if (conflict || (!original.isNote && !original.isAttachment)) return null
    for (data in listOf(current, remote)) {
        if (data.isNote != original.isNote || data.attachment != original.attachment || data.trashed != original.trashed || data["vault"] != original["vault"] || data.page["id"] != original.page["id"] ||
            data.meta["date"] != original.meta["date"] || listOf("pluginId", "kind", "deletedAt").any {
                data.page.obj("properties")[it] != original.page.obj("properties")[it]
            }) return null
    }
    return combine(Level.Envelope, original, current, remote)?.takeIf {
        it.page.toString().toByteArray().size < 4 * 1024 * 1024
    }
}
