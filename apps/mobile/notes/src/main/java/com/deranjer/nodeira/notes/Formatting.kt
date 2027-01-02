package com.deranjer.nodeira.notes

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.List
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.*

internal fun JsonObject.richText() = VisualTransformation { source ->
    val formatted=buildAnnotatedString {
        append(source)
        var start=0
        for(run in items("content")){
            val end=(start+run.text("text").length).coerceAtMost(source.length)
            val marks=run.marks
            val lines=mutableListOf<TextDecoration>()
            if("strike" in marks)lines+=TextDecoration.LineThrough
            if("link" in run)lines+=TextDecoration.Underline
            if(end>start)addStyle(SpanStyle(
                fontWeight=if("bold" in marks) FontWeight.Bold else null,
                fontStyle=if("italic" in marks) FontStyle.Italic else null,
                fontFamily=if("code" in marks)FontFamily.Monospace else null,
                color=when {
                    "mint" in marks || "link" in run->Mint
                    "blue" in marks->Color(0xff98c4ff)
                    "amber" in marks->Peach
                    "rose" in marks->Color(0xffff9aab)
                    else->Color.Unspecified
                },
                background=when {
                    "highlight-yellow" in marks->Color(0xff675520)
                    "code" in marks->Panel
                    else->Color.Unspecified
                },
                textDecoration=if(lines.isEmpty())null else TextDecoration.combine(lines)
            ),start,end)
            start=end
        }
    }
    TransformedText(formatted,OffsetMapping.Identity)
}

@Composable
internal fun InlineTools(item:JsonObject,selection:TextRange,applyRange:((String,String)->Unit)? = null,change:(JsonObject)->Unit){
    var dialog by remember {mutableStateOf("")}
    var url by remember { mutableStateOf("") }
    fun apply(key:String){
        if (applyRange != null) applyRange(key,url) else change(item.formatRange(selection.min,selection.max,key,url))
        dialog=""
    }
    Action(Icons.Outlined.FormatBold,"Bold"){apply("bold")}
    Action(Icons.Outlined.FormatItalic,"Italic"){apply("italic")}
    Action(Icons.Outlined.StrikethroughS,"Strikethrough"){apply("strike")}
    Action(Icons.Outlined.Code,"Inline code"){apply("code")}
    Action(Icons.Outlined.Highlight,"Highlight"){apply("highlight-yellow")}
    Action(Icons.Outlined.FormatColorText,"Text color"){dialog="Color"}
    Action(Icons.Outlined.Link,"Link"){
        var offset=0
        url=item.items("content").firstOrNull { offset+=it.text("text").length;offset>selection.min }?.text("link").orEmpty()
        dialog="Link"
    }
    Action(Icons.Outlined.FormatClear,"Clear formatting"){apply("clear")}
    if(dialog=="Color")AlertDialog(onDismissRequest={dialog=""},title={Text("Text color")},text={
        Column{colors.forEach{color->TextButton({apply(color)}){Text(color.replaceFirstChar(Char::uppercase))}}}
    },confirmButton={TextButton({dialog=""}){Text("Cancel")}})
    if(dialog=="Link"){
        val context=androidx.compose.ui.platform.LocalUriHandler.current
        AlertDialog(onDismissRequest={dialog=""},title={Text("Web address")},text={
            Column{
                OutlinedTextField(url,{url=it},singleLine=true,placeholder={Text("https://")})
                if(validWebAddress(url))TextButton({runCatching{context.openUri(url)}}){Text("Open link")}
            }
        },confirmButton={TextButton({apply("link")},enabled=url.isEmpty()||validWebAddress(url)){
            Text(if(url.isEmpty())"Remove link" else "Apply")
        }},dismissButton={TextButton({dialog=""}){Text("Cancel")}})
    }
}

@Composable
internal fun BlockMenu(item: JsonObject, targets: List<JsonObject>, slash: Boolean, close: () -> Unit,
    choose: (String,String) -> Unit) {
    var filter by remember { mutableStateOf("") }
    var picker by remember { mutableStateOf("") }
    val groups = linkedMapOf(
        "Insert" to extraKinds.keys.toList(),
        "Text" to listOf("paragraph","quote","callout","code"),
        "Lists" to listOf("bullet","ordered","check","indent","outdent"),
        "Headings" to (1..6).map { "h$it" }
    )
    ActionSheet(when (picker) { "pdf" -> "Embed PDF"; "canvas-ref" -> "Link canvas"; else -> "Block commands" }, close) {
        OutlinedTextField(filter, { filter = it }, Modifier.fillMaxWidth(), singleLine = true,
            leadingIcon = { Icon(Icons.Outlined.Search, null) }, placeholder = { Text(if (picker.isEmpty()) "Find a command" else "Search this vault") })
        if (picker.isNotEmpty()) {
            val choices = targets.flatMap { doc ->
                val id = doc.page.text("id")
                if (picker == "pdf") {
                    if (doc.attachment.text("kind") == "Pdf") listOf(id to doc.attachment.text("name")) else emptyList()
                } else doc.blocks.filter { it.text("kind") == "nodeira.canvas" && it.text("version") == "1" }
                    .mapIndexed { i, board -> "$id/${board.text("id")}" to
                        (doc.displayName + if (doc.isCanvasPage) "" else " · Canvas ${i+1}") }
            }.filter { it.second.contains(filter, true) }
            if (choices.isEmpty()) Text("No matching files in this vault", color = Soft)
            for ((id, label) in choices) OutlinedButton({ choose(picker, id) }, Modifier.fillMaxWidth()) { Text(label) }
            OutlinedButton({ picker = ""; filter = "" }) { Text("Back to commands") }
        } else {
            for ((heading, keys) in groups) {
                val visible = keys.filter { it.contains(filter,true) || (blockChoices[it] ?: extraKinds[it]).orEmpty().contains(filter,true) }
                if (visible.isEmpty()) continue
                SectionLabel(heading)
                for (key in visible) {
                    val icon = when (key) {
                        "canvas" -> Icons.Outlined.Dashboard
                        "canvas-ref" -> Icons.Outlined.Link
                        "pdf" -> Icons.Outlined.PictureAsPdf
                        "table" -> Icons.Outlined.GridOn
                        "divider" -> Icons.Outlined.HorizontalRule
                        "toggle" -> Icons.Outlined.ExpandMore
                        "code" -> Icons.Outlined.Code
                        "quote" -> Icons.Outlined.FormatQuote
                        "callout" -> Icons.Outlined.Info
                        "task-summary", "check" -> Icons.Outlined.CheckBox
                        "insights" -> Icons.Outlined.BarChart
                        "bullet", "ordered", "indent", "outdent" -> Icons.AutoMirrored.Outlined.List
                        else -> Icons.Outlined.Title
                    }
                    val enabled = key in extraKinds || item.blockFormat(key) != null
                    Row(Modifier.fillMaxWidth().background(Night, shape).clickable(enabled = enabled) {
                        if (key in listOf("pdf","canvas-ref")) { picker = key; filter = "" } else choose(key,"")
                    }.padding(13.dp), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                        Icon(icon, null, Modifier.size(21.dp), tint = if (enabled) Mint else Soft)
                        Text((blockChoices[key] ?: extraKinds[key]).orEmpty(), Modifier.padding(start = 12.dp),
                            color = if (enabled) Ink else Soft)
                    }
                }
            }
            if (slash) OutlinedButton({ choose("literal","") }) { Text("Type a slash") }
        }
    }
}
