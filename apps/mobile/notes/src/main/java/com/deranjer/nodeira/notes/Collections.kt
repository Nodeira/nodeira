package com.deranjer.nodeira.notes

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.StickyNote2
import androidx.compose.material.icons.automirrored.outlined.FormatListBulleted
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.*
import androidx.compose.ui.text.font.FontWeight
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import java.time.*

import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow

internal fun JsonObject.inbox()=items("folders").firstOrNull{it.text("name")=="Inbox"&&it.text("parent")==""&&it.text("trashed")!="true"}?.text("id")
internal fun JsonObject.quick(vault:JsonObject)=isNote&&!isCanvasPage&&pluginId.isEmpty()&&obj("entry").text("folder")==vault.inbox()
internal val JsonObject.displayName get()=page.text("title").ifBlank{blocks.firstOrNull()?.words.orEmpty().ifBlank{"Untitled"}}
internal data class TaskRef(val data:JsonObject,val block:JsonObject){
    val meta=block.schedule!!
    val checked=block.obj("props").text("checked")=="true"
    val id=data.page.text("id")
    fun write(book:Notebook,next:JsonObject):Boolean {
        if(book.state.value.rows[id]?.current!=data)return false
        return book.edit(data.withBlocks(data.blocks.map{if(it==block)next else it}))
    }
}

internal fun JsonObject.matchesQuick(query: String): Boolean {
    val text = (page.text("title") + " " + blocks.joinToString(" ") { it.words })
    return query.trim().split(Regex("\\s+")).all { text.contains(it, ignoreCase = true) }
}

internal fun shortDate(value: String): String = runCatching {
    val date = LocalDate.parse(value)
    when (date) {
        LocalDate.now() -> "Today"
        LocalDate.now().plusDays(1) -> "Tomorrow"
        else -> date.format(java.time.format.DateTimeFormatter.ofPattern(
            if (date.year == LocalDate.now().year) "EEE, MMM d" else "MMM d, yyyy"))
    }
}.getOrDefault(value)

internal fun timeLabel(value: String): String = runCatching {
    val time = Instant.parse(value).atZone(ZoneId.systemDefault())
    shortDate(time.toLocalDate().toString()) + " · " + time.format(java.time.format.DateTimeFormatter.ofPattern("HH:mm"))
}.getOrDefault(value)

