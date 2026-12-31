package com.deranjer.nodeira.notes

import java.util.UUID
import kotlinx.serialization.json.*

fun JsonObject.text(key: String): String = (this[key] as? JsonPrimitive)?.contentOrNull.orEmpty()
fun JsonObject.obj(key: String): JsonObject = this[key] as? JsonObject ?: JsonObject(emptyMap())
fun JsonObject.items(key: String): List<JsonObject> = (this[key] as? JsonArray)?.filterIsInstance<JsonObject>().orEmpty()
fun JsonObject.set(key: String, value: JsonElement) = JsonObject(this + (key to value))
fun JsonObject.set(key: String, value: String) = set(key, JsonPrimitive(value))

val JsonObject.page get() = obj("entry").obj("editor")
val JsonObject.blocks get() = page.items("blocks")
val JsonObject.pin get() = page.obj("properties").text("pinned") == "true"
val JsonObject.isNote get() = page.text("schemaVersion") == "1" && obj("entry")["file"].let { it == null || it == JsonNull }
val JsonObject.isVault get() = "entry" !in this
val JsonObject.words get() = items("content").joinToString("") { it.text("text") }
val JsonObject.editable get() = text("version") == "1" && text("kind") in
    listOf("core.paragraph", "core.check", "core.bullet", "core.heading", "core.code") &&
    items("content").all { it.text("type") == "text" && it.marks.all(knownMarks::contains) } && items("children").isEmpty()

fun JsonObject.withPage(editor: JsonObject) = set("entry", obj("entry").set("editor", editor))
fun JsonObject.withBlocks(blocks: List<JsonObject>) = withPage(page.set("blocks", JsonArray(blocks)))
fun JsonObject.togglePin() = withPage(page.set("properties", page.obj("properties").set("pinned", JsonPrimitive(!pin))))

private fun uuid() = UUID.randomUUID().toString()
private fun runOf(s: String) = buildJsonObject { put("type", "text"); put("text", s) }

fun block(s: String = "", task: Boolean = false) = buildJsonObject {
    put("id", uuid())
    put("kind", if (task) "core.check" else "core.paragraph")
    put("version", 1)
    putJsonObject("props") { if (task) put("checked", false) }
    putJsonArray("content") { if (s.isNotEmpty()) add(runOf(s)) }
    putJsonArray("children") {}
}

internal val JsonObject.isCanvasPage get() = page.obj("properties").text("pageType") == "canvas" &&
    blocks.singleOrNull()?.let { it.text("kind") == "nodeira.canvas" && it.text("version") == "1" &&
        it.items("content").isEmpty() && it.items("children").isEmpty() } == true

internal fun canvasPage(vault: String, folder: String?): JsonObject {
    val data = note(vault, folder).withBlocks(listOf(figure("canvas")))
    return data.withPage(data.page.set("properties", buildJsonObject { put("pageType", "canvas") }))
}

fun note(vault: String, folder: String?) = buildJsonObject {
    put("vault", vault)
    putJsonObject("entry") {
        put("folder", folder?.let(::JsonPrimitive) ?: JsonNull)
        put("file", JsonNull)
        putJsonObject("editor") {
            put("id", uuid())
            put("schemaVersion", 1)
            put("title", "")
            putJsonObject("properties") {}
            putJsonArray("blocks") { add(block()) }
        }
    }
}

// Preserve untouched formatted runs, links and extension fields on either side of an edit.
fun JsonObject.rewrite(next: String): JsonObject {
    val old = words
    if (!editable || old == next) return this
    var start = old.commonPrefixWith(next).length
    if (start > 0 && old[start - 1].isHighSurrogate()) start--
    var tail = old.substring(start).commonSuffixWith(next.substring(start)).length
    if (tail > 0 && old[old.length - tail].isLowSurrogate()) tail--
    val insert = next.substring(start, next.length - tail)
    val result = mutableListOf<JsonObject>()
    var offset = 0
    var done = false
    for (run in items("content")) {
        val s = run.text("text")
        val end = offset + s.length
        if (end <= start && (end != start || insert.isEmpty())) result += run
        else {
            val left = s.take((start - offset).coerceIn(0, s.length))
            val right = s.drop((old.length - tail - offset).coerceIn(0, s.length))
            val changed = left + (if (done) "" else insert) + right
            if (changed.isNotEmpty()) result += run.set("text", changed)
            done = true
        }
        offset = end
    }
    if (!done && insert.isNotEmpty()) result += runOf(insert)
    return set("content", JsonArray(result))
}

// Split typed or pasted newlines into siblings, retaining the original left-hand ID.
fun JsonObject.editBlock(index: Int, next: String): JsonObject {
    val original = blocks[index]
    if (!original.editable) return this
    val edited = original.rewrite(next)
    if (original.text("kind") == "core.code" || '\n' !in next)
        return withBlocks(blocks.toMutableList().apply { set(index, edited) })
    val siblings = mutableListOf(original)
    val runs = mutableListOf<JsonObject>()
    for (run in edited.items("content")) {
        run.text("text").split('\n').forEachIndexed { i, piece ->
            if (i > 0) {
                siblings[siblings.lastIndex] = siblings.last().set("content", JsonArray(runs.toList()))
                runs.clear()
                val next = if (original.text("kind") == "core.bullet") block().set("kind", "core.bullet")
                    else block(task = original.text("kind") == "core.check")
                siblings += next.set("props",JsonObject(next.obj("props") + original.obj("props").filterKeys { it=="indent" || it=="number" }))
            }
            if (piece.isNotEmpty()) runs += run.set("text", piece)
        }
    }
    siblings[siblings.lastIndex] = siblings.last().set("content", JsonArray(runs))
    return withBlocks(blocks.take(index) + siblings + blocks.drop(index + 1))
}

// Keep the original block identity, extension properties and formatted text runs.
internal fun JsonObject.asKind(kind: String): JsonObject? {
    if (!editable || kind !in setOf("core.paragraph", "core.check", "core.heading", "core.bullet", "core.code")) return null
    if (text("kind") == kind) return this
    if (kind == "core.code" && items("content").any { "link" in it || (it["marks"] as? JsonArray)?.isNotEmpty() == true }) return null
    if (text("kind") == "core.code" && '\n' in words) return null
    var props = obj("props")
    if (text("kind") == "core.check") props = JsonObject(props - "checked" - "nodeiraTask")
    if (text("kind") == "core.heading") props = JsonObject(props - "level")
    if (kind == "core.check") props = props.set("checked", JsonPrimitive(false))
    if (kind == "core.heading") props = props.set("level", JsonPrimitive(2))
    return set("kind", kind).set("props", props)
}

internal fun JsonObject.joinPrevious(index: Int): JsonObject? {
    val all = blocks
    val left = all.getOrNull(index - 1) ?: return null
    val right = all.getOrNull(index) ?: return null
    if (!left.editable || !right.editable || left.text("kind") == "core.code" || right.text("kind") == "core.code") return null
    // Unknown block metadata cannot safely move to the preceding sibling.
    if ((right.keys - setOf("id", "kind", "version", "props", "content", "children")).isNotEmpty() ||
        (right.obj("props").keys - setOf("checked", "level")).isNotEmpty()) return null
    val combined = left.set("content", JsonArray(left.items("content") + right.items("content")))
    return withBlocks(all.take(index - 1) + combined + all.drop(index + 1))
}
