package com.deranjer.nodeira.notes

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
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
    state: Replica, data: JsonObject, plugin: PagePlugin?, row: Row?, saving: Boolean, offline: Boolean, close: () -> Unit,
    settings: () -> Unit, history: () -> Unit, trash: () -> Unit, save: (JsonObject) -> Boolean, open: (String) -> Unit, resolve: (Boolean) -> Unit
) {
    val page = data.page
    val blocks = data.blocks
    val title = page.text("title")
    val id = page.text("id")
    var focus by remember(id) { mutableStateOf(if (row == null) "title" else "") }
    var active by remember(id) { mutableStateOf("") }
    var review by remember { mutableStateOf(false) }
    var cursor by remember { mutableIntStateOf(0) }
    val titleFocus = remember { FocusRequester() }
    val changes = remember(id, row?.conflict == true) { EditHistory() }
    fun edit(next: JsonObject, field: String? = null): Boolean {
        if (!save(next)) return false
        changes.record(data, next, field, android.os.SystemClock.elapsedRealtime())
        return true
    }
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
        if (plugin != null && plugin.choices.isNotEmpty()) {
            Action(Icons.Outlined.Settings, "${plugin.name} settings", Lavender, settings)
        }
        var menu by remember(id) { mutableStateOf(false) }
        Box {
            Action(Icons.Outlined.MoreVert, "Note actions", Soft) { menu = true }
            DropdownMenu(menu, { menu = false }) {
                DropdownMenuItem(text = { Text(if (data.pin) "Unpin" else "Pin") }, onClick = { menu = false; edit(data.togglePin()) })
                DropdownMenuItem(text = { Text("Page links") }, onClick = { menu = false; links = true })
                if (row != null && row.rev > 0) DropdownMenuItem(text = { Text("Synced history") }, onClick = { menu = false; history() })
                if (row != null && !row.conflict) DropdownMenuItem(text = { Text("Move to Trash") }, onClick = { menu = false; trash() })
            }
        }
        TextButton(onClick = close) { Text("Done", fontSize = 16.sp) }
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
    Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 23.dp)) {
        Spacer(Modifier.height(12.dp))
        BasicTextField(title, { edit(data.withPage(page.set("title", it)), "title") },
            Modifier.fillMaxWidth().focusRequester(titleFocus).onFocusChanged { if (it.isFocused) active = "" },
            textStyle = TextStyle(color = Ink, fontSize = 30.sp, fontWeight = FontWeight.Bold),
            cursorBrush = SolidColor(Mint), singleLine = true,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Next),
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
                    Text(item.words.ifBlank { item.text("kind") } + "  ·  Desktop block",
                        Modifier.fillMaxWidth().padding(vertical = 8.dp).background(Panel, shape).padding(16.dp), color = Soft)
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
                    Row(Modifier.fillMaxWidth()) {
                        if (kind == "core.check") {
                            Checkbox(checked, { on ->
                                val changed = item.set("props", item.obj("props").set("checked", JsonPrimitive(on)))
                                edit(data.withBlocks(blocks.toMutableList().apply { set(index, changed) }))
                            }, Modifier.size(38.dp))
                        }
                        if (kind == "core.bullet") Text("•  ", Modifier.padding(top = 5.dp), color = Mint)
                        BasicTextField(value, { input ->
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
                            event.type == KeyEventType.KeyDown && event.key == Key.Backspace &&
                                value.selection == TextRange.Zero && value.composition == null && join(index)
                        }.onFocusChanged { if (it.isFocused) active = bid }
                            .padding(vertical = 5.dp).heightIn(min = 28.dp),
                            textStyle = TextStyle(color = if (checked) Soft else Ink,
                                fontSize = if (kind == "core.heading") 22.sp else 18.sp, lineHeight = 27.sp,
                                fontFamily = if (kind == "core.code") FontFamily.Monospace else FontFamily.Default),
                            cursorBrush = SolidColor(Mint),
                            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                            decorationBox = { field -> Box {
                                if (value.text.isEmpty() && blocks.size == 1) Text("Start writing…", color = Soft, fontSize = 18.sp)
                                field()
                            } })
                    }
                    LaunchedEffect(focus, bid) {
                        if (bid == focus) {
                            value = TextFieldValue(body, TextRange(cursor.coerceIn(0, body.length)))
                            target.requestFocus()
                            focus = ""
                        }
                    }
                }
            }
        }
        Spacer(Modifier.fillMaxWidth().height(110.dp).clickable {
            val last = blocks.lastOrNull { it.editable }
            if (last == null) insert(false) else { focus = last.text("id"); cursor = last.words.length }
        })
    }
    HorizontalDivider(color = Edge)
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        IconButton(enabled = changes.canUndo(data), onClick = { changes.step(data, false)?.let(save) }) {
            Icon(Icons.AutoMirrored.Outlined.Undo, "Undo")
        }
        IconButton(enabled = changes.canRedo(data), onClick = { changes.step(data, true)?.let(save) }) {
            Icon(Icons.AutoMirrored.Outlined.Redo, "Redo")
        }
        Action(Icons.Outlined.Add, "Add paragraph") { insert(false) }
        Action(Icons.Outlined.CheckBox, "Add task", Mint) { insert(true) }
        val index = blocks.indexOfFirst { it.text("id") == active }
        if (index >= 0) {
            var formats by remember(active) { mutableStateOf(false) }
            val current = blocks[index]
            Box {
                Action(Icons.Outlined.TextFormat, "Block style") { formats = true }
                DropdownMenu(formats, { formats = false }) {
                    for ((kind, label) in listOf("core.paragraph" to "Paragraph", "core.heading" to "Heading",
                        "core.bullet" to "Bullet", "core.check" to "Task", "core.code" to "Code")) {
                        val converted = current.asKind(kind)
                        DropdownMenuItem(text = { Text(label) }, enabled = converted != null, onClick = {
                            formats = false
                            if (converted != null) edit(data.withBlocks(blocks.toMutableList().apply { set(index, converted) }))
                        })
                    }
                    if (index > 0) DropdownMenuItem(text = { Text("Join previous block") },
                        enabled = data.joinPrevious(index) != null, onClick = { formats = false; join(index) })
                }
            }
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
        Text("${blocks.size} " + if (blocks.size == 1) "block" else "blocks", color = Soft, fontSize = 13.sp)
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
