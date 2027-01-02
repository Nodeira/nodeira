package com.deranjer.nodeira.notes

import android.content.ClipboardManager
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.*
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.*
import androidx.compose.ui.text.*
import androidx.compose.ui.text.input.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.serialization.json.*

// Keep the native selection handles and IME while routing clipboard operations through document edits.
@Composable internal fun ClipboardActions(copy: () -> Unit, cut: () -> Unit, paste: () -> Unit,
    content: @Composable () -> Unit) {
    val system = LocalTextToolbar.current
    val latestCopy by rememberUpdatedState(copy)
    val latestCut by rememberUpdatedState(cut)
    val latestPaste by rememberUpdatedState(paste)
    val toolbar = remember(system) {
        object : TextToolbar by system {
            override fun showMenu(rect: androidx.compose.ui.geometry.Rect, onCopyRequested: (() -> Unit)?,
                onPasteRequested: (() -> Unit)?, onCutRequested: (() -> Unit)?, onSelectAllRequested: (() -> Unit)?) {
                system.showMenu(rect, onCopyRequested?.let { { latestCopy(); system.hide() } },
                    onPasteRequested?.let { { latestPaste(); system.hide() } },
                    onCutRequested?.let { { latestCut(); system.hide() } }, onSelectAllRequested)
            }
        }
    }
    CompositionLocalProvider(LocalTextToolbar provides toolbar) { content() }
}

@Composable internal fun ColumnScope.RangeEditor(data: JsonObject, section: TextSection, initial: TextRange,
    save: (JsonObject) -> Boolean, close: (Int, Int) -> Unit) {
    val clipboard = LocalContext.current.getSystemService(ClipboardManager::class.java)
    val focus = remember { FocusRequester() }
    var selection by remember { mutableStateOf(initial) }
    val range = selection.coerceIn(0, section.text.length)
    val a = range.min
    val b = range.max
    var problem by remember { mutableStateOf("") }
    fun replace(lines: Lines) {
        val next = section.replace(data, a, b, lines)
        if (next == null) { problem = "Edit scheduled tasks and protected blocks separately."; return }
        if (save(next)) {
            problem = ""
            selection = TextRange(a + lines.plain.length)
        }
    }
    fun copy() { if (a != b) clipboard.putLines(section.slice(a,b)) }
    fun cut() { if (a != b) { copy(); replace(listOf(emptyList())) } }
    fun paste() { clipboard.lines()?.let(::replace) }
    fun finish() {
        val index = section.first + section.index(range.end)
        close(index, range.end - section.start(index))
    }
    androidx.activity.compose.BackHandler { finish() }
    val annotated = remember(section.items) {
        buildAnnotatedString {
            section.items.forEachIndexed { i, item ->
                if (i > 0) append("\n")
                append(item.richText().filter(AnnotatedString(item.words)).text)
            }
        }
    }
    Column(Modifier.weight(1f).fillMaxWidth().padding(horizontal = 12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Select across blocks", Modifier.weight(1f), color = Mint)
            OutlinedButton({ finish() }) { Text("Back to note") }
        }
        Row(Modifier.horizontalScroll(rememberScrollState())) {
            Action(Icons.Outlined.SelectAll, "Select all") { selection = TextRange(0, section.text.length) }
            Action(Icons.Outlined.ContentCopy, "Copy", onClick = ::copy)
            Action(Icons.Outlined.ContentCut, "Cut", onClick = ::cut)
            Action(Icons.Outlined.ContentPaste, "Paste", onClick = ::paste)
        }
        if (a != b) {
            Row(Modifier.horizontalScroll(rememberScrollState())) {
                val start = section.first + section.index(a)
                val startOffset = a - section.start(start)
                InlineTools(section.items[section.index(a)], TextRange(startOffset), applyRange = { key, url ->
                    val remove = section.slice(a,b).flatten().all { key in it.marks }
                    val items = section.items.mapIndexed { i, item ->
                        val offset = section.start(section.first+i)
                        item.formatRange((a-offset).coerceIn(0,item.words.length),
                            (b-offset).coerceIn(0,item.words.length), key, url, remove)
                    }
                    save(data.withBlocks(data.blocks.take(section.first) + items + data.blocks.drop(section.first+items.size)))
                }) {}
            }
        }
        if (problem.isNotEmpty()) Text(problem, color = Peach)
        ClipboardActions(::copy, ::cut, ::paste) {
            BasicTextField(TextFieldValue(annotated, range), { input ->
                if (input.text == section.text) selection = input.selection
                else {
                    val old = section.text
                    val start = old.commonPrefixWith(input.text).length.coerceAtMost(a)
                    val suffix = old.substring(start).commonSuffixWith(input.text.substring(start)).length.coerceAtMost(old.length-b)
                    val text = input.text.substring(start, input.text.length - suffix)
                    val lines = readClip(text, null)
                    val updated = section.replace(data, start, old.length - suffix, lines)
                    if (updated != null && save(updated)) selection = input.selection
                    else problem = "Edit scheduled tasks and protected blocks separately."
                }
            }, Modifier.fillMaxWidth().weight(1f).focusRequester(focus).onPreviewKeyEvent {
                if (!it.isCtrlPressed || it.type != KeyEventType.KeyDown) false else when (it.key) {
                    Key.C -> { copy(); true }
                    Key.X -> { cut(); true }
                    Key.V -> { paste(); true }
                    else -> false
                }
            }.padding(vertical = 10.dp), textStyle = TextStyle(color = Ink, fontSize = 17.sp, lineHeight = 28.sp),
                cursorBrush = SolidColor(Mint))
        }
        LaunchedEffect(Unit) { focus.requestFocus() }
    }
}
