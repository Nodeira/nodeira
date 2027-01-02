package com.deranjer.nodeira.notes

import kotlinx.serialization.json.*

internal val colors = listOf("mint","amber","blue","rose")
internal val knownMarks = colors + listOf("bold","italic","code","strike","highlight-yellow")
internal val JsonObject.marks get() = (get("marks") as? JsonArray).orEmpty().map { (it as? JsonPrimitive)?.content.orEmpty() }
internal val JsonObject.depth get() = obj("props").text("indent").toIntOrNull()?.coerceIn(0,6) ?: 0
internal val JsonObject.numbered get() = text("kind") == "core.bullet" && "number" in obj("props")

internal fun numbers(blocks: List<JsonObject>): List<Int> {
    val count = IntArray(7)
    return blocks.map { b ->
        val level = b.depth
        count.fill(0,level+1)
        if (b.numbered) count[level]++ else count[level]=0
        count[level]
    }
}

internal fun JsonObject.formatRange(from: Int,to: Int,action: String,link: String = "", removeMark: Boolean? = null): JsonObject {
    if (!editable || text("kind")=="core.code" || from>=to || from<0 || to>words.length) return this
    if (action=="link" && link.isNotEmpty() && !validWebAddress(link)) return this
    val runs=items("content")
    var offset=0
    val pieces=mutableListOf<Pair<JsonObject,Boolean>>()
    for (run in runs) {
        val value=run.text("text")
        val start=(from-offset).coerceIn(0,value.length)
        val end=(to-offset).coerceIn(0,value.length)
        if(start>0) pieces+=run.set("text",value.take(start)) to false
        if(end>start) pieces+=run.set("text",value.substring(start,end)) to true
        if(end<value.length) pieces+=run.set("text",value.drop(end)) to false
        offset+=value.length
    }
    val remove=removeMark ?: pieces.filter { it.second }.all { action in it.first.marks }
    return set("content",JsonArray(pieces.map { (run,selected) ->
        when {
            !selected -> run
            action=="clear" -> JsonObject(run - "link" - "marks")
            action=="link" -> if(link.isEmpty()) JsonObject(run - "link") else run.set("link",link)
            else -> {
                val marks=run.marks.filterNot { it==action || it=="code" || action=="code" || (action in colors && it in colors) }.toMutableList()
                if(!remove) marks+=action
                if(marks.isEmpty()) JsonObject(run - "marks") else run.set("marks",JsonArray(marks.sorted().map(::JsonPrimitive)))
            }
        }
    }))
}

internal fun validWebAddress(url:String) = runCatching {
    val uri=java.net.URI(url)
    uri.scheme in listOf("https","http") && !uri.host.isNullOrEmpty() && uri.userInfo==null && uri.toASCIIString()==url
}.getOrDefault(false)

internal val extraKinds = linkedMapOf("table" to "Table","divider" to "Divider","toggle" to "Collapsible section",
    "canvas" to "Canvas","canvas-ref" to "Embed existing canvas","pdf" to "Embed PDF","task-summary" to "Task summary","insights" to "Page insights")
internal val blockChoices = linkedMapOf("paragraph" to "Paragraph", "h1" to "Heading 1", "h2" to "Heading 2",
    "h3" to "Heading 3", "h4" to "Heading 4","h5" to "Heading 5","h6" to "Heading 6",
    "bullet" to "Bullet list","ordered" to "Numbered list","check" to "Task list",
    "indent" to "Indent","outdent" to "Outdent","quote" to "Blockquote","callout" to "Callout","code" to "Code block")

internal fun figure(key:String, pdf:String=""):JsonObject {
    val kind=if(key=="task-summary") "core.task-summary" else "nodeira.$key"
    val props=buildJsonObject {
        when(key){
            "table"->put("rows",JsonArray(List(3){JsonArray(List(3){JsonPrimitive("")})}))
            "canvas"->put("cards",JsonArray(emptyList()))
            "toggle"->{put("summary","Details");put("body","")}
            "pdf"->put("pageId",pdf)
            "canvas-ref"->{put("pageId",pdf.substringBefore('/'));put("canvasId",pdf.substringAfter('/'))}
        }
    }
    return block().set("kind",kind).set("props",props)
}

internal fun JsonObject.blockFormat(key:String):JsonObject? {
    if(key=="indent" || key=="outdent") {
        if(text("kind") !in setOf("core.bullet","core.check"))return null
        return set("props",obj("props").set("indent",JsonPrimitive((depth+if(key=="indent")1 else -1).coerceIn(0,6))))
    }
    val kind=when(key){
        "quote","callout"->"paragraph"
        "ordered"->"bullet"
        else->if(key.startsWith("h"))"heading" else key
    }
    val changed=asKind("core.$kind")?:return null
    var props=JsonObject(changed.obj("props")-"number"-"decoration")
    if(kind!="bullet" && kind!="check")props=JsonObject(props-"indent")
    when(key) {
        "quote","callout"->props=props.set("decoration",key)
        "ordered"->props=props.set("number",JsonPrimitive(1))
        else->if(kind=="heading")props=props.set("level",JsonPrimitive(key.last().digitToInt()))
    }
    return changed.set("props",props)
}
