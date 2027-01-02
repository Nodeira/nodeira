package com.deranjer.nodeira.notes

import android.content.ClipData
import android.content.ClipboardManager
import kotlinx.serialization.json.*
import org.xml.sax.Attributes
import org.xml.sax.helpers.DefaultHandler
import javax.xml.parsers.SAXParserFactory

internal typealias Lines = List<List<JsonObject>>
internal val Lines.plain get() = joinToString("\n") { line -> line.joinToString("") { it.text("text") } }

private val tags = mapOf("bold" to "strong", "italic" to "em", "strike" to "s",
    "code" to "code", "highlight-yellow" to "mark")
private fun String.escaped() = replace("&","&amp;").replace("<","&lt;").replace(">","&gt;").replace("\"","&quot;")

// Use the same portable subset as the browser. Never export block IDs, task data or plugin fields.
internal fun Lines.clipHtml() = joinToString("") { line ->
    val body = line.joinToString("") { run ->
        var value = run.text("text").escaped()
        tags.forEach { (mark, tag) -> if (mark in run.marks) value = "<$tag>$value</$tag>" }
        colors.firstOrNull { it in run.marks }?.let { value = "<span data-nodeira-color=\"$it\">$value</span>" }
        run.text("link").takeIf(::validWebAddress)?.let { value = "<a href=\"${it.escaped()}\">$value</a>" }
        value
    }
    "<div>${body.ifEmpty { "<br/>" }}</div>"
}

private fun textRun(value: String, marks: List<String> = emptyList(), link: String = "") = buildJsonObject {
    put("type", "text"); put("text", value)
    if (marks.isNotEmpty()) put("marks", JsonArray(marks.map(::JsonPrimitive)))
    if (link.isNotEmpty()) put("link", link)
}

internal fun readClip(plain: String, html: String?): Lines {
    val fallback = plain.split('\n').map { if (it.isEmpty()) emptyList() else listOf(textRun(it)) }
    if (html == null || html.length > 4*1024*1024 || "<!" in html || "<?" in html) return fallback
    return runCatching {
        val rows = mutableListOf<MutableList<JsonObject>>()
        val stack = mutableListOf<Pair<String, String>>()
        var nodes = 0
        val handler = object : DefaultHandler() {
            override fun startElement(uri: String, local: String, name: String, attrs: Attributes) {
                require(stack.size < 64 && ++nodes < 50000)
                val tag = name.lowercase()
                if (tag in listOf("div","p","li")) rows.add(mutableListOf())
                stack.add(tag to when(tag) {
                    "a" -> attrs.getValue("href").orEmpty().takeIf(::validWebAddress).orEmpty()
                    "span" -> attrs.getValue("data-nodeira-color").orEmpty().takeIf { it in colors }.orEmpty()
                    "b" -> "bold"
                    "i" -> "italic"
                    "del", "strike" -> "strike"
                    "div", "p", "li", "br", "root" -> ""
                    else -> tags.entries.first { it.value == tag }.key
                })
            }
            override fun endElement(uri: String, local: String, name: String) { stack.removeAt(stack.lastIndex) }
            override fun characters(ch: CharArray, start: Int, length: Int) {
                if (rows.isEmpty()) rows.add(mutableListOf())
                val marks = stack.map { it.second }.filter { it in knownMarks }.distinct().sorted()
                val link = stack.lastOrNull { it.first == "a" }?.second.orEmpty()
                rows.last().add(textRun(String(ch, start, length), if ("code" in marks) listOf("code") else marks, link))
            }
        }
        val xml = "<root>" + html.replace("<br>", "<br/>").replace("&nbsp;", "&#160;") + "</root>"
        SAXParserFactory.newInstance().newSAXParser().parse(xml.byteInputStream(), handler)
        require(rows.plain == plain && rows.none { line -> line.any { '\n' in it.text("text") } })
        rows.toList()
    }.getOrDefault(fallback)
}

internal fun ClipboardManager.putLines(lines: Lines) {
    setPrimaryClip(ClipData.newHtmlText("Nodeira", lines.plain, lines.clipHtml()))
}

internal fun ClipboardManager.lines(): Lines? {
    val item = primaryClip?.getItemAt(0) ?: return null
    val text = item.text?.toString()?.replace("\r\n","\n") ?: return null
    if (text.isEmpty() || text.length > 4*1024*1024 || text.count { it == '\n' } > 9999) return null
    return readClip(text, item.htmlText)
}

internal fun JsonObject.sliceRuns(from: Int, to: Int): List<JsonObject> {
    var offset = 0
    return items("content").mapNotNull { run ->
        val s = run.text("text")
        val left = (from - offset).coerceIn(0, s.length)
        val right = (to - offset).coerceIn(0, s.length)
        offset += s.length
        if (left < right) run.set("text", s.substring(left, right)) else null
    }
}

internal class TextSection(val first: Int, val items: List<JsonObject>) {
    val text = items.joinToString("\n") { it.words }
    private val starts = items.runningFold(0) { n, b -> n + b.words.length + 1 }
    fun start(index: Int) = starts[index - first]
    fun index(offset: Int) = starts.binarySearch(offset).let { if (it >= 0) it else -it-2 }
    fun slice(a: Int, b: Int): Lines = (index(a)..index(b)).map { i ->
        items[i].sliceRuns(a - starts[i], b - starts[i])
    }

    fun replace(data: JsonObject, a: Int, b: Int, incoming: Lines): JsonObject? {
        if (a !in 0..text.length || b !in a..text.length || incoming.isEmpty()) return null
        val left = index(a)
        val right = index(b)
        val source = items[left]
        val end = items[right]
        // Joining through a scheduled task or unknown extension would silently delete metadata.
        if ((left+1..right).any { i ->
            val block = items[i]
            block.schedule != null || (block.obj("props").keys - setOf("checked","indent","number","level","decoration")).isNotEmpty() ||
                (block.keys - setOf("id","props","version","children","kind","content")).isNotEmpty()
        }) return null
        val prefix = source.sliceRuns(0, a - starts[left])
        val suffix = end.sliceRuns(b - starts[right], end.words.length)
        val replacement = incoming.mapIndexed { n, runs ->
            val base = when {
                n == 0 -> source
                n == incoming.lastIndex && left != right -> end
                source.text("kind") in listOf("core.check", "core.bullet") -> {
                    val fresh = block(task = source.text("kind") == "core.check").set("kind", source.text("kind"))
                    fresh.set("props", JsonObject(fresh.obj("props") + source.obj("props").filterKeys { it in listOf("indent","number") }))
                }
                else -> block()
            }
            val content = (if (n == 0) prefix else emptyList()) + runs + (if (n == incoming.lastIndex) suffix else emptyList())
            base.set("content", JsonArray(content))
        }
        return data.withBlocks(data.blocks.take(first + left) + replacement + data.blocks.drop(first + right + 1))
    }
}

internal fun List<JsonObject>.section(at: Int): TextSection? {
    fun usable(i: Int) = getOrNull(i)?.let { it.editable && it.text("kind") != "core.code" } == true
    if (!usable(at)) return null
    var start = at
    var last = at
    while (usable(start-1)) start--
    while (usable(last+1)) last++
    return TextSection(start, subList(start, last+1))
}