@Composable internal fun CollectionScreen(mode:String,book:Notebook,state:Replica,vault:JsonObject,open:(String)->Unit){
    val id=vault.text("vault")
    var query by rememberSaveable { mutableStateOf("") }
    var completed by rememberSaveable { mutableStateOf(false) }
    var group by rememberSaveable { mutableStateOf("Due date") }
    var all by rememberSaveable { mutableStateOf(false) }
    var filters by remember { mutableStateOf(false) }
    var creating by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf<TaskRef?>(null) }
    var scrollToCapture by remember { mutableStateOf("") }
    var expanded by rememberSaveable { mutableStateOf("") }
    val quick = mode == "Quick Notes"
    val alerts = mode == "Reminders"
    val scope = rememberCoroutineScope()
    val active = remember(state, id, all) {
        state.rows.values.filter { !it.conflict }.map { it.current }.filter { data ->
            val parent = state.rows[data.text("vault")]?.current
            parent != null && data.isNote && (data.text("vault") == id || all) && !data.hiddenIn(parent.hiddenFolders())
        }
    }
    val list = rememberLazyListState()
    val tasks = if (quick) emptyList() else active.flatMap { data ->
        data.blocks.filter { it.schedule != null }.map { TaskRef(data, it) }
    }.filter { it.checked == completed && (!alerts || it.meta.text("remindAt").isNotEmpty()) &&
        (it.block.words.contains(query,true) || it.data.displayName.contains(query,true))
    }.sortedWith(compareBy<TaskRef> { it.meta.text(if (alerts) "remindAt" else "date").ifBlank { "z" } }
        .thenBy { ranks.indexOf(it.meta.text("priority")) })

    if (filters) ActionSheet("Filter ${mode.lowercase()}", { filters = false }) {
        SectionLabel("Status")
        Options(listOf("Open","Completed"), if (completed) "Completed" else "Open") { completed = it == "Completed" }
        SectionLabel("Scope")
        Options(listOf("This vault","All vaults"), if (all) "All vaults" else "This vault") { all = it == "All vaults" }
        if (!alerts) {
            SectionLabel("Group by")
            Options(listOf("Due date","Priority","Source note","Vault"), group) { group = it }
        }
        Button({ filters = false }, Modifier.align(Alignment.End)) { Text("Done") }
    }
    ScreenTitle(mode) {
        PrimaryAction(if (quick) "Capture" else "New") { creating = true }
    }
    var pinnedOnly by rememberSaveable { mutableStateOf(false) }
    SearchBar(query, "Search ${mode.lowercase()}", { query = it }) {
        if (quick) Action(Icons.Outlined.PushPin, if (pinnedOnly) "Show all" else "Pinned only",
            if (pinnedOnly) Mint else Soft) { pinnedOnly = !pinnedOnly }
        else Action(Icons.Outlined.Tune, "Filters") { filters = true }
    }
    if (!quick) {
        Row(Modifier.fillMaxWidth().clickable { filters = true }.heightIn(min = 44.dp),
            verticalAlignment = Alignment.CenterVertically) {
            val label = listOfNotNull(if (completed) "Completed" else "Open", if (all) "All vaults" else vault.text("name"),
                if (alerts) null else group).joinToString("  ·  ")
            Text(label, Modifier.weight(1f, false), color = Soft, maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 14.sp)
            Icon(Icons.Outlined.ExpandMore, null, tint = Soft)
        }
    }
    if (quick) {
        val notes = active.filter { it.quick(vault) && (!pinnedOnly || it.pin) &&
            (it.page.text("id") == expanded || it.matchesQuick(query)) }
        LaunchedEffect(scrollToCapture, notes.size) {
            if (scrollToCapture.isNotEmpty()) {
                val sorted = notes.sortedByDescending { it.pin }
                val index = sorted.indexOfFirst { it.page.text("id") == scrollToCapture }
                if (index >= 0) {
                    list.scrollToItem(index + if (sorted.any { it.pin }) 2 else 1)
                    scrollToCapture = ""
                }
            }
        }
        androidx.activity.compose.BackHandler(expanded.isNotEmpty()) { expanded = "" }
        LazyColumn(state = list, verticalArrangement = Arrangement.spacedBy(10.dp), contentPadding = PaddingValues(bottom = 24.dp)) {
            if (notes.isEmpty()) item {
                EmptyView(Icons.AutoMirrored.Outlined.StickyNote2, "No quick notes", "Capture an idea or start a checklist.")
            }
            for (pinned in listOf(true,false)) {
                val section = notes.filter { it.pin == pinned }
                if (section.isEmpty()) continue
                item { SectionLabel(if (pinned) "Pinned" else "Unpinned") }
                items(section, key = { it.page.text("id") }) { data ->
                    val key = data.page.text("id")
                    if (expanded == key) {
                        Column(Modifier.fillMaxWidth().background(Panel, shape)) {
                            QuickEdit(data, book) { expanded = "" }
                        }
                    } else QuickCard(data, { expanded = key }, { book.togglePin(data) }, { open(key) })
                }
            }
        }
    } else {
        val taskRows: LazyListScope.() -> Unit = {
            if (tasks.isEmpty() && !alerts) item {
                EmptyView(Icons.Outlined.TaskAlt, "No matching tasks", "Create a task or flag a checklist item.")
            }
            val grouped = tasks.groupBy { t ->
                when {
                    alerts -> "Task reminders"
                    group == "Priority" -> t.meta.text("priority")
                    group == "Source note" -> if (t.data.isTaskPage) "Standalone" else t.data.displayName
                    group == "Vault" -> state.rows[t.data.text("vault")]?.current?.text("name").orEmpty()
                    else -> shortDate(t.meta.text("date")).ifBlank { "No due date" }
                }
            }
            grouped.keys.sortedBy { if (group == "Priority") ranks.indexOf(it) else 0 }.forEach { heading ->
                item { SectionLabel(heading.replaceFirstChar { it.uppercase() }) }
                items(grouped.getValue(heading), key = { it.id + it.block.text("id") }) { task ->
                    TaskCard(task, book, alerts, group, { editing = task }, { open(task.id) })
                }
            }
        }
        if (alerts) Reminders(book, id, completed, all, query, open, creating, { creating = false }, tasks.isEmpty(), taskRows)
        else LazyColumn(state = list, verticalArrangement = Arrangement.spacedBy(10.dp),
            contentPadding = PaddingValues(bottom = 24.dp), content = taskRows)
    }
    editing?.let{task->
        ScheduleDialog("Edit task",task.meta,task.block.words,task.data.isTaskPage,
            demote=if(task.data.isTaskPage)null else {{if(task.write(book,task.block.scheduled(null)))editing=null}},close={editing=null}){meta,label->
            val source=if(task.data.isTaskPage)task.data.editBlock(0,label).blocks.first() else task.block
            task.write(book,source.scheduled(meta))
        }
    }
    if(creating&&quick){
        var body by remember{mutableStateOf("")}
        AlertDialog(onDismissRequest={creating=false},title={Text("Quick note")},text={OutlinedTextField(body,{body=it})},
            dismissButton={OutlinedButton({creating=false}){Text("Cancel")}},
            confirmButton={Button(enabled=body.isNotBlank(),onClick={
                val key=java.util.UUID.randomUUID().toString()
                creating=false
                scope.launch {
                    if (book.capture(id, key, body)) {
                        expanded = key
                        query = ""
                        pinnedOnly = false
                        scrollToCapture = key
                    } else book.error.value = "Could not save quick note"
                }
            }){Text("Save")}})
    }else if(creating && !alerts)ScheduleDialog("New task",buildJsonObject{},"",true,close={creating=false}){meta,label->
        val data=note(id,null)
        book.edit(data.withPage(data.page.set("properties",buildJsonObject{put("pageType","task")})).withBlocks(listOf(block(label,true).scheduled(meta))))
    }
}

