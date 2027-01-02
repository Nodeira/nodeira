package com.deranjer.nodeira.notes

import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.compose.foundation.*
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.*
import kotlinx.serialization.json.*

@Composable
private fun PdfPreview(book: Notebook, data:JsonObject) {
    val bitmap by produceState<Bitmap?>(null,data.page.text("id")){
        value=withContext(Dispatchers.IO){
            runCatching {
                ParcelFileDescriptor.open(book.attachmentFile(data),ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
                    PdfRenderer(fd).use { pdf -> pdf.openPage(0).use { page ->
                        val h=(800L*page.height/page.width).coerceIn(1,1600).toInt()
                        Bitmap.createBitmap(800,h,Bitmap.Config.ARGB_8888).also {
                            it.eraseColor(android.graphics.Color.WHITE)
                            page.render(it,null,null,PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                        }
                    }}
                }
            }.getOrNull()
        }
    }
    bitmap?.let { Image(it.asImageBitmap(),"PDF first page",Modifier.fillMaxWidth().heightIn(max=360.dp)) }
}

@Composable
private fun GridEditor(props:JsonObject,change:(JsonObject)->Unit){
    val rows=props["rows"] as? JsonArray?:return
    val width=(rows.firstOrNull() as? JsonArray)?.size?:return
    if(width==0 || rows.any { it !is JsonArray || it.size!=width || it.any { cell->cell !is JsonPrimitive || !cell.isString } })return
    var selected by remember { mutableStateOf(0 to 0) }
    val row=selected.first.coerceIn(rows.indices)
    val col=selected.second.coerceIn(0 until width)
    fun update(action:(MutableList<MutableList<JsonElement>>)->Unit){
        val next=rows.map{it.jsonArray.toMutableList()}.toMutableList()
        action(next)
        change(props.set("rows",JsonArray(next.map(::JsonArray))))
    }
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val cellWidth = (maxWidth / width).coerceAtLeast(116.dp)
        Column(Modifier.horizontalScroll(rememberScrollState())) {
            rows.forEachIndexed { i, r ->
                Row(Modifier.height(IntrinsicSize.Min)) {
                    r.jsonArray.forEachIndexed { j, cell ->
                        val header = i == 0
                        BasicTextField(cell.jsonPrimitive.content, { text -> update { it[i][j] = JsonPrimitive(text) } },
                            Modifier.width(cellWidth).fillMaxHeight().heightIn(min = 48.dp)
                                .background(if (header) Green else Night)
                                .border(0.5.dp, Edge)
                                .onFocusChanged { if (it.isFocused) selected = i to j }
                                .padding(12.dp),
                            textStyle = LocalTextStyle.current.copy(color = if (header) Mint else Ink, fontSize = 16.sp,
                                fontWeight = if (header) FontWeight.SemiBold else FontWeight.Normal),
                            cursorBrush = SolidColor(Mint), maxLines = 6,
                            decorationBox = { field ->
                                Box(contentAlignment = Alignment.CenterStart) {
                                    if (cell.jsonPrimitive.content.isEmpty()) Text(if (header) "Heading" else "Cell", color = Soft)
                                    field()
                                }
                            })
                    }
                }
            }
        }
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Action(Icons.Outlined.TableRows, "Insert row", Mint) {
            update { it.add(row+1, MutableList<JsonElement>(width) { JsonPrimitive("") }) }
        }
        Action(Icons.Outlined.ViewColumn, "Insert column", Mint) {
            update { it.forEach { r -> r.add(col+1, JsonPrimitive("")) } }
        }
        Spacer(Modifier.weight(1f))
        Text("${rows.size} × $width", color = Soft, fontSize = 13.sp)
        var menu by remember { mutableStateOf(false) }
        Box {
            Action(Icons.Outlined.MoreVert, "Table actions") { menu = true }
            DropdownMenu(menu, { menu = false }) {
                DropdownMenuItem(text = { Text("Delete row ${row+1}") }, enabled = rows.size > 1,
                    onClick = { menu = false; update { it.removeAt(row) } })
                DropdownMenuItem(text = { Text("Delete column ${col+1}") }, enabled = width > 1,
                    onClick = { menu = false; update { it.forEach { r -> r.removeAt(col) } } })
            }
        }
    }
}

