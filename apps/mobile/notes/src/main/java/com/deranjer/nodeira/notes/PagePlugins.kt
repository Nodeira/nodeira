package com.deranjer.nodeira.notes

import java.nio.ByteBuffer
import java.security.MessageDigest
import java.time.LocalDate
import java.util.UUID
import kotlinx.serialization.json.*

const val JOURNAL = "nodeira-journal"
internal val validKey = Regex("[a-zA-Z0-9_-]{1,64}")
private val icons = setOf("folder", "home", "flag", "code", "calendar", "star", "image",
    "layers", "list", "pin", "success", "file")
internal fun validLabel(value: String) = value.isNotBlank() && value.toByteArray().size <= 80 &&
    value.none { it.isISOControl() }

@kotlinx.serialization.Serializable
data class PluginField(
    val key: String, val label: String, val options: List<String> = emptyList(), val type: String = "",
    @kotlinx.serialization.Transient val optionKeys: Map<String, String> = emptyMap(),
    @kotlinx.serialization.Transient val retired: Map<String, String> = emptyMap()
) {
    val checkbox get() = type == "checkbox"
    fun stored(label: String) = optionKeys[label] ?: label.lowercase()
    fun display(meta: JsonObject): String {
        if (checkbox) return if (meta[key] == JsonPrimitive(true)) "Yes" else "No"
        val value = meta.text(key)
        return options.find { stored(it) == value } ?: retired[value] ?: value
    }
}

@kotlinx.serialization.Serializable
data class PluginView(val type: String, val title: String, val days: Int, val fields: List<String>)

@kotlinx.serialization.Serializable
data class PagePlugin(
    val apiVersion: Int, val id: String, val name: String, val icon: String,
    val folder: String, val schedule: String, val template: String = "",
    val fields: List<PluginField> = emptyList(), val views: List<PluginView> = emptyList(),
    @kotlinx.serialization.Transient val choices: List<SettingItem> = emptyList()
) {
    val daily get() = schedule == "daily"

    fun summary(data: JsonObject): String = fields.mapNotNull { field ->
        if (field.checkbox) field.label.takeIf { data.meta[field.key] == JsonPrimitive(true) }
        else field.display(data.meta).takeIf { it.isNotBlank() }
    }.joinToString("  •  ")

    companion object {
        fun parse(raw: String): PagePlugin? = runCatching {
            require(raw.toByteArray().size <= 65536)
            val source = Json.parseToJsonElement(raw).jsonObject
            val plugin = Json.decodeFromJsonElement<PagePlugin>(source)
            with(plugin) {
                require(apiVersion in 1..2 && id.matches(validKey) && id !in setOf("tasks", "stats"))
                require(validLabel(name) && validLabel(folder) && icon in icons)
                require(schedule in setOf("note", "daily") && template.count { it == '\n' } < 10000)
                require(fields.size <= 12 && fields.distinctBy { it.key }.size == fields.size)
                if (apiVersion == 1) require("views" !in source && source.items("fields").none { "type" in it })
                for (field in fields) {
                    require(field.type.isEmpty() || (field.checkbox && field.options.isEmpty()))
                    require(field.key.matches(validKey) && field.key != "date" && validLabel(field.label))
                    require(field.options.size <= 32 && field.options.all(::validLabel))
                }
                require(views.size <= 4 && (views.isEmpty() || daily))
                for (view in views) {
                    require(view.type in setOf("chart", "table") && validLabel(view.title) && view.days in 1..31)
                    require(view.fields.isNotEmpty() && view.fields.distinct().size == view.fields.size)
                    require(view.fields.all { key ->
                        fields.any { it.key == key && (view.type != "chart" || it.checkbox) }
                    })
                }
            }
            plugin
        }.getOrNull()
    }
}

fun JsonObject.plugins(bundled: PagePlugin): Map<String, PagePlugin> {
    // Only pre-catalog vaults inherit the bundled Journal.
    val disabled = (get("disabledPlugins") as? JsonArray)?.filterIsInstance<JsonPrimitive>()
        ?.map { it.content }?.toSet().orEmpty()
    if ("pagePlugins" !in this && bundled.id !in disabled) return mapOf(bundled.id to bundled.configured(obj("pluginSettings").obj(bundled.id)))
    return buildMap {
        for ((id, raw) in obj("pagePlugins")) {
            if (id in disabled) continue
            val plugin = PagePlugin.parse(raw.toString()) ?: continue
            if (plugin.id == id) put(id, plugin.configured(obj("pluginSettings").obj(id)))
        }
    }
}

val JsonObject.pluginId get() = page.obj("properties").text("pluginId")
val JsonObject.meta get() = page.obj("properties").obj("kindMeta")

fun JsonObject.field(key: String, value: String) = field(key, JsonPrimitive(value))
fun JsonObject.field(key: String, value: JsonPrimitive): JsonObject {
    val properties = page.obj("properties").set("kindMeta", meta.set(key, value))
    return withPage(page.set("properties", properties))
}

