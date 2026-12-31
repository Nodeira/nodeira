package com.deranjer.nodeira.notes

import kotlinx.serialization.json.JsonObject

// Document snapshots share untouched immutable JSON nodes. A different remote
// document invalidates the stack so undo cannot overwrite a sync merge.
internal class EditHistory {
    private val past = ArrayDeque<JsonObject>()
    private val future = ArrayDeque<JsonObject>()
    private var expected: JsonObject? = null
    private var typing: String? = null
    private var lastAt = 0L

    fun canUndo(current: JsonObject) = expected == current && past.isNotEmpty()
    fun canRedo(current: JsonObject) = expected == current && future.isNotEmpty()

    fun record(before: JsonObject, after: JsonObject, field: String?, now: Long) {
        if (before == after) return
        if (expected != before) {
            past.clear()
            typing = null
        }
        if (field == null || field != typing || now - lastAt !in 0..750) {
            if (past.size >= 32) past.removeFirst()
            past.addLast(before)
        }
        future.clear()
        expected = after
        typing = field
        lastAt = now
    }

    fun step(current: JsonObject, redo: Boolean): JsonObject? {
        if (expected != current) return null
        val next = (if (redo) future else past).removeLastOrNull() ?: return null
        (if (redo) past else future).addLast(current)
        typing = null
        expected = next
        return next
    }
}
