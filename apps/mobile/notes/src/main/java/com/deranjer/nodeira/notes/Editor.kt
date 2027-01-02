package com.deranjer.nodeira.notes

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.FormatListBulleted
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.*
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.*
import androidx.compose.ui.input.key.*
import androidx.compose.material.icons.automirrored.outlined.Redo
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.input.*
import androidx.compose.ui.unit.*
import kotlinx.serialization.json.*

@Composable fun ColumnScope.Editor(
    book: Notebook, state: Replica, data: JsonObject, plugin: PagePlugin?, row: Row?, saving: Boolean, offline: Boolean, close: () -> Unit,
    settings: () -> Unit, history: () -> Unit, trash: () -> Unit, save: (JsonObject) -> Boolean, open: (String) -> Unit, tabs: @Composable () -> Unit, resolve: (Boolean) -> Unit
) {
    val page = data.page
    val blocks = data.blocks
    val standalone = data.isCanvasPage
    val title = page.text("title")
    val id = page.text("id")
    var focus by remember(id) { mutableStateOf(if (row == null) "title" else "") }
    var active by remember(id) { mutableStateOf("") }
    var review by remember { mutableStateOf(false) }
    var cursor by remember { mutableIntStateOf(0) }
    var selection by remember(id){mutableStateOf(TextRange.Zero)}
    val clipboard = androidx.compose.ui.platform.LocalContext.current.getSystemService(android.content.ClipboardManager::class.java)
    var selecting by remember(id) { mutableStateOf("") }
    val rangeSection = if (selecting.isEmpty()) null else blocks.section(blocks.indexOfFirst { it.text("id") == selecting })
    val currentIndex = blocks.indexOfFirst { it.text("id") == active }
    val toolIndex = if (currentIndex >= 0) currentIndex else blocks.indexOfFirst { it.editable }
    fun startRange() {
        val index = if (blocks.section(toolIndex) != null) toolIndex else blocks.indexOfFirst { it.editable && it.text("kind") != "core.code" }
        val section = blocks.section(index) ?: return
        val offset = section.start(index)
        val local = if (currentIndex == index) selection else TextRange.Zero
        selection = if (local.collapsed) TextRange(0, section.text.length) else TextRange(offset+local.min, offset+local.max)
        selecting = section.items.first().text("id")
    }
    var menuFor by remember(id){mutableStateOf("")}
    var slash by remember(id){mutableStateOf(false)}
    val numbers=remember(blocks){numbers(blocks)}
    val targets=remember(state.rows,data.text("vault"),id){
        val hidden=state.rows[data.text("vault")]?.current?.hiddenFolders().orEmpty()
        state.rows.values.map{it.current}.filter{
            it.text("vault")==data.text("vault") && !it.isVault && it.page.text("id")!=id && !it.hiddenIn(hidden)
        }
    }
    val titleFocus = remember { FocusRequester() }
    val changes = remember(id, row?.conflict == true) { EditHistory() }
    fun edit(next: JsonObject, field: String? = null): Boolean {
        if (!save(next)) return false
        changes.record(data, next, field, android.os.SystemClock.elapsedRealtime())
        return true
    }
    var alarm by remember(id){mutableStateOf(false)}
    if(alarm) ReminderEditor(book,data){alarm=false}
    var links by remember(id) { mutableStateOf(false) }
    if (links) PageLinks(state, data, { links = false }, open) { edit(it) }
    fun join(index: Int): Boolean {
        val joined = data.joinPrevious(index) ?: return false
        cursor = blocks[index - 1].words.length
        focus = blocks[index - 1].text("id")
        edit(joined)
        return true
    }
    fun insert(task: Boolean) {
        val list = blocks.toMutableList()
        val index = blocks.indexOfFirst { it.text("id") == active }
        val fresh = block(task = task)
        if (index >= 0 && blocks[index].editable && blocks[index].words.isEmpty()) {
            list[index] = blocks[index].asKind(fresh.text("kind")) ?: return
            focus = active
        } else {
            val at = if (index >= 0) index + 1 else blocks.indexOfLast { it.editable } + 1
            list.add(at, fresh)
            focus = fresh.text("id")
        }
        cursor = 0
        edit(data.withBlocks(list))
    }
    fun update(index:Int,next:JsonObject?) {
        val list=blocks.toMutableList()
        if(next==null)list.removeAt(index) else list[index]=next
        if(list.isEmpty())list.add(block())
        edit(data.withBlocks(list))
    }
    if(menuFor.isNotEmpty()) {
        val index=blocks.indexOfFirst{it.text("id")==menuFor}
        if(index>=0)BlockMenu(blocks[index],targets,slash,{menuFor=""}){key,pdf->
            menuFor=""
            val current=blocks[index]
            when {
                key=="literal"->update(index,current.rewrite("/"))
                key in extraKinds->{
                    val list=blocks.toMutableList()
                    val at = if (current.words.isEmpty() && current.schedule == null) index else index+1
                    if (at == index) list[at] = figure(key,pdf) else list.add(at,figure(key,pdf))
                    if(list.getOrNull(at+1)?.editable!=true)list.add(at+1,block())
                    edit(data.withBlocks(list))
                    cursor=0
                    focus=list[at+1].text("id")
                }
                else->current.blockFormat(key)?.let{update(index,it)}
            }
        }
    }
    LaunchedEffect(focus) {
        if (focus == "title") { titleFocus.requestFocus(); focus = "" }
    }
    Row(Modifier.fillMaxWidth().height(60.dp).padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Action(Icons.AutoMirrored.Outlined.ArrowBack, "Back", Ink, close)
        Text(when {
            row == null -> "New note"
            row.conflict -> "Review edits"
            saving -> "Saving…"
            row.dirty || offline -> "On this device"
            else -> "Synced"
        }, Modifier.weight(1f), fontSize = 14.sp, color = Soft)
        tabs()
        if (plugin != null && plugin.choices.isNotEmpty()) {
            Action(Icons.Outlined.Settings, "${plugin.name} settings", Lavender, settings)
        }
        var menu by remember(id) { mutableStateOf(false) }
        Box {
            Action(Icons.Outlined.MoreVert, "Note actions", Soft) { menu = true }
            DropdownMenu(menu, { menu = false }) {
                if (!standalone) DropdownMenuItem(text = { Text("Select across blocks") }, onClick = { menu = false; startRange() })
                DropdownMenuItem(text={Text("Set reminder")},onClick={menu=false;alarm=true})
                DropdownMenuItem(text = { Text(if (data.pin) "Unpin" else "Pin") }, onClick = { menu = false; edit(data.togglePin()) })
                DropdownMenuItem(text = { Text("Page links") }, onClick = { menu = false; links = true })
                if (row != null && row.rev > 0) DropdownMenuItem(text = { Text("Synced history") }, onClick = { menu = false; history() })
                if (row != null && !row.conflict) DropdownMenuItem(text = { Text("Move to Trash") }, onClick = { menu = false; trash() })
            }
        }
        OutlinedButton(onClick = close) { Text("Done") }
    }
    if (row?.conflict == true) {
        TextButton({ review = true }, Modifier.padding(horizontal = 14.dp)) { Text("Another device edited this note • Compare", color = Peach) }
        if (review) {
            val other = requireNotNull(row.base)
            AlertDialog(onDismissRequest = { review = false }, title = { Text("Server version") },
                text = {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        Text(other.page.text("title"), fontWeight = FontWeight.Bold)
                        if (plugin != null) Text(plugin.summary(other), color = Lavender)
                        other.blocks.forEach { Text(it.words) }
                        Spacer(Modifier.height(16.dp))
                        Text("Use both keeps your phone draft as a new note. Keep phone replaces this server version.", color = Soft)
                    }
                },
                confirmButton = { TextButton({ review = false; resolve(false) }) { Text("Use both") } },
                dismissButton = { TextButton({ review = false; resolve(true) }) { Text("Keep phone") } })
        }
    }
    if (rangeSection != null) {
        RangeEditor(data, rangeSection, selection, { edit(it) }) { at, pos ->
            selecting = ""
            cursor = pos
            focus = blocks[at].text("id")
        }
    } else Column(Modifier.weight(1f).fillMaxWidth().then(if (standalone) Modifier else
        Modifier.verticalScroll(rememberScrollState())).padding(horizontal = if (standalone) 10.dp else 18.dp)) {
        Spacer(Modifier.height(12.dp))
        BasicTextField(title, { edit(data.withPage(page.set("title", it)), "title") },
            Modifier.fillMaxWidth().focusRequester(titleFocus).onFocusChanged { if (it.isFocused) active = "" },
            textStyle = TextStyle(color = Ink, fontSize = 30.sp, fontWeight = FontWeight.Bold),
            cursorBrush = SolidColor(Mint), singleLine = true,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = if (standalone) ImeAction.Done else ImeAction.Next),
            keyboardActions = KeyboardActions(onNext = {
                val first = blocks.firstOrNull { it.editable }
                if (first == null) insert(false) else { cursor = first.words.length; focus = first.text("id") }
            }),
            decorationBox = { field -> Box { if (title.isEmpty()) Text("Title", fontSize = 30.sp, color = Soft); field() } })
        Spacer(Modifier.height(17.dp))
        if (plugin != null && (plugin.daily || plugin.fields.isNotEmpty())) {
            PluginFields(plugin, data) { edit(it) }
            if (plugin.views.isNotEmpty()) {
                val days = remember(state.rows, plugin, data) { state.history(plugin, data) }
                if (days.isNotEmpty()) PluginReports(plugin, days)
            }
            Spacer(Modifier.height(16.dp))
        } else if (plugin == null && data.pluginId.isNotEmpty()) {
            Text("${data.pluginId} unavailable · Fields preserved", color = Soft)
            Spacer(Modifier.height(14.dp))
        } else if (data.pluginId.isEmpty() && data.meta.text("date").isNotEmpty()) {
            Text(data.meta.values.filterIsInstance<JsonPrimitive>().joinToString("  •  ") { it.content }, color = Lavender)
            Spacer(Modifier.height(14.dp))
        }
        blocks.forEachIndexed { index, item ->
            val bid = item.text("id")
            key(bid) {
                if (!item.editable) {
                    RichFigure(book,data.text("vault"),item,blocks,targets,open,standalone){update(index,it)}
                } else {
                    val target = remember { FocusRequester() }
                    val body = item.words
                    var value by remember { mutableStateOf(TextFieldValue(body)) }
                    // Selection/focus can recompose before the StateFlow delivers a
                    // keystroke. Only reconcile a newly delivered document value.
                    var rendered by remember { mutableStateOf(body) }
                    if (rendered != body) {
                        rendered = body
                        if (value.text != body) value = TextFieldValue(body, TextRange(value.selection.end.coerceAtMost(body.length)))
                    }
                    val kind = item.text("kind")
                    val checked = item.obj("props").text("checked") == "true"
                    val decoration=item.obj("props").text("decoration")
                    val callout=decoration=="callout"
                    if (kind == "core.heading" && index > 0) Spacer(Modifier.height(10.dp))
                    if (kind == "core.check") TaskFlag(data, index, bulk = true) { edit(it) }
                    Row(Modifier.fillMaxWidth().padding(start=(item.depth*18).dp)
                        .then(if(callout) Modifier.background(Panel,shape).padding(10.dp) else if (decoration == "quote") Modifier.height(IntrinsicSize.Min) else Modifier)) {
                        if (decoration == "quote") Box(Modifier.padding(end = 10.dp).width(3.dp).fillMaxHeight().background(Mint, shape))
                        if (kind == "core.check") {
                            Checkbox(checked, { on ->
                                val changed = item.checkItem(on)
                                edit(data.withBlocks(blocks.toMutableList().apply { set(index, changed) }))
                            }, Modifier.size(38.dp))
                        }
                        if (kind == "core.bullet") Text(if(item.numbered)"${numbers[index]}.  " else "•  ", Modifier.padding(top = 5.dp), color = Mint)
                        fun copyText() {
                            val range = value.selection
                            if (!range.collapsed) clipboard.putLines(listOf(item.sliceRuns(range.min, range.max)))
                        }
                        fun replaceText(lines: Lines) {
                            val range = value.selection
                            if (kind == "core.code") {
                                val text = body.replaceRange(range.min, range.max, lines.plain)
                                if (edit(data.editBlock(index, text))) value = TextFieldValue(text, TextRange(range.min + lines.plain.length))
                                return
                            }
                            val section = TextSection(index, listOf(item))
                            val next = section.replace(data, range.min, range.max, lines) ?: return
                            if (edit(next)) {
                                val last = index + lines.lastIndex
                                cursor = lines.last().sumOf { it.text("text").length } + if (lines.size == 1) range.min else 0
                                focus = next.blocks[last].text("id")
                            }
                        }
                        fun pasteText() { clipboard.lines()?.let(::replaceText) }
                        fun cutText() {
                            if (!value.selection.collapsed) { copyText(); replaceText(listOf(emptyList())) }
                        }
                        ClipboardActions(::copyText, ::cutText, ::pasteText) {
                        BasicTextField(value, { input ->
                            if(value.text.isEmpty() && input.text=="/" && kind!="core.code" && input.composition==null){
                                slash=true
                                menuFor=bid
                                return@BasicTextField
                            }
                            selection=input.selection
                            val previous = value
                            value = input
                            if (previous.text != input.text) {
                                val updated = data.editBlock(index, input.text)
                                val added = updated.blocks.size - blocks.size
                                if (!edit(updated, if (added == 0) bid else null)) {
                                    value = previous
                                } else if (added > 0) {
                                    val left = updated.blocks[index].words
                                    value = TextFieldValue(left, TextRange(left.length))
                                    focus = updated.blocks[index + added].text("id")
                                    cursor = input.text.take(input.selection.end).substringAfterLast('\n').length
                                }
                            }
                        }, Modifier.weight(1f).focusRequester(target).onPreviewKeyEvent { event ->
                            if (event.type == KeyEventType.KeyDown && event.isCtrlPressed) when(event.key) {
                                Key.C -> { copyText(); true }
                                Key.X -> { cutText(); true }
                                Key.V -> { pasteText(); true }
                                Key.A -> { startRange(); true }
                                Key.Z -> { changes.step(data, event.isShiftPressed)?.let(save); true }
                                Key.Y -> { changes.step(data, true)?.let(save); true }
                                else -> false
                            } else event.type == KeyEventType.KeyDown && event.key == Key.Backspace &&
                                value.selection == TextRange.Zero && value.composition == null && join(index)
                        }.onFocusChanged { if (it.isFocused) {active = bid;selection=value.selection} }
                            .padding(vertical = 5.dp).heightIn(min = 28.dp),
                            textStyle = TextStyle(color = if (checked) Soft else Ink,
                                fontSize = if (kind == "core.heading") (30-2*(item.obj("props").text("level").toIntOrNull()?:2)).sp else 18.sp,
                                fontWeight=if(kind=="core.heading")FontWeight.Bold else FontWeight.Normal,
                                fontStyle=if(decoration=="quote")FontStyle.Italic else FontStyle.Normal,lineHeight = 30.sp,
                                fontFamily = if (kind == "core.code") FontFamily.Monospace else FontFamily.Default),
                            visualTransformation=item.richText(),
                            cursorBrush = SolidColor(Mint),
                            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                            decorationBox = { field -> Box {
                                if (value.text.isEmpty() && blocks.size == 1) Text("Start writing…", color = Soft, fontSize = 18.sp)
                                field()
                            } })
                        }
                        if (kind == "core.check") TaskFlag(data, index) { edit(it) }
                    }
                    LaunchedEffect(focus, bid) {
                        if (bid == focus) {
                            value = TextFieldValue(body, TextRange(cursor.coerceIn(0, body.length)))
                            active = bid
                            selection = value.selection
                            target.requestFocus()
                            focus = ""
                        }
                    }
                }
            }
        }
        if (!standalone) Spacer(Modifier.fillMaxWidth().height(110.dp).clickable {
            val last = blocks.lastOrNull { it.editable }
            if (last == null) insert(false) else { focus = last.text("id"); cursor = last.words.length }
        })
    }
    if (!standalone && rangeSection == null && currentIndex >= 0 && !selection.collapsed && blocks[currentIndex].text("kind") != "core.code") {
        Row(Modifier.fillMaxWidth().background(Panel).horizontalScroll(rememberScrollState())) {
            InlineTools(blocks[currentIndex], selection) { update(currentIndex, it) }
        }
    }
    HorizontalDivider(color = Edge)
    Row(Modifier.fillMaxWidth().background(Panel).horizontalScroll(rememberScrollState()).padding(horizontal = 6.dp),
        verticalAlignment = Alignment.CenterVertically) {
        if (!standalone && rangeSection == null && toolIndex >= 0) {
            val selected = blocks[toolIndex]
            Action(Icons.Outlined.TextFormat, "Block commands", Mint) { slash = false; menuFor = selected.text("id") }
            Action(Icons.Outlined.SelectAll, "Select across blocks", onClick = ::startRange)
            Action(Icons.Outlined.CheckBox, "Checklist", Mint) {
                if (currentIndex < 0 || selected.schedule != null) insert(true)
                else selected.blockFormat(if (selected.text("kind") == "core.check") "paragraph" else "check")
                    ?.let { update(toolIndex, it) }
            }
            Action(Icons.AutoMirrored.Outlined.FormatListBulleted, "Bullet list") {
                selected.blockFormat(if (selected.text("kind") == "core.bullet" && !selected.numbered) "paragraph" else "bullet")
                    ?.let { update(toolIndex, it) }
            }
            Action(Icons.Outlined.Title, "Heading") {
                selected.blockFormat(if (selected.text("kind") == "core.heading") "paragraph" else "h2")
                    ?.let { update(toolIndex, it) }
            }
            VerticalDivider(Modifier.height(22.dp), color = Edge)
        }
        IconButton(enabled = changes.canUndo(data), onClick = { changes.step(data, false)?.let(save) }) {
            Icon(Icons.AutoMirrored.Outlined.Undo, "Undo")
        }
        IconButton(enabled = changes.canRedo(data), onClick = { changes.step(data, true)?.let(save) }) {
            Icon(Icons.AutoMirrored.Outlined.Redo, "Redo")
        }
        if (!standalone && rangeSection == null) Action(Icons.Outlined.Add, "Add paragraph") { insert(false) }
        val index = if (rangeSection == null) currentIndex else -1
        if (index >= 0) {
            val current=blocks[index]
            if(current.text("kind")=="core.code"){
                var languages by remember {mutableStateOf(false)}
                Box{
                    TextButton({languages=true}){Text(current.obj("props").text("language").ifBlank{"Language"})}
                    DropdownMenu(languages,{languages=false}){
                        for(lang in listOf("plaintext","bash","c","cpp","csharp","css","go","html","java","javascript","json","kotlin","markdown","python","rust","sql","typescript","yaml")){
                            DropdownMenuItem(text={Text(lang)},onClick={
                                languages=false
                                update(index,current.set("props",current.obj("props").set("language",lang)))
                            })
                        }
                    }
                }
            }
            if(index>0 && data.joinPrevious(index)!=null) Action(Icons.Outlined.Merge, "Join previous") { join(index) }
        }
        if (index >= 0 && blocks[index].words.isBlank() && blocks.count { it.editable } > 1) {
            Action(Icons.Outlined.Remove, "Remove blank block") {
                val rest = blocks.toMutableList().apply { removeAt(index) }
                val last = rest.take(index).lastOrNull { it.editable } ?: rest.first { it.editable }
                cursor = last.words.length
                focus = last.text("id")
                edit(data.withBlocks(rest))
            }
        }
        Spacer(Modifier.width(10.dp))
        if (standalone) Text("Pinch to zoom · Drag to move", color = Soft, fontSize = 13.sp)
    }
}

