package com.deranjer.nodeira.notes

import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectDragGestures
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
private fun Board(book:Notebook,vault:String,props: JsonObject,targets:List<JsonObject>,open:(String)->Unit,change:(JsonObject)->Unit,readonly:Boolean=false) {
    var full by remember { mutableStateOf(false) }
    val owner = rememberCoroutineScope()
    val current by rememberUpdatedState(props)
    val save by rememberUpdatedState(change)
    val choose=androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.OpenDocument()){uri->
        if(uri!=null)book.canvasImage(vault,uri){id->
            if (!owner.isActive) return@canvasImage
            val cards=current.items("cards")
            val card=buildJsonObject{
                put("id",java.util.UUID.randomUUID().toString())
                put("pageId",id);put("label","");put("width",340);put("height",240)
                put("x",25+cards.size%4*240);put("y",25+cards.size/4%4*115)
            }
            save(current.set("cards",JsonArray(cards+card)))
        }
    }
    @Composable fun content(){
        Row{
            OutlinedButton({full=!full}){Text(if(full)"Exit full screen" else "Full screen")}
            if(!readonly)OutlinedButton({choose.launch(arrayOf("image/*"))}){Text("+ Image")}
        }
        Box(Modifier.fillMaxWidth().aspectRatio(2f).background(Edge,shape)){
            Cards(book,props,targets,open,change,readonly)
        }
    }
    if(full)androidx.compose.ui.window.Dialog({full=false},properties=androidx.compose.ui.window.DialogProperties(usePlatformDefaultWidth=false)){
        Surface(Modifier.fillMaxSize()){
            Column(Modifier.safeDrawingPadding().verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState()).widthIn(min=760.dp,max=1440.dp)){content()}
        }
    }else content()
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
    Column(Modifier.horizontalScroll(rememberScrollState())) {
        rows.forEachIndexed { i,r -> Row {
            r.jsonArray.forEachIndexed { j,cell ->
                OutlinedTextField(cell.jsonPrimitive.content,{ text->update {it[i][j]=JsonPrimitive(text)} },
                    Modifier.width(146.dp).onFocusChanged {if(it.isFocused)selected=i to j},
                    placeholder={Text(if(i==0)"Heading" else "Cell")},maxLines=6)
            }
        }}
    }
    Row(Modifier.horizontalScroll(rememberScrollState())){
        TextButton({update{it.add(row+1,MutableList<JsonElement>(width){JsonPrimitive("")})}}){Text("+ Row")}
        TextButton({update{it.forEach{r->r.add(col+1,JsonPrimitive(""))}}}){Text("+ Column")}
        TextButton({update{it.removeAt(row)}},enabled=rows.size>1){Text("Delete row")}
        TextButton({update{it.forEach{r->r.removeAt(col)}}},enabled=width>1){Text("Delete column")}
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
    Column(Modifier.fillMaxWidth().padding(vertical=6.dp).background(Panel,shape).padding(10.dp)){
        when(key){
            "table"->GridEditor(props,::set)
            "canvas"->Board(book,vault,props,targets,open,::set)
            "canvas-ref"->{
                val source=targets.find{it.page.text("id")==props.text("pageId")}
                val board=source?.blocks?.find{it.text("id")==props.text("canvasId") && it.text("kind")=="nodeira.canvas" && it.text("version")=="1"}
                if(board==null)Text("Canvas unavailable") else {
                    TextButton({open(props.text("pageId"))}){Text("Open "+source.page.text("title").ifEmpty{"canvas"})}
                    Board(book,vault,board.obj("props"),targets,open,{},true)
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
        if (!standalone) TextButton({change(null)}){Text("Remove "+extraKinds[key],color=Soft)}
    }
}

@Composable
private fun BoxScope.Cards(book:Notebook,props:JsonObject,targets:List<JsonObject>,open:(String)->Unit,change:(JsonObject)->Unit,readonly:Boolean) {
    val cards=props.items("cards")
    var selected by remember {mutableStateOf<JsonObject?>(null)}
    fun save(card: JsonObject?) {
        val id=selected?.text("id")?:return
        val list=cards.toMutableList()
        val index=list.indexOfFirst{it.text("id")==id}
        if(card==null) {
            if(index>=0)list.removeAt(index)
            for(i in list.indices)if(list[i].text("to")==id)list[i]=list[i].set("to","")
        } else if(index<0)list+=card else list[index]=card
        val next=props.set("cards",JsonArray(list))
        change(if (card==null) next.set("connections",JsonArray(props.items("connections").filter {
            it.text("source")!=id && it.text("target")!=id
        })) else next)
        selected=null
    }
    fun JsonObject.coord(key:String) = text(key).toIntOrNull()?.toFloat() ?: 0f
    fun JsonObject.width() = text("width").toIntOrNull()?.coerceAtLeast(1) ?: if(text("group")=="true")450 else 220
    fun JsonObject.height() = text("height").toIntOrNull()?.coerceAtLeast(1) ?: if(text("group")=="true")220 else 90
    val left = minOf(0f,cards.minOfOrNull{it.coord("x")}?:0f)
    val top = minOf(0f,cards.minOfOrNull{it.coord("y")}?:0f)
    val right = maxOf(1000f,cards.maxOfOrNull{it.coord("x")+it.width()}?:0f)
    val bottom = maxOf(500f,cards.maxOfOrNull{it.coord("y")+it.height()}?:0f)
    val span = maxOf(right-left,2f*(bottom-top))
    fun JsonObject.origin()=Offset(coord("x")-left,coord("y")-top)
    fun JsonObject.center()=origin()+Offset(width()/2f,height()/2f)
    val byId = cards.associateBy { it.text("id") }
    Canvas(Modifier.matchParentSize()){
        val scale=size.width/span
        fun connect(from:JsonObject?,to:JsonObject?) {
            if(from!=null&&to!=null)drawLine(Mint,from.center()*scale,to.center()*scale,2f)
        }
        for(c in cards)connect(c,byId[c.text("to")])
        for(edge in props.items("connections"))connect(byId[edge.text("source")],byId[edge.text("target")])
    }
    BoxWithConstraints(Modifier.fillMaxWidth().aspectRatio(2f)) {
        val unit=maxWidth/span
        val pixels=with(androidx.compose.ui.platform.LocalDensity.current){unit.toPx()}
        for(c in cards.sortedByDescending{it.text("group")=="true"})key(c.text("id")){
            val group=c.text("group")=="true"
            val w=c.width()
            val h=c.height()
            var point by remember(c,left,top){mutableStateOf(c.origin())}
            val currentSave by rememberUpdatedState<(JsonObject)->Unit> {card->selected=c;save(card)}
            Box(Modifier.offset(unit*point.x,unit*point.y).size(unit*w,unit*h)
                .background(if(group)Mint.copy(alpha=.16f) else Panel,shape).border(1.dp,Mint,shape)
                .clickable(enabled=!readonly){selected=c}
                .pointerInput(c,pixels){
                    if(readonly)return@pointerInput
                    detectDragGestures(onDragEnd={
                        currentSave(c.set("x",JsonPrimitive((point.x+left).toInt())).set("y",JsonPrimitive((point.y+top).toInt())))
                    },onDragCancel={point=c.origin()}){event,delta->
                        event.consume()
                        val next=point+delta/pixels
                        point=next
                    }
                }.padding(horizontal=6.dp,vertical=3.dp)){
                val image=targets.find{it.page.text("id")==c.text("pageId")&&it.attachment.text("kind")=="Image"}
                if(image!=null){
                    val preview by produceState<Bitmap?>(null,image.page.text("id")){
                        value=withContext(Dispatchers.IO){
                            runCatching{
                                val source=android.graphics.ImageDecoder.createSource(book.attachmentFile(image))
                                android.graphics.ImageDecoder.decodeBitmap(source){decoder,info,_->
                                    decoder.setTargetSampleSize((maxOf(info.size.width,info.size.height)/640).coerceAtLeast(1))
                                }
                            }.getOrNull()
                        }
                    }
                    preview?.let{Image(it.asImageBitmap(),image.displayName,Modifier.fillMaxSize())}
                }
                Text(c.text("label"),color=Ink,style=MaterialTheme.typography.labelSmall,maxLines=2)
            }
        }
    }
    if(!readonly) TextButton(onClick={selected=buildJsonObject {
        put("id",java.util.UUID.randomUUID().toString());put("x",25+cards.size%4*240);put("y",25+cards.size/4%4*115)
    }},modifier=Modifier.align(androidx.compose.ui.Alignment.BottomEnd)){Text("+ Card")}
    selected?.let { original ->
        var card by remember(original){mutableStateOf(original)}
        val uri=androidx.compose.ui.platform.LocalUriHandler.current
        AlertDialog(onDismissRequest={selected=null},title={Text("Canvas card")},text={
            Column(Modifier.verticalScroll(rememberScrollState())){
                OutlinedTextField(card.text("label"),{card=card.set("label",it)},label={Text("Card text")})
                OutlinedTextField(card.text("href"),{card=card.set("href",it)},label={Text("Web link")})
                if(validWebAddress(card.text("href")))TextButton({runCatching{uri.openUri(card.text("href"))}}){Text("Open link")}
                Row(verticalAlignment=androidx.compose.ui.Alignment.CenterVertically){
                    Checkbox(card.text("group")=="true",{card=card.set("group",JsonPrimitive(it))})
                    Text("Group background")
                }
                val target=targets.find{it.page.text("id")==card.text("pageId")}
                if(target!=null)TextButton({selected=null;open(target.page.text("id"))}){Text("Open "+target.page.text("title"))}
                CardChoices("Note, file or image",targets.map{it.page.text("id") to it.page.text("title")},card.text("pageId")){card=card.set("pageId",it)}
                CardChoices("Connect to",cards.filter{it!=original}.map{it.text("id") to it.text("label")},card.text("to")){card=card.set("to",it)}
                if(original in cards)TextButton({save(null)}){Text("Remove card")}
            }
        },confirmButton={TextButton({save(card)},enabled=(card.text("label").isNotBlank()||card.text("pageId").isNotBlank()) && (card.text("href").isBlank()||validWebAddress(card.text("href")))){Text("Save")}},
        dismissButton={TextButton({selected=null}){Text("Cancel")}})
    }
}

@Composable
private fun CardChoices(title:String, options:List<Pair<String,String>>, selected:String, choose:(String)->Unit) {
    var menu by remember{mutableStateOf(false)}
    Box {
        TextButton({menu=true}){Text(options.find{it.first==selected}?.second?:title)}
        DropdownMenu(menu,{menu=false}){
            for((id,label) in listOf("" to "None")+options)DropdownMenuItem(text={Text(label.ifEmpty{"Untitled"})},onClick={choose(id);menu=false})
        }
    }
}
