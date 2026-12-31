package com.deranjer.nodeira.notes

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.*
import java.util.UUID
import kotlinx.serialization.json.*

data class SettingItem(
    val key: String, val name: String, val removed: Boolean = false,
    val kind: String = "habit", val options: String = ""
) : java.io.Serializable {
    val group get() = when (kind) { "habit" -> "checkboxes"; "mood" -> "moods"; else -> "fields" }
    val labels get() = options.split(',').map { it.trim() }
    fun validOptions() = kind != "choice" || (labels.size in 1..32 && labels.all(::validLabel) &&
        labels.distinctBy { it.lowercase() }.size == labels.size)
}

private fun JsonObject.customItems(kind: String, reserved: Set<String>): List<SettingItem> =
    keys.filter { key ->
        key.startsWith("custom_") && validKey.matches(key) && key !in reserved &&
            validLabel(obj(key).text("label"))
    }.sortedWith(compareBy<String> { obj(it).text("position").toLongOrNull() ?: 0L }.thenBy { it })
        .mapNotNull { key ->
            val item = obj(key)
            val type = if (kind == "field") item.text("type") else kind
            if (kind == "field" && type !in setOf("text", "choice", "checkbox")) return@mapNotNull null
            val options = (item["options"] as? JsonArray)?.filterIsInstance<JsonPrimitive>()
                ?.joinToString(", ") { it.content }.orEmpty()
            SettingItem(key, item.text("label"), item["removed"] == JsonPrimitive(true), type, options)
                .takeIf { it.validOptions() }
        }

private fun JsonObject.override(key: String, label: String, kind: String): SettingItem {
    val item = obj(key)
    return SettingItem(key, item.text("label").takeIf(::validLabel) ?: label,
        item["removed"] == JsonPrimitive(true), kind)
}

// Keep all user choices for review. Render only unique labels in stable order,
// even when concurrent additions cross the limit.
private fun List<SettingItem>.visible(limit: Int, reserved: List<String> = emptyList()): List<SettingItem> {
    val labels = reserved.mapTo(mutableSetOf()) { it.trim().lowercase() }
    return filter { !it.removed && labels.add(it.name.trim().lowercase()) }
        .take((limit - reserved.size).coerceAtLeast(0))
}

internal val PagePlugin.reviewSettings get() = choices.isNotEmpty() && !validSettings(choices)

private fun PagePlugin.journalSettings(settings: JsonObject, mood: PluginField): PagePlugin {
    val overrides = settings.obj("moods")
    val defaults = mood.options.map { overrides.override(it.lowercase(), it, "mood") }
    val moods = defaults + overrides.customItems("mood", defaults.map { it.key }.toSet())
    val active = moods.visible(32)
    val configured = mood.copy(
        options = active.map { it.name }, optionKeys = active.associate { it.name to it.key },
        retired = moods.filterNot { it in active }.associate { it.key to it.name })
    val extra = settings.obj("fields").customItems("field", fields.map { it.key }.toSet())
    val added = extra.visible(12, fields.map { it.label }).map {
        PluginField(it.key, it.name, if (it.kind == "choice") it.labels else emptyList(), it.kind)
    }
    return copy(choices = moods + extra, fields = fields.map { if (it.key == "mood") configured else it } + added)
}

fun PagePlugin.configured(settings: JsonObject): PagePlugin {
    if (id == JOURNAL) fields.find { it.key == "mood" && it.options.isNotEmpty() }?.let {
        return journalSettings(settings, it)
    }
    if (apiVersion != 2 || fields.isEmpty() || !fields.all { it.checkbox }) return this
    val overrides = settings.obj("checkboxes")
    val defaults = fields.map { overrides.override(it.key, it.label, "habit") }
    val additions = overrides.customItems("habit", defaults.map { it.key }.toSet())
    val all = defaults + additions
    val active = all.visible(12)
    val reports = views.mapNotNull { view ->
        val keys = view.fields.filter { key -> active.any { it.key == key } } +
            additions.filter { it in active }.map { it.key }
        if (keys.isEmpty()) null else view.copy(fields = keys)
    }
    return copy(choices = all, fields = active.map { PluginField(it.key, it.name, type = "checkbox") }, views = reports)
}