// UUID v5 with the same namespace and names as desktop/src/extensions.rs.
internal fun dailyId(namespace: String, name: String): String {
    val uuid = UUID.fromString(namespace)
    val hash = MessageDigest.getInstance("SHA-1")
    hash.update(ByteBuffer.allocate(16).putLong(uuid.mostSignificantBits).putLong(uuid.leastSignificantBits).array())
    val bytes = hash.digest(name.toByteArray())
    bytes[6] = ((bytes[6].toInt() and 15) or 0x50).toByte()
    bytes[8] = ((bytes[8].toInt() and 63) or 0x80).toByte()
    val buf = ByteBuffer.wrap(bytes)
    return UUID(buf.long, buf.long).toString()
}

fun Replica.openPlugin(vault: String, plugin: PagePlugin, date: LocalDate): Pair<Replica, String> {
    val existing = if (!plugin.daily) null else rows.values.firstOrNull {
        val entry = it.current
        entry.text("vault") == vault && entry.isNote && entry.pluginId == plugin.id && entry.meta.text("date") == date.toString()
    }
    if (existing != null) return this to existing.current.page.text("id")

    val row = rows.getValue(vault)
    val folders = row.current.items("folders")
    val folderId = dailyId(vault, "${plugin.id}/folder")
    val folder = folders.find {
        it.text("id") == folderId || (it.text("parent").isEmpty() && it.text("name") == plugin.folder)
    }
    val next = if (folder != null) this else {
        val added = buildJsonObject {
            put("id", folderId)
            put("name", plugin.folder)
            put("parent", JsonNull)
        }
        val updated = row.current.set("folders", JsonArray(folders + added))
        copy(rows = rows + (vault to row.copy(current = updated)))
    }

    val id = if (plugin.daily) dailyId(vault, "${plugin.id}/$date") else UUID.randomUUID().toString()
    val data = note(vault, folder?.text("id") ?: folderId)
    val properties = buildJsonObject {
        put("pluginId", plugin.id)
        put("kind", if (plugin.id == JOURNAL) "journal" else plugin.id)
        putJsonObject("kindMeta") { if (plugin.daily) put("date", date.toString()) }
    }
    val page = data.page.set("id", id).set("title", if (plugin.daily) "${plugin.name} · $date" else plugin.name).set("properties", properties)
    val body = plugin.template.split('\n').mapIndexed { index, line ->
        block(line).set("id", dailyId(id, if (index == 0) "body" else "body/$index"))
    }
    return next.edit(data.withPage(page).withBlocks(body)) to id
}

// Calendar and openPlugin() both use the first matching entry in this vault.
fun Replica.pluginMonth(vault: String, plugin: PagePlugin, month: java.time.YearMonth): Map<LocalDate, JsonObject> {
    val hidden = rows[vault]?.current?.hiddenFolders().orEmpty()
    val entries = mutableMapOf<LocalDate, JsonObject>()
    for (row in rows.values) {
        val data = row.current
        if (data.text("vault") != vault || data.hiddenIn(hidden) || !data.isNote || data.pluginId != plugin.id) continue
        val day = runCatching { LocalDate.parse(data.meta.text("date")) }.getOrNull() ?: continue
        if (java.time.YearMonth.from(day) == month) {
            entries.putIfAbsent(day, data)
        }
    }
    return entries
}

// Monday first, including padding cells to keep every week aligned.
fun java.time.YearMonth.weeks(): List<List<LocalDate?>> {
    val offset = atDay(1).dayOfWeek.value - 1
    val count = ((offset + lengthOfMonth() + 6) / 7) * 7
    return List(count) { index ->
        val day = index - offset + 1
        if (isValidDay(day)) atDay(day) else null
    }.chunked(7)
}

// The open page wins over any duplicate legacy date. Missing rows are unlogged days.
data class HistoryDay(val date: LocalDate, val meta: JsonObject?)

fun Replica.history(plugin: PagePlugin, entry: JsonObject): List<HistoryDay> {
    val count = plugin.views.maxOfOrNull { it.days } ?: return emptyList()
    val end = runCatching { LocalDate.parse(entry.meta.text("date")) }.getOrNull() ?: return emptyList()
    val days = List(count) { end.minusDays(it.toLong()) }
    val dates = days.associateBy { it.toString() }
    val hidden = rows[entry.text("vault")]?.current?.hiddenFolders().orEmpty()
    val found = mutableMapOf(end to entry.meta)
    for (row in rows.values) {
        val item = row.current
        if (item.text("vault") != entry.text("vault") || item.hiddenIn(hidden) || !item.isNote || item.pluginId != plugin.id) continue
        val date = dates[item.meta.text("date")] ?: continue
        found.putIfAbsent(date, item.meta)
    }
    return days.map { HistoryDay(it, found[it]) }
}

fun List<HistoryDay>.completed(key: String) = count { it.meta?.get(key) == JsonPrimitive(true) }
