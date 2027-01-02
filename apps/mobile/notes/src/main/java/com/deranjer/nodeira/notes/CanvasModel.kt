package com.deranjer.nodeira.notes

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import kotlinx.serialization.json.*
import kotlin.math.roundToInt

internal val JsonObject.groupCard get() = text("group") == "true"
internal val JsonObject.bounds: Rect get() {
    fun number(key: String, fallback: Int) = text(key).toFloatOrNull()?.takeIf { it.isFinite() } ?: fallback.toFloat()
    val x = number("x", 0)
    val y = number("y", 0)
    return Rect(x, y, x + number("width", if (groupCard) 460 else 230).coerceAtLeast(1f),
        y + number("height", if (groupCard) 300 else 130).coerceAtLeast(1f))
}

internal fun canvasCard(kind: String, center: Offset, cards: List<JsonObject>): JsonObject {
    val (w,h) = when (kind) {
        "group" -> 480 to 320
        "image" -> 340 to 240
        else -> 240 to 130
    }
    var origin = center - Offset(w / 2f, h / 2f)
    while (cards.any { (it.bounds.topLeft - origin).getDistance() < 18 }) origin += Offset(28f,28f)
    return buildJsonObject {
        put("id", java.util.UUID.randomUUID().toString())
        put("label", ""); put("group", kind == "group")
        put("width", w); put("height", h)
        put("x", origin.x.roundToInt()); put("y", origin.y.roundToInt())
    }
}

internal fun List<JsonObject>.moveCards(selected: Set<String>, delta: Offset, resize: Boolean): List<JsonObject> {
    val frames = filter { it.groupCard && it.text("id") in selected }.map { it.bounds }
    return map { card ->
        val r = card.bounds
        val chosen = card.text("id") in selected
        when {
            resize && chosen -> card.set("width", JsonPrimitive((r.width + delta.x).roundToInt().coerceAtLeast(100)))
                .set("height", JsonPrimitive((r.height + delta.y).roundToInt().coerceAtLeast(64)))
            resize -> card
            chosen || !card.groupCard && frames.any { r.left >= it.left && r.right <= it.right && r.top >= it.top && r.bottom <= it.bottom } ->
                card.set("x", JsonPrimitive((r.left + delta.x).roundToInt()))
                    .set("y", JsonPrimitive((r.top + delta.y).roundToInt()))
            else -> card
        }
    }
}

internal data class Wire(val from: String, val to: String, val side: String, val end: String, val index: Int = -1)
internal fun JsonObject.wires() = items("cards").filter { it.text("to").isNotEmpty() }.map {
    Wire(it.text("id"), it.text("to"), it.text("side").ifEmpty { "right" }, it.text("end").ifEmpty { "left" })
} + items("connections").mapIndexed { i, e ->
    Wire(e.text("source"), e.text("target"), e.text("sourceHandle").ifEmpty { "right" },
        e.text("targetHandle").ifEmpty { "left" }, i)
}

internal fun Rect.port(side: String) = when (side) {
    "top" -> topCenter
    "bottom" -> bottomCenter
    "left" -> centerLeft
    else -> centerRight
}

internal fun JsonObject.connected(from: String, to: String, side: String, end: String): JsonObject {
    val cards = items("cards")
    if (from == to || listOf(from,to).any { id -> cards.none { it.text("id") == id } } ||
        wires().any { it.copy(index = -1) == Wire(from, to, side, end) }) return this
    if (cards.any { it.text("id") == from && it.text("to").isEmpty() }) {
        return set("cards", JsonArray(cards.map {
            if (it.text("id") == from) it.set("to", to).set("side", side).set("end", end) else it
        }))
    }
    return set("connections", JsonArray(items("connections") + buildJsonObject {
        put("source", from); put("target", to); put("sourceHandle", side); put("targetHandle", end)
    }))
}

internal fun JsonObject.removeFromCanvas(ids: Set<String>, wire: Wire? = null): JsonObject {
    val remaining = items("cards").filterNot { it.text("id") in ids }.map {
        if (it.text("to") in ids || (wire?.index == -1 && it.text("id") == wire.from))
            JsonObject(it - "to" - "side" - "end") else it
    }
    return set("cards", JsonArray(remaining)).set("connections", JsonArray(items("connections").filterIndexed { i, edge ->
        i != wire?.index && edge.text("source") !in ids && edge.text("target") !in ids
    }))
}
