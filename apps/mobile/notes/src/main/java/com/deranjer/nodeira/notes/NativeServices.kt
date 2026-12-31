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

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.OpenDocument
import androidx.compose.ui.text.input.PasswordVisualTransformation

@Composable internal fun ReminderEditor(book:Notebook,data:JsonObject,close:()->Unit){
    var issue by remember{mutableStateOf("")}
    var busy by remember{mutableStateOf(false)}
    val scope=rememberCoroutineScope()
    if(busy||issue.isNotEmpty()){
        AlertDialog(onDismissRequest=close,text={Text(issue.ifEmpty{"Saving reminder…"})},confirmButton={TextButton(close){Text("Close")}})
    }else ScheduleDialog("Set reminder",buildJsonObject{},data.displayName.take(100),reminder=true,close=close){value,_->
        busy=true
        scope.launch{
            try{
                book.api("reminders",buildJsonObject{
                    put("action","save")
                    put("reminder",value.set("vault",data.text("vault")).set("page",data.page.text("id")))
                })
                close()
            }catch(_:Exception){issue="Sync this note and try again."}
        }
        false
    }
}

@Composable internal fun Reminders(book:Notebook,id:String,completed:Boolean,all:Boolean,query:String,open:(String)->Unit){
    val scope=rememberCoroutineScope()
    var rows by remember{mutableStateOf(listOf<JsonObject>())}
    var issue by remember{mutableStateOf("")}
    var editing by remember{mutableStateOf<JsonObject?>(null)}
    fun load(action:String="",r:JsonObject?=null){
        scope.launch{
            issue=""
            try{
                rows=book.api("reminders",r?.let{buildJsonObject{put("action",action);put("reminder",it)}}).jsonArray.map{it.jsonObject}
            }catch(_:Exception){issue="Could not update reminders. Check sync and refresh."}
        }
    }
    LaunchedEffect(id){load()}
    Row{
        Button({editing=buildJsonObject{put("vault",id)}}){Text("New reminder")}
        TextButton({load()}){Text("Refresh")}
    }
    if(issue.isNotBlank())Text(issue,color=Peach)
    rows.filter{(all||it.text("vault")==id)&&completed==(it.text("completed")=="true")&&it.text("label").contains(query,true)}.forEach{r->
        Text(r.text("label"))
        Text(localMinute(r.text("due"))+" · "+r.text("frequency"),color=Soft)
        Row(Modifier.horizontalScroll(rememberScrollState())){
            if(r.text("page").isNotEmpty())TextButton({open(r.text("page"))}){Text("Open")}
            TextButton({editing=r}){Text("Edit")}
            if(!completed){
                TextButton({load("complete",r)}){Text("Done")}
                TextButton({load("snooze",r.set("due",Instant.now().plusSeconds(900).toString()))}){Text("+15 min")}
            }
            TextButton({load("remove",r)}){Text("Remove")}
        }
    }
    editing?.let{r->ScheduleDialog("Reminder",r,r.text("label"),reminder=true,close={editing=null}){value,_->load("save",value);true}}
}