fun List<SettingItem>.validNames(limit: Int = 12): Boolean {
    val names = filterNot { it.removed }.map { it.name.trim() }
    return names.size <= limit && names.all(::validLabel) && names.distinctBy { it.lowercase() }.size == names.size
}

fun PagePlugin.validSettings(items: List<SettingItem>): Boolean {
    if (id != JOURNAL) return items.validNames()
    val moods = items.filter { it.kind == "mood" }
    val extra = items.filter { it.kind != "mood" && !it.removed }
    val builtIn = fields.filter { field -> choices.none { it.key == field.key && it.group == "fields" } }
    return moods.any { !it.removed } && moods.validNames(32) && extra.all { it.validOptions() } &&
        (extra + builtIn.map { SettingItem(it.key, it.label) }).validNames()
}

fun Replica.withSettings(vault: String, plugin: PagePlugin, items: List<SettingItem>): Replica {
    require(plugin.validSettings(items))
    val row = rows.getValue(vault)
    val settings = row.current.obj("pluginSettings")
    val existing = settings.obj(plugin.id)
    var updated = existing
    items.forEachIndexed { index, item ->
        val original = plugin.choices.find { it.key == item.key && it.group == item.group }
        if (original != item && !(original == null && item.removed)) {
            val changes = updated.obj(item.group)
            val position = changes.obj(item.key).text("position").toLongOrNull() ?: index.toLong()
            val value = buildJsonObject {
                put("label", item.name.trim().takeIf(::validLabel) ?: requireNotNull(original).name)
                put("removed", item.removed)
                put("position", position)
                if (item.group == "fields") {
                    put("type", item.kind)
                    if (item.kind == "choice") putJsonArray("options") {
                        (if (item.validOptions()) item else requireNotNull(original)).labels.forEach { add(it) }
                    }
                }
            }
            updated = updated.set(item.group, changes.set(item.key, JsonObject(changes.obj(item.key) + value)))
        }
    }
    return copy(rows = rows + (vault to row.copy(current = row.current.set("pluginSettings", settings.set(plugin.id, updated)))))
}

// Pending local changes win for the same key. Remote changes to other keys survive.
fun Row.mergeSettings(remote: JsonObject): JsonObject {
    var merged = remote.obj("pluginSettings")
    for ((id, _) in current.obj("pluginSettings")) {
        for (group in listOf("checkboxes", "moods", "fields")) {
            val before = base?.obj("pluginSettings")?.obj(id)?.obj(group)
            val changes = current.obj("pluginSettings").obj(id).obj(group).filter { (key, value) ->
                before?.get(key) != value
            }
            if (changes.isEmpty()) continue
            val plugin = merged.obj(id)
            val overlay = changes.mapValues { (key, value) ->
                JsonObject(plugin.obj(group).obj(key) + value.jsonObject)
            }
            merged = merged.set(id, plugin.set(group, JsonObject(plugin.obj(group) + overlay)))
        }
    }
    return if (merged.isEmpty()) remote else remote.set("pluginSettings", merged)
}