@Composable private fun PluginFields(plugin: PagePlugin, data: JsonObject, edit: (JsonObject) -> Unit) {
    val meta = data.meta
    val date = meta.text("date")
    val day = remember(date) {
        runCatching {
            java.time.LocalDate.parse(date).format(java.time.format.DateTimeFormatter.ofLocalizedDate(
                java.time.format.FormatStyle.FULL))
        }.getOrDefault(date)
    }
    Column(Modifier.fillMaxWidth().background(Panel, shape).padding(16.dp)) {
        if (plugin.daily) Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.CalendarToday, null, Modifier.size(17.dp), tint = Lavender)
            Text(day, Modifier.padding(start = 8.dp), color = Lavender, fontSize = 14.sp)
        }
        if (plugin.reviewSettings) Text("Some options are hidden. Review plugin settings to resolve synced edits.", color = Peach)
        for (field in plugin.fields) key(field.key) {
            val value = meta.text(field.key)
            if (field.checkbox) {
                val checked = meta[field.key] == JsonPrimitive(true)
                Row(Modifier.fillMaxWidth().heightIn(min = 48.dp)
                    .toggleable(checked, role = Role.Checkbox) { edit(data.field(field.key, JsonPrimitive(it))) },
                    verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked, onCheckedChange = null)
                    Text(field.label, Modifier.padding(start = 12.dp), color = if (checked) Mint else Ink)
                }
            } else if (field.options.isEmpty() && field.retired.isNotEmpty()) {
                Text(field.label + " · " + field.display(meta).ifEmpty { "Restore a mood in settings" }, color = Soft)
            } else if (field.options.isEmpty()) {
                OutlinedTextField(value, { edit(data.field(field.key, it)) },
                    Modifier.fillMaxWidth().padding(top = 12.dp), singleLine = true, shape = shape,
                    label = { Text(field.label) },
                    trailingIcon = if (value.isEmpty()) null else {
                        { Action(Icons.Outlined.Close, "Clear ${field.label}") { edit(data.field(field.key, "")) } }
                    })
            } else {
                Text(field.label, Modifier.padding(top = 14.dp, bottom = 4.dp), fontWeight = FontWeight.SemiBold)
                if (value.isNotEmpty() && field.options.none { field.stored(it) == value }) {
                    TextButton({ edit(data.field(field.key, "")) }) {
                        Text("${field.display(meta)} · Removed · Clear")
                    }
                }
                val columns = when (field.options.maxOf { it.length }) {
                    in 1..8 -> 3
                    in 9..15 -> 2
                    else -> 1
                }
                field.options.chunked(columns).forEach { group ->
                    Row(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                        group.forEach { label ->
                            val selected = field.stored(label) == value
                            FilterChip(selected, {
                                edit(data.field(field.key, if (selected) "" else field.stored(label)))
                            }, { Text(label, fontSize = 13.sp) }, Modifier.weight(1f), shape = shape,
                                colors = FilterChipDefaults.filterChipColors(selectedContainerColor = Mint,
                                    selectedLabelColor = Night, labelColor = Ink))
                        }
                    }
                }
            }
        }
    }
}
