package com.deranjer.nodeira.notes

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class EditorTest {
    private val blank = note("vault", null)
    private val styled = block("🌤").let {
        val run = it.items("content").single().set("marks", JsonArray(listOf(JsonPrimitive("bold"))))
        it.set("content", JsonArray(listOf(run)))
    }

    @Test fun conversionKeepsIdentityAndExtensions() {
        val original = styled.set("props", buildJsonObject { put("custom", true) })
        val heading = requireNotNull(original.asKind("core.heading"))
        assertEquals("2", heading.obj("props").text("level"))
        val task = requireNotNull(heading.asKind("core.check"))
        assertEquals("false", task.obj("props").text("checked"))
        assertEquals(original, task.asKind("core.paragraph"))
        assertNull(original.asKind("core.code"))
        assertNull(original.set("kind", "extension.clock").asKind("core.check"))
    }

    @Test fun joinPreservesRunsAndRefusesProtectedBlocks() {
        val left = block("A")
        val page = blank.withBlocks(listOf(left, styled))
        val joined = requireNotNull(page.joinPrevious(1)).blocks.single()
        assertEquals(left["id"], joined["id"])
        assertEquals("A🌤", joined.words)
        assertEquals(styled.items("content").single(), joined.items("content").last())
        for (right in listOf(block().set("kind", "core.code"), styled.set("extension", "keep"),
                styled.set("kind", "custom.calendar"))) {
            assertNull(blank.withBlocks(listOf(left, right)).joinPrevious(1))
        }
    }

    @Test fun bulletContinuesAndCodeKeepsLiteralNewline() {
        val bullet = blank.withBlocks(listOf(block().set("kind", "core.bullet")))
        assertEquals(listOf("core.bullet", "core.bullet"), bullet.editBlock(0, "a\nb").blocks.map { it.text("kind") })
        val code = blank.withBlocks(listOf(block().set("kind", "core.code"))).editBlock(0, "a\nb")
        assertEquals("a\nb", code.blocks.single().words)
        assertNull(code.blocks.single().asKind("core.paragraph"))
    }

    @Test fun undoGroupsTypingAndStopsAtRemoteEdits() {
        val history = EditHistory()
        val first = blank.editBlock(0, "a")
        val typed = first.editBlock(0, "ab")
        val split = typed.editBlock(0, "a\nb")
        history.record(blank, first, "body", 0)
        history.record(first, typed, "body", 400)
        history.record(typed, split, null, 410)
        assertEquals(typed, history.step(split, false))
        assertEquals(blank, history.step(typed, false))
        assertEquals(typed, history.step(blank, true))
        assertTrue(history.canRedo(typed))
        val remote = typed.togglePin()
        assertNull(history.step(remote, true))
        history.record(remote, split, "body", 440)
        assertEquals(remote, history.step(split, false))
        assertNull(history.step(remote, false))
    }
}