@Composable private fun QuickEdit(data:JsonObject,book:Notebook,close:()->Unit){
    Column(Modifier.padding(10.dp)){
        OutlinedTextField(data.page.text("title"),{book.edit(data.withPage(data.page.set("title",it)))},modifier = Modifier.fillMaxWidth(), label={Text("Title")},singleLine=true)
        data.blocks.forEachIndexed{i,b-> key(b.text("id")){
            if (b.text("kind") == "core.check") TaskFlag(data, i, bulk = true, edit = book::edit)
            Row(verticalAlignment=Alignment.CenterVertically){
                fun replace(next:JsonObject){book.edit(data.withBlocks(data.blocks.toMutableList().apply{set(i,next)}))}
                if(b.text("kind")=="core.check")Checkbox(b.obj("props").text("checked")=="true",{replace(b.checkItem(it))})
                if(b.text("kind")=="core.bullet")Text("• ")
                if(b.editable)TextField(b.words,{book.edit(data.editBlock(i,it))},Modifier.weight(1f),
                    colors = TextFieldDefaults.colors(focusedContainerColor = Night, unfocusedContainerColor = Panel,
                        unfocusedIndicatorColor = Edge))
                else Text("Open full editor",Modifier.weight(1f))
                if(b.text("kind")=="core.check")TaskFlag(data,i,edit=book::edit)
                else if(b.editable)Action(Icons.Outlined.Checklist,"Make checklist"){b.asKind("core.check")?.let(::replace)}
            }
        }}
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Action(Icons.Outlined.AddTask, "Add checkbox") { book.edit(data.withBlocks(data.blocks + block(task=true))) }
            Action(Icons.AutoMirrored.Outlined.FormatListBulleted, "Add bullet") { book.edit(data.withBlocks(data.blocks + block().set("kind","core.bullet"))) }
            Action(Icons.Outlined.DeleteOutline, "Move to Trash") { book.trash(data.page.text("id"), true); close() }
            Spacer(Modifier.weight(1f))
            Button(close){Text("Done")}
        }
    }
}


@Composable internal fun PageTabs(book:Notebook,state:Replica,vault:JsonObject,opened:String,select:(String)->Unit){
    val prefs=LocalContext.current.getSharedPreferences("tabs",0)
    val key=book.profile+vault.text("vault")
    var saved by remember(key){mutableStateOf(prefs.getString(key,"").orEmpty().split(",").filter{it.isNotBlank()})}
    val ids=saved.filter{state.rows[it]?.current?.hiddenIn(vault.hiddenFolders())==false}
    fun persist(list:List<String>){
        saved=list
        prefs.edit().putString(key,list.joinToString(",")).apply()
    }
    LaunchedEffect(key,opened,opened in state.rows){
        if(opened in state.rows && opened !in ids && state.rows[opened]?.current?.text("vault")==vault.text("vault"))persist(ids+opened)
    }
    var menu by remember(key){mutableStateOf("")}
    if(ids.isEmpty())return
    var showing by remember(key) { mutableStateOf(false) }
    IconButton({ showing = true }) {
        BadgedBox(badge = { Badge(containerColor = Green, contentColor = Mint) { Text(ids.size.toString()) } }) {
            Icon(Icons.Outlined.Tab, "Open tabs", tint = Soft)
        }
    }
    if (showing) ActionSheet("Open tabs (${ids.size})", { showing = false }) {
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())){
            ids.forEachIndexed{i,id->key(id){
                fun close(next:List<String>){
                    persist(next)
                    menu=""
                    if(opened in ids && opened !in next)select(next.getOrNull(i)?:next.lastOrNull().orEmpty())
                }
                Box{
                    var distance by remember{mutableFloatStateOf(0f)}
                    Row(Modifier.width(148.dp).background(if(id==opened) Panel else Edge)
                        .pointerInput(ids){detectDragGesturesAfterLongPress(
                            onDragStart={distance=0f},onDragEnd={
                                val dest=(i+kotlin.math.round(distance/size.width).toInt()).coerceIn(ids.indices)
                                if(dest!=i)persist(ids.toMutableList().apply{removeAt(i);add(dest,id)})
                            }){change,delta->change.consume();distance+=delta.x}
                        },verticalAlignment=Alignment.CenterVertically){
                        Text(state.rows.getValue(id).current.displayName,Modifier.weight(1f).clickable{showing=false;select(id)}.padding(8.dp),maxLines=1,overflow=TextOverflow.Ellipsis,color=if(id==opened)Mint else Ink)
                        Action(Icons.Outlined.MoreVert,"Tab actions"){menu=id}
                    }
                    DropdownMenu(menu==id,{menu=""}){
                        listOf("Close" to (ids-id),"Close to right" to ids.take(i+1),"Close to left" to ids.drop(i),"Close all" to emptyList()).forEach{(label,next)->
                            DropdownMenuItem(text={Text(label)},enabled=next!=ids,onClick={close(next)})
                        }
                    }
                }
            }}
        }
    }
}

