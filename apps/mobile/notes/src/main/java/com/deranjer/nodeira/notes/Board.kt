package com.deranjer.nodeira.notes

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.OpenDocument
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.draganddrop.dragAndDropTarget
import androidx.compose.ui.draganddrop.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Launch
import androidx.compose.material.icons.automirrored.outlined.NoteAdd
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.*
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import kotlin.math.*

private data class Viewport(val scale: Float, val offset: Offset) {
    fun screen(p: Offset) = p * scale + offset
    fun world(p: Offset) = (p - offset) / scale
    fun zoom(pivot: Offset, factor: Float, pan: Offset, density: Float): Viewport {
        val next = (scale * factor).coerceIn(.015f * density, 4 * density)
        return Viewport(next, pivot + pan - world(pivot) * next)
    }
}

private fun fit(cards: List<JsonObject>, size: Size, density: Float): Viewport {
    val rects = cards.map { it.bounds }
    if (rects.isEmpty()) return Viewport(density, size.center)
    val bounds = Rect(rects.minOf { it.left }, rects.minOf { it.top }, rects.maxOf { it.right }, rects.maxOf { it.bottom })
    val scale = minOf(size.width / (bounds.width + 56), size.height / (bounds.height + 56), density)
    return Viewport(scale.coerceAtLeast(.001f), size.center - bounds.center * scale)
}

private fun Wire.ends(cards: Map<String, JsonObject>, view: Viewport): Pair<Offset, Offset>? {
    val a = cards[from]?.bounds ?: return null
    val b = cards[to]?.bounds ?: return null
    return view.screen(a.port(side)) to view.screen(b.port(end))
}

private fun segmentDistance(p: Offset, a: Offset, b: Offset): Float {
    val v = b - a
    val d = p - a
    val fraction = ((d.x * v.x + d.y * v.y) / v.getDistanceSquared().coerceAtLeast(1f)).coerceIn(0f, 1f)
    return (d - v * fraction).getDistance()
}

