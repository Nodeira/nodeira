package com.deranjer.nodeira.notes

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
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

@Composable internal fun CollectionScreen(mode:String,book:Notebook,state:Replica,vault:JsonObject,open:(String)->Unit,back:()->Unit){
    val id=vault.text("vault")
    var query by rememberSaveable(mode){mutableStateOf("")}
    var completed by rememberSaveable(mode){mutableStateOf(false)}
    var group by rememberSaveable(mode){mutableStateOf("Due date")}
    var all by rememberSaveable(mode){mutableStateOf(false)}
    var creating by remember{mutableStateOf(false)}
    var editing by remember{mutableStateOf<TaskRef?>(null)}
    var expanded by rememberSaveable{mutableStateOf("")}
    val quick=mode=="Quick Notes"
    val alerts=mode=="Reminders"
    val active=state.rows.values.filter{!it.conflict}.map{it.current}.filter{data->
        val parent=state.rows[data.text("vault")]?.current
        parent!=null&&data.isNote&&(data.text("vault")==id||all)&&!data.hiddenIn(parent.hiddenFolders())
    }
    val tasks=active.flatMap{data->data.blocks.filter{it.schedule!=null}.map{TaskRef(data,it)}}
        .filter{it.checked==completed&&(!alerts||it.meta.text("remindAt").isNotEmpty())&&
            (it.block.words.contains(query,true)||it.data.displayName.contains(query,true))}
        .sortedWith(compareBy<TaskRef>{it.meta.text("date").ifBlank{"z"}}.thenBy{ranks.indexOf(it.meta.text("priority"))})
    val scope=rememberCoroutineScope()
    Column(Modifier.padding(horizontal=14.dp)){
        Row(verticalAlignment=Alignment.CenterVertically){
            TextButton(back){Text("Back")}
            Text(mode,Modifier.weight(1f),style=MaterialTheme.typography.titleLarge)
            if(!alerts)Button({creating=true}){Text(if(quick)"New note" else "New task")}
        }
        OutlinedTextField(query,{query=it},Modifier.fillMaxWidth(),label={Text("Search "+mode)},singleLine=true)
        if(!quick){
            Options(listOf("Open","Completed"),if(completed)"Completed" else "Open"){completed=it=="Completed"}
            Options(listOf(vault.text("name"),"All vaults"),if(all)"All vaults" else vault.text("name")){all=it=="All vaults"}
            if(!alerts)Options(listOf("Due date","Priority","Source note","Vault"),group){group=it}
        }
        LazyColumn(verticalArrangement=Arrangement.spacedBy(8.dp),contentPadding=PaddingValues(bottom=60.dp)){
            if(alerts)item{Reminders(book,id,completed,all,query,open)}
            if(quick){
                val notes=active.filter{it.quick(vault)&&(it.displayName.contains(query,true)||it.blocks.any{b->b.words.contains(query,true)})}.sortedByDescending{it.pin}
                if(notes.isEmpty())item{Text("No quick notes",color=Soft)}
                items(notes,key={it.page.text("id")}){data->
                    val key=data.page.text("id")
                    Card(Modifier.fillMaxWidth()){
                        Row(verticalAlignment=Alignment.CenterVertically){
                            Text(data.displayName,Modifier.weight(1f).clickable{expanded=if(expanded==key)"" else key}.padding(14.dp),maxLines=2)
                            Action(Icons.Outlined.PushPin,if(data.pin)"Unpin" else "Pin",if(data.pin)Mint else Soft){book.togglePin(data)}
                            Action(Icons.AutoMirrored.Outlined.OpenInNew,"Full editor"){open(key)}
                        }
                        if(expanded==key)QuickEdit(data,book){expanded=""}
                        else Text(data.blocks.joinToString("\n"){it.words},Modifier.fillMaxWidth().clickable{expanded=key}.padding(12.dp),maxLines=4,color=Soft)
                    }
                }
            }else{
                if(tasks.isEmpty()&&!alerts)item{Text("No matching tasks",color=Soft)}
                val grouped=tasks.groupBy{t->when(group){
                    "Priority"->t.meta.text("priority")
                    "Source note"->if(t.data.isTaskPage)"Standalone" else t.data.displayName
                    "Vault"->state.rows[t.data.text("vault")]?.current?.text("name").orEmpty()
                    else->t.meta.text("date").ifBlank{"No due date"}
                }}
                grouped.keys.sortedBy{if(group=="Priority")ranks.indexOf(it) else 0}.forEach{heading->
                    item{Text(heading,color=Mint)}
                    items(grouped.getValue(heading),key={it.id+it.block.text("id")}){t->
                        Card(Modifier.fillMaxWidth()){
                            Row(verticalAlignment=Alignment.CenterVertically){
                                Checkbox(t.checked,{t.write(book,t.block.checkItem(it))})
                                Column(Modifier.weight(1f).clickable{editing=t}.padding(vertical=10.dp)){
                                    Text(t.block.words)
                                    Text(listOf(t.meta.text("priority"),t.meta.text("date"),localMinute(t.meta.text("remindAt"))).filter{it.isNotEmpty()}.joinToString(" · "),color=Soft)
                                }
                                if(!t.data.isTaskPage)Action(Icons.AutoMirrored.Outlined.OpenInNew,"Open source"){open(t.id)}
                                else Action(Icons.Outlined.Delete,"Move to Trash"){book.trash(t.id,true)}
                            }
                            if(alerts&&!completed)TextButton({t.write(book,t.block.scheduled(t.meta.set("remindAt",Instant.now().plusSeconds(900).toString())))}){Text("Snooze 15 min")}
                        }
                    }
                }
            }
        }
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
                scope.launch{if(book.capture(id,key,body)){expanded=key;query=""}else book.error.value="Could not save quick note"}
            }){Text("Save")}})
    }else if(creating)ScheduleDialog("New task",buildJsonObject{},"",true,close={creating=false}){meta,label->
        val data=note(id,null)
        book.edit(data.withPage(data.page.set("properties",buildJsonObject{put("pageType","task")})).withBlocks(listOf(block(label,true).scheduled(meta))))
    }
}