@Composable private fun QuickCard(data: JsonObject, expand: () -> Unit, pin: () -> Unit, open: () -> Unit) {
    Surface(onClick = expand, color = Panel, shape = shape, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(start = 16.dp, end = 4.dp, top = 4.dp, bottom = 14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(data.displayName, Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis,
                    fontWeight = FontWeight.SemiBold, fontSize = 18.sp)
                Action(Icons.Outlined.PushPin, if (data.pin) "Unpin" else "Pin", if (data.pin) Mint else Soft, pin)
                Action(Icons.AutoMirrored.Outlined.OpenInNew, "Full editor", onClick = open)
            }
            val preview = data.blocks.drop(if (data.page.text("title").isBlank() &&
                data.blocks.firstOrNull()?.text("kind") == "core.paragraph") 1 else 0)
            for (block in preview.take(4)) {
                Row(Modifier.padding(end = 12.dp, top = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                    when (block.text("kind")) {
                        "core.check" -> Icon(if (block.obj("props").text("checked") == "true") Icons.Outlined.CheckBox
                            else Icons.Outlined.CheckBoxOutlineBlank, null, Modifier.padding(end = 8.dp).size(17.dp), tint = Soft)
                        "core.bullet" -> Text("•  ", color = Soft)
                    }
                    Text(block.words, color = Soft, maxLines = 3, overflow = TextOverflow.Ellipsis)
                }
            }
            if (preview.size > 4) Text("+ ${preview.size - 4} more", color = Mint)
        }
    }
}

@Composable private fun TaskCard(t: TaskRef, book: Notebook, alerts: Boolean, group: String, edit: () -> Unit, open: () -> Unit) {
    val priority = t.meta.text("priority")
    val tint = when (priority) { "urgent" -> mobileColors.error; "high" -> Peach; "low" -> Lavender; else -> Mint }
    Column(Modifier.fillMaxWidth().background(Panel, shape).padding(vertical = 4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(t.checked, { t.write(book, t.block.checkItem(it)) })
            Column(Modifier.weight(1f).clickable { edit() }.padding(vertical = 10.dp)) {
                Text(t.block.words, fontWeight = FontWeight.SemiBold, fontSize = 17.sp)
                val alarm = t.meta.text("remindAt")
                if (alarm.isNotBlank()) Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.Notifications, null, Modifier.size(16.dp), tint = Mint)
                    Text(timeLabel(alarm), Modifier.padding(start = 5.dp), color = Mint, fontSize = 14.sp)
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(priority.replaceFirstChar { it.uppercase() }, color = tint, fontSize = 14.sp)
                    val details = listOfNotNull(if (!alerts && group != "Due date") shortDate(t.meta.text("date")).ifEmpty { null } else null,
                        if (t.data.isTaskPage) "Standalone" else t.data.displayName).joinToString(" · ")
                    Text("  ·  $details", color = Soft, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            if (!t.data.isTaskPage) Action(Icons.AutoMirrored.Outlined.OpenInNew, "Open source", onClick = open)
            else Action(Icons.Outlined.DeleteOutline, "Move to Trash") { book.trash(t.id, true) }
        }
        if (alerts && !t.checked) OutlinedButton({
            t.write(book, t.block.scheduled(t.meta.set("remindAt", Instant.now().plusSeconds(900).toString())))
        }, Modifier.padding(start = 48.dp)) { Text("Snooze 15 min") }
    }
}