@OptIn(ExperimentalFoundationApi::class, androidx.compose.ui.ExperimentalComposeUiApi::class)
@Composable internal fun Board(book: Notebook, vault: String, props: JsonObject, targets: List<JsonObject>,
    open: (String) -> Unit, change: (JsonObject) -> Unit, readonly: Boolean = false, dedicated: Boolean = false,
    sourceTitle: String = "", openSource: () -> Unit = {}) {
    var full by remember { mutableStateOf(false) }
    var dropped by remember { mutableStateOf<Uri?>(null) }
    var permission by remember { mutableStateOf<android.view.DragAndDropPermissions?>(null) }
    DisposableEffect(Unit) { onDispose { permission?.release() } }
    var selected by remember { mutableStateOf(emptySet<String>()) }
    var multi by remember { mutableStateOf(false) }
    var edge by remember { mutableStateOf<Wire?>(null) }
    var draft by remember { mutableStateOf<JsonObject?>(null) }
    fun dismissCard() { draft = null; dropped = null; permission?.release(); permission = null }
    var kind by remember { mutableStateOf("") }
    var connect by remember { mutableStateOf(false) }
    val cards = props.items("cards")
    LaunchedEffect(cards) { selected = selected.intersect(cards.map { it.text("id") }.toSet()) }
    val wires = props.wires()
    LaunchedEffect(wires) { if (edge !in wires) edge = null }
    val one = cards.find { it.text("id") == selected.singleOrNull() }
    val density = LocalDensity.current.density
    val uriHandler = LocalUriHandler.current
    val latest by rememberUpdatedState(props)
    val commit by rememberUpdatedState(change)
    fun clear() { selected = emptySet(); edge = null; multi = false }
    fun follow(card: JsonObject) {
        val url = card.text("href")
        val id = card.text("pageId")
        if (targets.any { it.page.text("id") == id }) { full = false; open(id) }
        else if (validWebAddress(url)) runCatching { uriHandler.openUri(url) }
    }
    @Composable fun content() {
        var size by remember { mutableStateOf(Size.Zero) }
        var camera by remember { mutableStateOf<Viewport?>(null) }
        val view = camera ?: fit(cards, size, density)
        var delta by remember { mutableStateOf(Offset.Zero) }
        var resize by remember { mutableStateOf(false) }
        val visible = if (delta == Offset.Zero) cards else cards.moveCards(selected, delta, resize)
        val byId = visible.associateBy { it.text("id") }
        fun add(type: String) {
            kind = type
            draft = canvasCard(type, view.world(size.center), cards)
        }
        fun zoom(factor: Float) { camera = view.zoom(size.center, factor, Offset.Zero, density) }
        val context = LocalContext.current
        val dropView by rememberUpdatedState(view)
        val dropTarget = remember(context) {
            object : DragAndDropTarget {
                override fun onDrop(event: DragAndDropEvent): Boolean {
                    val androidEvent = event.toAndroidDragEvent()
                    val uri = androidEvent.clipData?.getItemAt(0)?.uri ?: return false
                    if (uri.scheme != "content") return false
                    val activity = generateSequence(context) { (it as? android.content.ContextWrapper)?.baseContext }
                        .filterIsInstance<android.app.Activity>().firstOrNull() ?: return false
                    permission = activity.requestDragAndDropPermissions(androidEvent)
                    kind = "image"
                    dropped = uri
                    draft = canvasCard("image", dropView.world(size.center), latest.items("cards"))
                    return true
                }
            }
        }
        val height = if (full || dedicated) Modifier.fillMaxSize() else Modifier.height(420.dp)
        Column(Modifier.fillMaxWidth().then(height).clip(shape).background(Panel)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
                    when {
                        readonly -> TextButton(openSource) {
                            Icon(Icons.AutoMirrored.Outlined.Launch, "Open canvas", Modifier.size(18.dp))
                            Text(sourceTitle.ifBlank { "Linked canvas" }, Modifier.padding(start = 8.dp), maxLines = 1)
                        }
                        edge != null -> {
                            Action(Icons.Outlined.Close, "Deselect connection") { clear() }
                            OutlinedButton({ change(props.removeFromCanvas(emptySet(), edge)); clear() }) { Text("Disconnect") }
                        }
                        selected.isNotEmpty() || multi -> {
                            Action(Icons.Outlined.Close, "Clear selection") { clear() }
                            if (one != null) {
                                Action(Icons.Outlined.Edit, "Edit card", Mint) {
                                    kind = when {
                                        one.groupCard -> "group"
                                        one.text("href").isNotEmpty() -> "url"
                                        one.text("pageId").isEmpty() -> "text"
                                        targets.any { it.page.text("id") == one.text("pageId") && it.attachment.text("kind") == "Image" } -> "image"
                                        else -> "page"
                                    }
                                    draft = one
                                }
                                if (cards.size > 1) Action(Icons.Outlined.Cable, "Connect cards") { connect = true }
                                if (one.text("pageId").isNotEmpty() || one.text("href").isNotEmpty())
                                    Action(Icons.AutoMirrored.Outlined.Launch, "Open target") { follow(one) }
                            } else Text("${selected.size} selected", color = Mint)
                            Action(Icons.Outlined.SelectAll, "Select multiple", if (multi) Mint else Soft) { multi = !multi }
                            if (selected.isNotEmpty()) Action(Icons.Outlined.DeleteOutline, "Delete selected", mobileColors.error) {
                                change(props.removeFromCanvas(selected)); clear()
                            }
                        }
                        else -> {
                            Action(Icons.AutoMirrored.Outlined.NoteAdd, "Add card", Mint) { add("text") }
                            Action(Icons.Outlined.Description, "Add note or file") { add("page") }
                            Action(Icons.Outlined.Image, "Add image") { add("image") }
                            Action(Icons.Outlined.Link, "Add link") { add("url") }
                            Action(Icons.Outlined.CropFree, "Add group") { add("group") }
                        }
                    }
                }
                Action(if (full) Icons.Outlined.FullscreenExit else Icons.Outlined.Fullscreen,
                    if (full) "Exit full screen" else "Full screen") { full = !full }
            }
            val liveView by rememberUpdatedState(view)
            val liveSelection by rememberUpdatedState(selected)
            Box(Modifier.fillMaxWidth().weight(1f).clip(RoundedCornerShape(10.dp)).background(Night)
                .border(1.dp, Edge, RoundedCornerShape(10.dp))
                .onSizeChanged { size = it.toSize(); camera = null }
                .then(if (readonly) Modifier else Modifier.dragAndDropTarget(
                    shouldStartDragAndDrop = { it.mimeTypes().any { mime -> mime.startsWith("image/") } },
                    target = dropTarget))
                .pointerInput(props, readonly, density) {
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                        val start = liveView
                        val handle = !readonly && liveSelection.size == 1 && cards.any {
                            it.text("id") in liveSelection && (start.screen(it.bounds.bottomRight) - down.position).getDistance() < 23 * density
                        }
                        val card = cards.asReversed().sortedBy { it.groupCard }.firstOrNull { it.bounds.contains(start.world(down.position)) }
                        val id = card?.text("id")
                        val moving = when {
                            handle -> liveSelection
                            id == null -> emptySet()
                            id in liveSelection -> liveSelection
                            else -> setOf(id)
                        }
                        var drag = false
                        var transform = false
                        var cancelled = false
                        var distance = Offset.Zero
                        var currentView = start
                        try {
                            do {
                                val event = awaitPointerEvent(PointerEventPass.Initial)
                                if (event.changes.any { it.isConsumed }) { cancelled = true; break }
                                val pan = event.calculatePan()
                                distance += pan
                                if (event.changes.count { it.pressed } > 1) transform = true
                                if (transform || distance.getDistance() > viewConfiguration.touchSlop) {
                                    val step = if (drag) pan else distance
                                    drag = true
                                    if (transform || readonly || moving.isEmpty()) {
                                        delta = Offset.Zero
                                        val pivot = event.calculateCentroid(useCurrent = false)
                                        if (pivot.isSpecified) {
                                            currentView = currentView.zoom(pivot, event.calculateZoom(), step, density)
                                            camera = currentView
                                        }
                                    } else {
                                        camera = start; selected = moving; edge = null
                                        resize = handle
                                        delta = distance / start.scale
                                    }
                                    event.changes.forEach { it.consume() }
                                }
                            } while (event.changes.any { it.pressed })
                            if (!cancelled && !readonly && drag && delta != Offset.Zero && !transform) {
                                commit(props.set("cards", JsonArray(cards.moveCards(moving, delta, handle))))
                            } else if (!cancelled && !drag && !readonly && id == null) {
                                clear()
                                edge = wires.minByOrNull { w -> w.ends(byId, start)?.let { (a,b) ->
                                    segmentDistance(down.position,a,b)
                                } ?: Float.MAX_VALUE }?.takeIf { w -> w.ends(byId,start)?.let { (a,b) ->
                                    segmentDistance(down.position,a,b) < 16*density
                                } == true }
                            }
                        } finally { delta = Offset.Zero }
                    }
                }) {
                Canvas(Modifier.matchParentSize()) {
                    val gap = (24f * view.scale).coerceIn(12*density, 42*density)
                    var x = view.offset.x % gap
                    while (x < size.width) {
                        var y = view.offset.y % gap
                        while (y < size.height) { drawCircle(Edge, density, Offset(x,y)); y += gap }
                        x += gap
                    }
                    for (wire in wires) {
                        val (a,b) = wire.ends(byId, view) ?: continue
                        val v = (b-a) / (b-a).getDistance().coerceAtLeast(1f)
                        val color = if (wire == edge) Peach else Mint
                        drawLine(color, a, b, if (wire == edge) 4.dp.toPx() else 2.dp.toPx())
                        for (sign in listOf(-1,1)) drawLine(color, b, b - v*10.dp.toPx() +
                            Offset(-v.y, v.x)*(5.dp.toPx()*sign), 2.dp.toPx())
                    }
                }
                for (c in visible.sortedByDescending { it.groupCard }) key(c.text("id")) {
                    val id = c.text("id")
                    val p = view.screen(c.bounds.topLeft)
                    val w = c.bounds.width * view.scale
                    val h = c.bounds.height * view.scale
                    if (p.x < size.width && p.y < size.height && p.x+w > 0 && p.y+h > 0) {
                        val target = targets.find { it.page.text("id") == c.text("pageId") }
                        val chosen = id in selected
                        val border = if (chosen) Mint else if (c.groupCard) Lavender else Color(0xff465361)
                        val scale = (view.scale / density).coerceIn(.1f, 3f)
                        val tile = RoundedCornerShape((10*scale).dp)
                        Box(Modifier.wrapContentSize(Alignment.TopStart, unbounded = true)
                            .offset { IntOffset(p.x.roundToInt(),p.y.roundToInt()) }
                            .requiredSize((w/density).coerceIn(1f, 4000f).dp,(h/density).coerceIn(1f,4000f).dp)
                            .clip(tile).background(if (c.groupCard) Lavender.copy(alpha=.09f) else Panel)
                            .border(if (chosen) 2.dp else 1.dp, border, tile)
                            .clickable {
                                if (readonly) follow(c) else {
                                    edge = null
                                    selected = if (!multi) setOf(id) else if (chosen) selected - id else selected + id
                                }
                            }) {
                            if (target?.attachment?.text("kind") == "Image") BoardImage(book, target, null)
                            else Column(Modifier.padding((10*scale).dp)) {
                                val url = c.text("href")
                                val title = when {
                                    c.groupCard -> "GROUP"
                                    target != null -> target.displayName
                                    url.isNotEmpty() -> runCatching { java.net.URI(url).host }.getOrNull().orEmpty()
                                    else -> ""
                                }
                                if (title.isNotBlank()) Text(title, color = if (c.groupCard) Lavender else Mint,
                                    fontSize = (14*scale).sp, lineHeight = (19*scale).sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(c.text("label").ifBlank { if (target == null) url else target.blocks.firstOrNull()?.words.orEmpty() },
                                    fontSize = (16*scale).sp,
                                    lineHeight = (21*scale).sp,
                                    fontWeight = FontWeight.Medium, overflow = TextOverflow.Ellipsis)
                            }
                            if (chosen && selected.size == 1) Icon(Icons.Outlined.OpenInFull, "Drag to resize",
                                Modifier.align(Alignment.BottomEnd).size(24.dp).background(Green).padding(3.dp), tint = Mint)
                        }
                    }
                }
                if (camera != null && cards.isNotEmpty() && view.scale > fit(cards,size,density).scale * 1.1f) {
                    val viewportSize = size
                    val mini = fit(cards, Size(94*density,64*density), density)
                    Canvas(Modifier.align(Alignment.BottomEnd).padding(8.dp).size(94.dp,64.dp)
                        .clip(RoundedCornerShape(6.dp)).background(Panel.copy(alpha=.96f))
                        .pointerInput(mini) {
                            detectTapGestures { p ->
                                val current = liveView
                                camera = Viewport(current.scale, viewportSize.center - mini.world(p) * current.scale)
                            }
                        }) {
                        for (c in cards) drawRect(if (c.groupCard) Green else Soft, mini.screen(c.bounds.topLeft), c.bounds.size * mini.scale)
                        val topLeft = mini.screen(view.world(Offset.Zero))
                        val bottomRight = mini.screen(view.world(Offset(viewportSize.width,viewportSize.height)))
                        drawRect(Mint, topLeft, Size(bottomRight.x - topLeft.x, bottomRight.y - topLeft.y), style = Stroke(2.dp.toPx()))
                    }
                }
                if (cards.isEmpty()) Text(if (readonly) "Empty canvas" else "Add a card above to get started",
                    Modifier.align(Alignment.Center), color = Soft, fontSize = 14.sp)
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Action(Icons.Outlined.Remove, "Zoom out") { zoom(.8f) }
                Text("${(view.scale * 100 / density).roundToInt()}%", color = Soft, fontSize = 13.sp)
                Action(Icons.Outlined.Add, "Zoom in") { zoom(1.25f) }
                Action(Icons.Outlined.CenterFocusStrong, "Fit canvas") { camera = null }
                Spacer(Modifier.weight(1f))
                Text("${cards.size} cards", Modifier.padding(end = 12.dp), color = Soft, fontSize = 13.sp)
            }
        }
    }
    if (full) {
        // A floating dialog is measured against the display but clipped to the safe window
        // on edge-to-edge Android versions. Bound its content before measuring the board.
        val root = LocalView.current.rootView
        val safe = androidx.core.view.ViewCompat.getRootWindowInsets(root)?.getInsets(
            androidx.core.view.WindowInsetsCompat.Type.systemBars() or
                androidx.core.view.WindowInsetsCompat.Type.displayCutout())
        val available = (root.height - (safe?.top ?: 0) - (safe?.bottom ?: 0)) / density
        Dialog({ full = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
            Surface(Modifier.fillMaxWidth().height(available.dp)) { content() }
        }
    } else content()
    if (connect && one != null) ConnectionSheet(one, cards, { connect = false }) { id, side, end ->
        change(props.connected(one.text("id"), id, side, end))
        connect = false
        clear()
    }
    draft?.let { original ->
        val before = remember(original) { cards.find { it.text("id") == original.text("id") } }
        val owner = rememberCoroutineScope()
        CardSheet(book, kind, original, targets, dropped, ::dismissCard) { card, uri ->
            fun finish(value: JsonObject) {
                if (!owner.isActive) return
                val list = latest.items("cards").toMutableList()
                val i = list.indexOfFirst { it.text("id") == value.text("id") }
                if (list.getOrNull(i) != before) {
                    book.error.value = "This canvas card changed. Reopen it to edit the latest version."
                    dismissCard()
                    return
                }
                if (i < 0) list.add(value) else list[i] = value
                commit(latest.set("cards", JsonArray(list)))
                dismissCard()
                clear()
            }
            if (uri == null) finish(card) else book.canvasImage(vault, uri) { finish(card.set("pageId", it)) }
        }
    }
}