@Composable private fun QuickEdit(data:JsonObject,book:Notebook,close:()->Unit){
    Column(Modifier.padding(10.dp)){
        OutlinedTextField(data.page.text("title"),{book.edit(data.withPage(data.page.set("title",it)))},label={Text("Title")},singleLine=true)
        data.blocks.forEachIndexed{i,b-> key(b.text("id")){
            Row(verticalAlignment=Alignment.CenterVertically){
                fun replace(next:JsonObject){book.edit(data.withBlocks(data.blocks.toMutableList().apply{set(i,next)}))}
                if(b.text("kind")=="core.check")Checkbox(b.obj("props").text("checked")=="true",{replace(b.checkItem(it))})
                if(b.text("kind")=="core.bullet")Text("• ")
                if(b.editable)TextField(b.words,{book.edit(data.editBlock(i,it))},Modifier.weight(1f))
                else Text("Open full editor",Modifier.weight(1f))
                if(b.text("kind")=="core.check")TaskFlag(data,i,book::edit)
                else if(b.editable)Action(Icons.Outlined.Checklist,"Make checklist"){b.asKind("core.check")?.let(::replace)}
            }
        }}
        Row(Modifier.horizontalScroll(rememberScrollState())){
            TextButton({book.edit(data.withBlocks(data.blocks+block(task=true)))}){Text("+ Checkbox")}
            TextButton({book.edit(data.withBlocks(data.blocks+block().set("kind","core.bullet")))}){Text("+ Bullet")}
            TextButton({book.trash(data.page.text("id"),true)}){Text("Trash")}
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
                    Text(state.rows.getValue(id).current.displayName,Modifier.weight(1f).clickable{select(id)}.padding(8.dp),maxLines=1,overflow=TextOverflow.Ellipsis,color=if(id==opened)Mint else Ink)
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