@Composable
internal fun RichFigure(book:Notebook,vault:String,item:JsonObject,blocks:List<JsonObject>,targets:List<JsonObject>,open:(String)->Unit,standalone:Boolean,change:(JsonObject?)->Unit){
    val kind=item.text("kind")
    val key=kind.substringAfter(".")
    if(item.text("version")!="1" || key !in extraKinds || kind!=(if(key=="task-summary")"core." else "nodeira.")+key ||
        item.items("children").isNotEmpty() || item.items("content").isNotEmpty()){
        Text(item.words.ifBlank { kind }+" · Protected block",color=Soft)
        return
    }
    val props=item.obj("props")
    fun set(value:JsonObject)=change(item.set("props",value))
    if (standalone && key == "canvas") {
        Board(book, vault, props, targets, open, ::set, dedicated = true)
        return
    }
    Column(Modifier.fillMaxWidth().padding(vertical=6.dp).background(Panel,shape).padding(10.dp)){
        when(key){
            "table"->GridEditor(props,::set)
            "canvas"->Board(book,vault,props,targets,open,::set)
            "canvas-ref"->{
                val source=targets.find{it.page.text("id")==props.text("pageId")}
                val board=source?.blocks?.find{it.text("id")==props.text("canvasId") && it.text("kind")=="nodeira.canvas" && it.text("version")=="1"}
                if(board==null)Text("Canvas unavailable") else {
                    Board(book, vault, board.obj("props"), targets, open, {}, readonly = true,
                        sourceTitle = source.page.text("title"), openSource = { open(props.text("pageId")) })
                }
            }
            "toggle"->{
                var expanded by remember {mutableStateOf(true)}
                TextButton({expanded=!expanded}) {Text((if(expanded)"▾ " else "▸ ")+props.text("summary"))}
                if(expanded){
                    OutlinedTextField(props.text("summary"),{set(props.set("summary",it))},Modifier.fillMaxWidth(),label={Text("Title")})
                    OutlinedTextField(props.text("body"),{set(props.set("body",it))},Modifier.fillMaxWidth(),label={Text("Details")})
                }
            }
            "pdf"->{
                val pdf=targets.find{it.attachment.text("kind")=="Pdf" && it.page.text("id")==props.text("pageId")}
                if(pdf==null) Text("PDF unavailable") else {
                    PdfPreview(book,pdf)
                    TextButton({open(pdf.page.text("id"))}){Text("Open "+pdf.attachment.text("name"))}
                }
            }
            "task-summary"->{
                val tasks=blocks.filter{it.text("kind")=="core.check"}
                Text("${tasks.count{it.obj("props").text("checked")=="true"}} / ${tasks.size} tasks completed")
            }
            "insights"->{
                val count=blocks.sumOf { it.words.split(Regex("\\s+")).count(String::isNotBlank) }
                Text("$count words · ${blocks.size} blocks")
            }
            "divider"->HorizontalDivider()
        }
        if (!standalone) {
            var confirm by remember { mutableStateOf(false) }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(if (key == "canvas-ref") "Linked canvas" else extraKinds[key].orEmpty(),
                    Modifier.weight(1f), color = Soft, fontSize = 13.sp)
                Action(Icons.Outlined.DeleteOutline, "Remove block") { confirm = true }
            }
            if (confirm) AlertDialog(onDismissRequest = { confirm = false }, title = { Text("Remove this block?") },
                text = { Text(if (key == "canvas-ref") "The original canvas will stay in this vault." else "You can undo this change in the editor.") },
                confirmButton = { Button({ confirm = false; change(null) }) { Text("Remove") } },
                dismissButton = { OutlinedButton({ confirm = false }) { Text("Cancel") } })
        }
    }
}