@Composable private fun BoardImage(book: Notebook, target: JsonObject?, uri: Uri?) {
    val context = LocalContext.current
    val bitmap by produceState<Bitmap?>(null, uri, target?.page?.text("id")) {
        value = withContext(Dispatchers.IO) {
            runCatching {
                val source = if (uri != null) ImageDecoder.createSource(context.contentResolver, uri)
                    else ImageDecoder.createSource(book.attachmentFile(requireNotNull(target)))
                ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
                    decoder.setTargetSampleSize((max(info.size.width, info.size.height) / 720).coerceAtLeast(1))
                }
            }.getOrNull()
        }
    }
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        bitmap?.let { Image(it.asImageBitmap(), target?.displayName ?: "Image preview", Modifier.fillMaxSize()) }
            ?: Text("Image preview unavailable", color = Soft)
    }
}

@Composable private fun ConnectionSheet(source: JsonObject, cards: List<JsonObject>, close: () -> Unit,
    save: (String, String, String) -> Unit) {
    val sides = listOf("left", "top", "right", "bottom")
    var side by remember { mutableStateOf("right") }
    var end by remember { mutableStateOf("left") }
    ActionSheet("Connect cards", close) {
        SectionLabel("From")
        Options(sides, side) { side = it }
        SectionLabel("To")
        Options(sides, end) { end = it }
        cards.filter { it != source }.forEachIndexed { i, card ->
            OutlinedButton({ save(card.text("id"), side, end) }, Modifier.fillMaxWidth()) {
                Text(card.text("label").ifBlank { card.text("href").ifBlank { "Card ${i+1}" } }, maxLines = 2)
            }
        }
    }
}

