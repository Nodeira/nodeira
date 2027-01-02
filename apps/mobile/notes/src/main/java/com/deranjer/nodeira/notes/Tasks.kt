package com.deranjer.nodeira.notes

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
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

internal val JsonObject.isTaskPage get() = page.obj("properties").text("pageType")=="task" && blocks.singleOrNull()?.schedule!=null
internal val JsonObject.schedule get() = if(text("kind")=="core.check") obj("props")["nodeiraTask"] as? JsonObject else null
internal fun JsonObject.scheduled(meta:JsonObject?) = set("props", if(meta==null) JsonObject(obj("props")-"nodeiraTask") else obj("props").set("nodeiraTask",meta))
internal fun JsonObject.checkItem(on:Boolean,now:Instant=Instant.now()):JsonObject {
    val meta=schedule
    if(!on || meta==null || meta.text("frequency") in listOf("","once"))return set("props",obj("props").set("checked",JsonPrimitive(on)))
    val zone=ZoneId.of(meta.text("zone"))
    val due=LocalDate.parse(meta.text("date"))
    val anchor=LocalDate.parse(meta.text("anchor"))
    val base=maxOf(now.atZone(zone).toLocalDate(),due)
    var next=base.plusDays(1)
    when(meta.text("frequency")){
        "weekdays" -> while(next.dayOfWeek.value>5)next=next.plusDays(1)
        "weekly" -> next=base.with(java.time.temporal.TemporalAdjusters.next(anchor.dayOfWeek))
        "monthly" -> {
            val month=YearMonth.from(base)
            next=month.atDay(minOf(anchor.dayOfMonth,month.lengthOfMonth()))
            if(next<=base)next=month.plusMonths(1).let{it.atDay(minOf(it.lengthOfMonth(),anchor.dayOfMonth))}
        }
        "yearly" -> {
            next=anchor.withYear(base.year)
            if(next<=base)next=anchor.withYear(base.year+1)
        }
    }
    var updated=meta.set("date",next.toString())
    if(meta.text("remindAt").isNotBlank()){
        val time=Instant.parse(meta.text("remindAt")).atZone(zone)
        updated=updated.set("remindAt",time.plusDays(next.toEpochDay()-due.toEpochDay()).toInstant().toString())
    }
    return scheduled(updated).let{it.set("props",it.obj("props").set("checked",JsonPrimitive(false)))}
}

internal val ranks=listOf("urgent","high","normal","low")
internal val intervals=listOf("once","daily","weekdays","weekly","monthly","yearly")
@Composable internal fun Options(labels:List<String>,chosen:String,select:(String)->Unit){
    Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(6.dp)){
        labels.forEach{label->FilterChip(chosen==label,{select(label)},{Text(label.replaceFirstChar{it.uppercase()})})}
    }
}
internal fun localMinute(instant:String, zone:ZoneId=ZoneId.systemDefault()) =
    if(instant.isEmpty()) "" else Instant.parse(instant).atZone(zone).toLocalDateTime().withSecond(0).withNano(0).toString().replace('T',' ')