@Composable
fun PluginSettings(plugin: PagePlugin, vaultName: String, close: () -> Unit,
                   save: (PagePlugin, List<SettingItem>) -> Unit) {
    val original = remember { plugin }
    val baseline = rememberSaveable { ArrayList(plugin.choices) }
    if (baseline != plugin.choices || original != plugin) {
        AlertDialog(onDismissRequest = close,
            title = { Text("Settings changed") },
            text = { Text("Reopen settings to edit the latest version from your other device.") },
            confirmButton = { TextButton(close) { Text("Close") } })
        return
    }
    var items by rememberSaveable { mutableStateOf(original.choices) }
    val habits = plugin.id == "nodeira-habits"
    val journal = plugin.id == JOURNAL
    var fields by rememberSaveable { mutableStateOf(false) }
    val valid = original.validSettings(items)
    val scroll = rememberScrollState()
    var adding by remember { mutableStateOf(false) }
    LaunchedEffect(items.size) {
        if (adding) { scroll.scrollTo(scroll.maxValue); adding = false }
    }
    AlertDialog(onDismissRequest = close,
        title = {
            Column {
                Text(if (habits) "Manage habits" else if (journal) "Journal settings" else plugin.name)
                if (journal) Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    FilterChip(!fields, { fields = false }, { Text("Moods") })
                    FilterChip(fields, { fields = true }, { Text("Fields") })
                }
            }
        },
        text = {
            Column(Modifier.verticalScroll(scroll), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("$vaultName · Changes sync across devices. Restore a removed item to see its history.", color = Soft)
                if (plugin.reviewSettings) {
                    val count = plugin.choices.count { !it.removed }
                    Text(when {
                        journal -> "Review moods and fields. Restore a mood, rename duplicates or remove extra rows."
                        count > 12 -> "Showing ${plugin.fields.size} of $count. Keep up to 12 unique names. History is preserved."
                        else -> "Rename duplicate rows to show them in the tracker."
                    }, color = Peach)
                }
                if (journal && fields) Text("Mood and Listening to are built in. Add your own fields below.", color = Lavender)
                items.forEachIndexed { index, item ->
                    if (journal && fields != (item.group == "fields")) return@forEachIndexed
                    key(item.group, item.key) {
                        fun update(next: SettingItem) {
                            items = items.toMutableList().also { it[index] = next }
                        }
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            if (item.removed) {
                                Text(item.name, Modifier.weight(1f), color = Soft)
                                TextButton({ update(item.copy(removed = false)) }) { Text("Restore") }
                            } else {
                                OutlinedTextField(item.name, { update(item.copy(name = it)) },
                                    Modifier.weight(1f), singleLine = true, shape = shape,
                                    label = if (item.group == "fields") ({ Text(item.kind.replaceFirstChar { it.uppercase() }) }) else null,
                                    placeholder = { Text(if (habits) "Habit name" else "Name") })
                                Action(Icons.Outlined.RemoveCircleOutline, "Remove ${item.name}", Peach) {
                                    if (original.choices.none { it.key == item.key }) {
                                        items = items.filterNot { it.key == item.key }
                                    } else update(item.copy(removed = true))
                                }
                            }
                        }
                        if (!item.removed && item.kind == "choice") {
                            OutlinedTextField(item.options, { update(item.copy(options = it)) },
                                Modifier.fillMaxWidth(), label = { Text("Options, comma separated") },
                                placeholder = { Text("Low, Medium, High") }, shape = shape)
                        }
                    }
                }
                val types = when {
                    fields -> listOf("text", "choice", "checkbox")
                    journal -> listOf("mood")
                    else -> listOf("habit")
                }
                for (type in types) {
                    TextButton({
                        adding = true
                        items = items + SettingItem("custom_${UUID.randomUUID()}", "", kind = type)
                    }, enabled = when (type) {
                        "mood" -> items.count { !it.removed && it.kind == "mood" } < 32
                        "habit" -> items.count { !it.removed } < 12
                        else -> items.count { !it.removed && it.group == "fields" } < 10
                    }) {
                        Icon(Icons.Outlined.Add, null)
                        Text("Add " + if (journal || habits) type else "checkbox")
                    }
                }
                if (!valid) Text(if (journal) "Keep 1–32 moods and up to 12 fields. Use unique, nonempty names and options (80 UTF-8 bytes each)." else "Use up to 12 unique names, each 1–80 UTF-8 bytes.", color = Peach)
            }
        },
        confirmButton = { Button({ save(original, items) }, enabled = valid && items != original.choices) { Text("Save") } },
        dismissButton = { TextButton(close) { Text("Cancel") } })
}