@Composable private fun CardSheet(book: Notebook, kind: String, card: JsonObject, targets: List<JsonObject>, initialUri: Uri?,
    close: () -> Unit, save: (JsonObject, Uri?) -> Unit) {
    var label by remember { mutableStateOf(card.text("label")) }
    var href by remember { mutableStateOf(card.text("href")) }
    var page by remember { mutableStateOf(card.text("pageId")) }
    var uri by remember { mutableStateOf(initialUri) }
    var query by remember { mutableStateOf("") }
    val image = kind == "image"
    val picker = rememberLauncherForActivityResult(OpenDocument()) { if (it != null) { page = ""; uri = it } }
    LaunchedEffect(Unit) { book.importError.value = "" }
    val busy by book.importing.collectAsState()
    val issue by book.importError.collectAsState()
    val clip = LocalContext.current.getSystemService(android.content.ClipboardManager::class.java)
    val target = targets.find { it.page.text("id") == page }
    val valid = when (kind) {
        "image", "page" -> page.isNotBlank() || uri != null
        "url" -> validWebAddress(href.trim())
        else -> label.isNotBlank() || kind == "group"
    }
    ActionSheet(when (kind) {
        "image" -> "Image card"; "url" -> "Web link"; "page" -> "Note or file"; "group" -> "Group"; else -> "Text card"
    }, { if (!busy) close() }) {
        if (image || kind == "page") {
            if (image) {
                if (target != null || uri != null) Box(Modifier.fillMaxWidth().height(160.dp)) { BoardImage(book, target, uri) }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton({ picker.launch(arrayOf("image/*")) }) {
                        Text(if (page.isEmpty() && uri == null) "Choose image" else "Replace")
                    }
                    if (page.isEmpty() && uri == null) OutlinedButton({
                        val content = clip.primaryClip
                        val source = content?.getItemAt(0)?.uri
                        if (source?.scheme == "content" && content.description.hasMimeType("image/*")) uri = source
                        else book.importError.value = "Copy an image first."
                    }) { Text("Paste image") }
                    else OutlinedButton({ page = ""; uri = null }) { Text("Remove") }
                }
                if (issue.isNotBlank()) Text(issue, color = Peach)
            }
            if (uri == null) {
                val available = targets.filter { (it.attachment.text("kind") == "Image") == image }
                if (available.isEmpty()) Text(if (image) "No images in this vault" else "No other notes or files", color = Soft)
                else {
                    OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth(),
                        label = { Text("Search this vault") }, singleLine = true)
                    Column(Modifier.heightIn(max = 168.dp).verticalScroll(rememberScrollState())) {
                        available.filter { it.displayName.contains(query, true) }.forEach { doc ->
                            Row(Modifier.fillMaxWidth().clickable { page = doc.page.text("id") },
                                verticalAlignment = Alignment.CenterVertically) {
                                RadioButton(doc == target, { page = doc.page.text("id") })
                                Text(doc.displayName, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }
        }
        if (kind == "url") OutlinedTextField(href, { href = it }, Modifier.fillMaxWidth(), singleLine = true,
            label = { Text("Web address") }, placeholder = { Text("https://") })
        OutlinedTextField(label, { label = it }, Modifier.fillMaxWidth(), minLines = if (kind == "text") 3 else 1,
            maxLines = 6, label = { Text(if (kind == "group") "Group name" else "Card text") })
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
            OutlinedButton(close, enabled = !busy) { Text("Cancel") }
            Spacer(Modifier.width(8.dp))
            Button({
                var next = card.set("label", label.ifBlank { target?.displayName ?: href.trim() })
                if (kind == "url") next = next.set("href", href.trim())
                if (image || kind == "page") next = next.set("pageId", page)
                save(next, uri)
            }, enabled = valid && !busy) { Text(if (busy) "Saving…" else "Save card") }
        }
    }
}