@Composable internal fun ScheduleDialog(
    title:String, original:JsonObject, initial:String, standalone:Boolean=false, reminder:Boolean=false,
    demote:(()->Unit)?=null, close:()->Unit,save:(JsonObject,String)->Boolean
){
    val zone=ZoneId.of(original.text("zone").ifEmpty{ZoneId.systemDefault().id})
    var label by remember{mutableStateOf(initial)}
    var date by remember{mutableStateOf(original.text("date"))}
    var priority by remember{mutableStateOf(original.text("priority").ifEmpty{"normal"})}
    var repeat by remember{mutableStateOf(original.text("frequency").ifEmpty{"once"})}
    var alarm by remember{mutableStateOf(localMinute(original.text(if(reminder)"due" else "remindAt"),zone))}
    var error by remember{mutableStateOf("")}
    AlertDialog(onDismissRequest=close,title={Text(title)},text={
        Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(8.dp)){
            if(standalone||reminder)OutlinedTextField(label,{label=it},label={Text("Title")},singleLine=true)
            else Text(initial,maxLines=5)
            if(!reminder){
                ScheduleField("Due date", date, false) { date = it }
                Options(listOf("Today","Tomorrow","Clear"),""){date=if(it=="Clear")"" else LocalDate.now(zone).plusDays(if(it=="Today")0 else 1).toString()}
                Text("Priority")
                Options(ranks,priority){priority=it}
            }
            Text("Repeat")
            Options(intervals,repeat){repeat=it}
            ScheduleField("Reminder", alarm, true) { alarm = it }
            Text(zone.id,color=Soft)
            Options(listOf("In 15 min","In 1 hour","Clear"),""){alarm=if(it=="Clear")"" else localMinute(Instant.now().plusSeconds(if(it=="In 15 min")900 else 3600).toString(),zone)}
            demote?.let{OutlinedButton(onClick=it){Text("Return to checklist")}}
            if(error.isNotEmpty())Text(error,color=Peach)
        }
    },dismissButton={OutlinedButton(onClick=close){Text("Cancel")}},confirmButton={Button(onClick={
        try{
            require(label.isNotBlank()||!standalone&&!reminder)
            if(date.isNotBlank()||repeat!="once"&&!reminder)require(LocalDate.parse(date).year in 1..9900)
            val at=if(alarm.isEmpty()&&!reminder)"" else {
                val time=LocalDateTime.parse(alarm.trim().replace(' ','T'))
                require(time.year in 2000..9900 && zone.rules.getValidOffsets(time).isNotEmpty())
                time.atZone(zone).toInstant().toString()
            }
            val meta=original.set("zone",zone.id).set("frequency",repeat)
            val next=if(reminder)meta.set("due",at).set("label",label.trim())
                else meta.set("priority",priority).set("date",date).set("anchor",if(date==original.text("date"))original.text("anchor").ifEmpty{date}else date).set("remindAt",at)
            if(save(next,label.trim()))close() else error="The page changed. Reopen it and try again."
        }catch(_:Exception){error="Check the title, date and time. Repeating tasks need a due date."}
    }){Text("Save")}})
}

@Composable internal fun TaskFlag(data:JsonObject,index:Int,bulk:Boolean=false,edit:(JsonObject)->Boolean){
    val item=data.blocks[index]
    val meta=item.schedule
    var targets by remember{mutableStateOf<List<JsonObject>>(emptyList())}
    var source by remember{mutableStateOf(data)}
    fun start(group:List<JsonObject>){source=data;targets=group}
    fun apply(value:JsonObject?)=source==data && edit(data.withBlocks(data.blocks.map{if(it in targets)it.scheduled(value) else it}))
    if (!bulk) Action(Icons.Outlined.Flag,if(meta==null)"Promote to task" else "Edit task",if(meta==null) Soft else Mint){start(listOf(item))}
    if(bulk && data.blocks.getOrNull(index-1)?.text("kind")!="core.check"){
        val group=data.blocks.drop(index).takeWhile{it.text("kind")=="core.check"&&it.editable}.filter{it.schedule==null&&it.words.isNotBlank()}
        if(group.size>1)OutlinedButton({start(group)}){Text("Promote all ("+group.size+")")}
    }
    if(targets.isNotEmpty()){
        val existing=targets.singleOrNull()?.schedule
        ScheduleDialog(if(existing==null)"Promote to tasks" else "Edit task",existing?:buildJsonObject{},targets.joinToString("\n"){it.words},
            demote=if(existing==null)null else { {if(apply(null))targets=emptyList()} },close={targets=emptyList()}){value,_->apply(value)}
    }
}

@Composable private fun ScheduleField(label: String, value: String, includeTime: Boolean, update: (String) -> Unit) {
    val context = androidx.compose.ui.platform.LocalContext.current
    val initial = runCatching { LocalDate.parse(value.substringBefore(' ')) }.getOrDefault(LocalDate.now())
    val time = runCatching { LocalTime.parse(value.substringAfter(' ')) }.getOrDefault(LocalTime.of(9, 0))
    OutlinedButton({
        android.app.DatePickerDialog(context, { _, year, month, day ->
            val date = LocalDate.of(year, month + 1, day).toString()
            if (includeTime) {
                android.app.TimePickerDialog(context, { _, hour, minute ->
                    update("$date ${LocalTime.of(hour, minute)}")
                }, time.hour, time.minute, android.text.format.DateFormat.is24HourFormat(context)).show()
            } else update(date)
        }, initial.year, initial.monthValue - 1, initial.dayOfMonth).show()
    }, Modifier.fillMaxWidth(), shape = shape) {
        Icon(if (includeTime) Icons.Outlined.AccessTime else Icons.Outlined.CalendarMonth, null)
        Text(label, Modifier.padding(start = 8.dp))
        Spacer(Modifier.weight(1f))
        Text(if (value.isBlank()) "Choose" else shortDate(initial.toString()) + if (includeTime) " · $time" else "", color = Ink)
    }
}
