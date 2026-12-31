package com.deranjer.nodeira.notes

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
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
internal fun InlineTools(item:JsonObject,selection:TextRange,change:(JsonObject)->Unit){
    var dialog by remember {mutableStateOf("")}
    var url by remember { mutableStateOf("") }
    fun apply(key:String){
        change(item.formatRange(selection.min,selection.max,key,url))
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
internal fun BlockMenu(item:JsonObject, targets:List<JsonObject>,slash:Boolean,close:()->Unit,choose:(String,String)->Unit){
    var filter by remember {mutableStateOf("")}
    val pdfs=targets.filter{it.attachment.text("kind")=="Pdf"}
    var pdf by remember {mutableStateOf(false)}
    var canvas by remember {mutableStateOf(false)}
    AlertDialog(onDismissRequest=close,title={Text(if(pdf)"Embed PDF" else "Block commands")},text={
        Column{
            OutlinedTextField(filter,{filter=it},singleLine=true,placeholder={Text("Filter commands")})
            Column(Modifier.heightIn(max=370.dp).verticalScroll(rememberScrollState())){
                if(canvas){
                    Text("Choose a canvas in this vault")
                    for(doc in targets.filter{it.page.text("title").contains(filter,true)}){
                        doc.blocks.filter{it.text("kind")=="nodeira.canvas" && it.text("version")=="1"}.forEachIndexed{i,board->
                            TextButton({choose("canvas-ref",doc.page.text("id")+"/"+board.text("id"))}){
                                Text(if (doc.isCanvasPage) doc.page.text("title").ifBlank{"Untitled canvas"} else doc.page.text("title").ifBlank{"Untitled"}+" · Canvas "+(i+1))
                            }
                        }
                    }
                } else if(pdf){
                    if(pdfs.isEmpty()) Text("Add a PDF in Files first.")
                    pdfs.filter{it.attachment.text("name").contains(filter,true)}.forEach { doc->
                        TextButton({choose("pdf",doc.page.text("id"))}){Text(doc.attachment.text("name"))}
                    }
                } else {
                    for((key,label) in blockChoices+extraKinds) {
                        if(!label.contains(filter,true) && !key.contains(filter,true))continue
                        TextButton({if(key=="pdf"){pdf=true;filter=""}else if(key=="canvas-ref"){canvas=true;filter=""}else choose(key,"")},
                            enabled=key in extraKinds || item.blockFormat(key)!=null){Text(label)}
                    }
                    if(slash) TextButton({choose("literal","")}){Text("Type a slash")}
                }
            }
        }
    },confirmButton={TextButton(close){Text("Cancel")}})
}
