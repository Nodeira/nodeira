package com.deranjer.nodeira.notes

import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.StickyNote2
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import kotlinx.serialization.json.*

val Ink = Color(0xFFE7EBF2)
val Soft = Color(0xFFA3AFBF)
val Mint = Color(0xFF72DFC5)
val Night = Color(0xFF11151B)
val Panel = Color(0xFF20252D)
val Edge = Color(0xFF2E3540)
val Green = Color(0xFF203B39)
val Peach = Color(0xFFFFC88D)
val Lavender = Color(0xFFB5B6FF)
val shape = RoundedCornerShape(14.dp)
val mobileColors = darkColorScheme(
    primary = Mint, onPrimary = Night, secondary = Mint, onSecondary = Night,
    secondaryContainer = Green, onSecondaryContainer = Mint, background = Night,
    onBackground = Ink, surface = Panel, onSurface = Ink, surfaceVariant = Panel,
    surfaceContainer = Panel, surfaceContainerHigh = Panel, surfaceContainerHighest = Panel,
    onSurfaceVariant = Soft, outline = Soft, outlineVariant = Edge, surfaceTint = Mint
)

private val destinations = listOf(
    "" to Icons.Outlined.Description, "Quick Notes" to Icons.AutoMirrored.Outlined.StickyNote2,
    "Tasks" to Icons.Outlined.TaskAlt, "Reminders" to Icons.Outlined.Notifications
)

@Composable internal fun DestinationBar(current: String, select: (String) -> Unit) {
    HorizontalDivider(color = Edge)
    Row(Modifier.fillMaxWidth().selectableGroup().padding(vertical = 6.dp)) {
        destinations.forEach { (key, icon) ->
            val selected = key == current
            val tint = if (selected) Mint else Soft
            Column(Modifier.weight(1f).selectable(selected, role = Role.Tab) { select(key) }
                .heightIn(min = 56.dp), horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center) {
                Box(Modifier.size(54.dp, 30.dp).background(if (selected) Green else Color.Transparent, CircleShape),
                    contentAlignment = Alignment.Center) {
                    Icon(icon, null, Modifier.size(22.dp), tint)
                }
                Text(key.ifEmpty { "Notes" }, color = tint, fontSize = 12.sp,
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal)
            }
        }
    }
}

@Composable internal fun AccountButton(profile: JsonObject?, click: () -> Unit) {
    val raw = profile?.text("avatar").orEmpty()
    val image = remember(raw) {
        if (raw.isBlank()) null else runCatching {
            val bytes = Base64.decode(raw, Base64.DEFAULT)
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size).asImageBitmap()
        }.getOrNull()
    }
    IconButton(click) {
        Box(Modifier.size(34.dp).clip(CircleShape).background(Green), contentAlignment = Alignment.Center) {
            if (image != null) Image(image, "Account", Modifier.fillMaxSize())
            else Icon(Icons.Outlined.PersonOutline, "Account", tint = Mint)
        }
    }
}

@Composable internal fun ScreenTitle(title: String, count: Int? = null, actions: @Composable RowScope.() -> Unit = {}) {
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f).padding(end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(title, Modifier.weight(1f, false), fontWeight = FontWeight.Bold, fontSize = 26.sp, lineHeight = 32.sp)
            if (count != null) Text(count.toString(), Modifier.padding(start = 8.dp)
                .background(Panel, CircleShape).padding(horizontal = 9.dp, vertical = 3.dp), color = Soft, fontSize = 13.sp)
        }
        actions()
    }
}

@Composable internal fun SearchBar(value: String, hint: String, change: (String) -> Unit,
                                   action: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.weight(1f).background(Panel, shape).padding(start = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.Search, null, Modifier.size(21.dp), tint = Soft)
            BasicTextField(value, change, Modifier.weight(1f).heightIn(min = 48.dp).padding(horizontal = 10.dp),
                textStyle = TextStyle(color = Ink, fontSize = 16.sp), singleLine = true, cursorBrush = SolidColor(Mint),
                decorationBox = { field -> Box(contentAlignment = Alignment.CenterStart) {
                    if (value.isEmpty()) Text(hint, color = Soft, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    field()
                } })
            if (value.isNotEmpty()) Action(Icons.Outlined.Close, "Clear search") { change("") }
        }
        Box(Modifier.background(Panel, shape)) { action() }
    }
}

@Composable internal fun PrimaryAction(label: String, click: () -> Unit) {
    Button(click, shape = RoundedCornerShape(12.dp), contentPadding = PaddingValues(horizontal = 14.dp)) {
        Icon(Icons.Outlined.Add, null, Modifier.size(19.dp))
        Text(label, Modifier.padding(start = 5.dp), fontWeight = FontWeight.SemiBold)
    }
}

@Composable internal fun SectionLabel(label: String) {
    Text(label, Modifier.padding(top = 10.dp, bottom = 2.dp), color = Mint,
        fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
}

@Composable internal fun EmptyView(icon: ImageVector, title: String, hint: String) {
    Column(Modifier.fillMaxWidth().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(icon, null, Modifier.size(36.dp), tint = Mint)
        Text(title, Modifier.padding(vertical = 8.dp), fontWeight = FontWeight.SemiBold)
        Text(hint, color = Soft, fontSize = 14.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable internal fun ActionSheet(title: String, close: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    ModalBottomSheet(onDismissRequest = close, containerColor = Panel,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp)
            .padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(title, fontWeight = FontWeight.Bold, fontSize = 21.sp)
            content()
        }
    }
}