@Composable internal fun AccountServices(book:Notebook){
    val scope=rememberCoroutineScope()
    val context=LocalContext.current
    var profile by remember{mutableStateOf(buildJsonObject{})}
    var settings by remember{mutableStateOf(buildJsonObject{})}
    var apps by remember{mutableStateOf(listOf<JsonObject>())}
    var error by remember{mutableStateOf("")}
    var expanded by remember{mutableStateOf("")}
    var token by remember{mutableStateOf("")}
    fun run(job:suspend ()->Unit){
        scope.launch{error="";try{job()}catch(_:Exception){error="Account update failed. Check the server and try again."}}
    }
    fun avatar(value:String){
        run{profile=profile.set("avatar",book.api("auth/avatar",buildJsonObject{put("avatar",value)}).jsonObject["avatar"]?:JsonNull)}
    }
    val picker=rememberLauncherForActivityResult(OpenDocument()){uri->
        if(uri!=null)run{
            val picture=withContext(Dispatchers.IO){
                val source=android.graphics.ImageDecoder.createSource(context.contentResolver,uri)
                val bmp=android.graphics.ImageDecoder.decodeBitmap(source){decoder,info,_->
                    decoder.allocator=android.graphics.ImageDecoder.ALLOCATOR_SOFTWARE
                    val size=info.size
                    decoder.setTargetSampleSize((minOf(size.width,size.height)/256).coerceAtLeast(1))
                    require(maxOf(size.width,size.height).toLong()*minOf(size.width,size.height)<=60000000L)
                }
                val side=minOf(bmp.width,bmp.height)
                val crop=Bitmap.createBitmap(bmp,(bmp.width-side)/2,(bmp.height-side)/2,side,side)
                val bytes=java.io.ByteArrayOutputStream()
                Bitmap.createScaledBitmap(crop,256,256,true).compress(Bitmap.CompressFormat.JPEG,90,bytes)
                Base64.encodeToString(bytes.toByteArray(),Base64.NO_WRAP)
            }
            avatar(picture)
        }
    }
    LaunchedEffect(book){
        run{profile=book.api("auth/profile").jsonObject}
        run{settings=book.api("notifications").jsonObject.obj("settings")}
        run{apps=book.api("connectors").jsonArray.map{it.jsonObject}}
    }
    Text(profile.text("username"),color=Mint)
    val picture=profile.text("avatar")
    if(picture.isNotEmpty()){
        val bitmap=remember(picture){val bytes=Base64.decode(picture,Base64.DEFAULT);BitmapFactory.decodeByteArray(bytes,0,bytes.size).asImageBitmap()}
        Image(bitmap,"Avatar",Modifier.size(56.dp))
    }
    Row{
        OutlinedButton({picker.launch(arrayOf("image/jpeg","image/png","image/webp"))}){Text(if(picture.isEmpty())"Upload avatar" else "Replace avatar")}
        if(picture.isNotEmpty())TextButton({avatar("")}){Text("Remove")}
    }
    Options(listOf("Notifications","MCP"),expanded){expanded=if(expanded==it)"" else it}
    if(error.isNotEmpty())Text(error,color=Peach)
    if(expanded=="Notifications"){
        Text(settings.text("origin").ifEmpty{"ntfy unavailable"})
        OutlinedTextField(settings.text("topic"),{settings=settings.set("topic",it)},label={Text("Topic")})
        OutlinedTextField(token,{token=it},label={Text("Publish token")},visualTransformation=PasswordVisualTransformation())
        for((key,label) in mapOf("enabled" to "Enable ntfy","title" to "Include title","preview" to "Include preview","clear" to "Clear stored token")){
            Row(verticalAlignment=Alignment.CenterVertically){Checkbox(settings.text(key)=="true",{settings=settings.set(key,JsonPrimitive(it))});Text(label)}
        }
        Text("Priority")
        Options(listOf("1","2","3","4","5"),settings.text("priority")){settings=settings.set("priority",JsonPrimitive(it.toInt()))}
        Row{
            for(test in listOf(true,false))TextButton({run{
                val result=book.api("notifications",settings.set("token",token).set("test",JsonPrimitive(test)))
                if(!test){settings=result.jsonObject.obj("settings");token=""}
                error=if(test)"Test sent" else "Saved"
            }}){Text(if(test)"Send test" else "Save")}
        }
    }
    if(expanded=="MCP"){
        val url=book.accountOrigin().trimEnd('/')+"/mcp"
        androidx.compose.foundation.text.selection.SelectionContainer{Text("ChatGPT · OAuth\n"+url+"\nCodex\ncodex mcp add nodeira --url "+url+" --oauth-client-id nodeira-codex\nApprove selected vaults in your browser.")}
        apps.forEach{app->
            Text((if(app.text("client")=="nodeira-codex")"Codex" else "ChatGPT")+if(app.text("write")=="true")" · Edit" else " · Read only")
            app.items("recent").forEach{Text(it.text("tool")+" · "+it.text("at"),color=Soft)}
            TextButton({run{book.api("connectors",buildJsonObject{put("action","revoke");put("id",app.text("id"))});apps=apps-app}}){Text("Revoke access")}
        }
    }
}
