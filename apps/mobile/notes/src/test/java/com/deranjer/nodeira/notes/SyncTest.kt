package com.deranjer.nodeira.notes

import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class SyncTest {
    private val a = note("vault", "folder")
    private val id = a.page.text("id")
    private val b = note("vault", null)
    private val clean = Replica("server", 2, mapOf(id to Row(1, a, a), b.page.text("id") to Row(2, b, b)))

    @Test fun resumeAcknowledgesLaterPagesWithoutLosingNewerTyping() {
        val submitted = a.togglePin()
        val newer = submitted.editBlock(0, "newer")
        val sent = clean.edit(submitted).request()
        val incoming = b.togglePin()
        val interim = clean.edit(newer).merge(sent, ResponsePage("server",
            listOf(Change(b.page.text("id"), 3, incoming)), true))
        val resumed = Json.decodeFromString<Replica>(Json.encodeToString(interim))
        assertEquals(3L, resumed.request().after)
        assertEquals(sent.changes, resumed.request().changes)
        assertEquals(incoming, resumed.rows.getValue(b.page.text("id")).current)
        val final = resumed.merge(resumed.request(), ResponsePage("server", listOf(Change(id, 4, submitted)), false))
        assertNull(final.pending)
        assertEquals(Change(id, 4, newer), final.request().changes.single())
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectEmptyContinuation() {
        clean.merge(clean.request(), ResponsePage("server", emptyList(), true))
    }

    @Test fun preservesFormattedRunsAndUnknownBlocks() {
        val bold = buildJsonObject {
            put("type", "text")
            put("text", "Hi 🐈")
            putJsonArray("marks") { add("bold") }
        }
        val plugin = block().set("kind", "custom.clock")
        val decorated = a.withBlocks(listOf(block().set("content", JsonArray(listOf(bold))), plugin))
        val changed = decorated.editBlock(0, "Hi 🐇\nHello")
        assertEquals("Hi 🐇", changed.blocks[0].words)
        assertEquals(bold["marks"], changed.blocks[0].items("content")[0]["marks"])
        assertEquals("Hello", changed.blocks[1].words)
        assertEquals(plugin, changed.blocks[2])
        assertEquals(decorated.blocks[0]["id"], changed.blocks[0]["id"])
        assertNotEquals(changed.blocks[0]["id"], changed.blocks[1]["id"])
        assertEquals(changed, changed.editBlock(2, "ignored"))
    }

    @Test fun localTypingDuringUploadSurvivesAcknowledgement() {
        val typed = a.editBlock(0, "Draft")
        val local = clean.edit(typed)
        val batch = local.request()
        assertEquals(id, batch.changes.single().id)
        val latest = typed.editBlock(0, "Draft 2")
        val state = local.copy(pending = batch).edit(latest)
        val restored = Json.decodeFromString<Replica>(Json.encodeToString(state))
        assertEquals(batch, restored.request())
        val next = restored.merge(batch, ResponsePage("server", listOf(Change(id, 3, typed)), false))
        assertEquals(Change(id, 3, latest), next.request().changes.single())
    }

    @Test fun mergeDifferentBlocksAndJournalFieldsAcrossReplicas() {
        val base = a.withBlocks(listOf(block("a"),block("b"))).field("date","2026-12-27")
        val left = base.editBlock(0,"A").field("mood","calm")
        val right = base.editBlock(1,"B").field("energy","high")
        val state = Replica("server",1,mapOf(id to Row(1,base,left)))
        val merged = state.merge(state.request(), ResponsePage("server",listOf(Change(id,2,right)),false))
        val result = merged.request().changes.single()
        assertEquals(2L,result.rev)
        assertEquals(listOf("A","B"),result.data.blocks.map { it.words })
        assertEquals("high",result.data.meta.text("energy"))
        assertEquals("calm",result.data.meta.text("mood"))
        assertEquals(result.data,Row(1,base,right).mergeNote(left))
        assertNull(Row(1,base,left).mergeNote(right.field("mood","sad")))
        assertNull(Row(1,base,left).mergeNote(right.withBlocks(right.blocks.reversed())))
    }

    @Test fun conflictIsScopedAndOtherDraftStillSyncs() {
        val phone = a.editBlock(0, "Phone")
        val desk = a.editBlock(0, "Desktop")
        val state = clean.edit(phone)
        val merged = state.merge(state.request(), ResponsePage("server", listOf(Change(id, 3, desk)), false))
        assertTrue(merged.rows.getValue(id).conflict)
        assertEquals(b.page.text("id"), merged.edit(b.togglePin()).request().changes.single().id)
        assertEquals(Change(id, 3, phone), merged.resolve(id, true).request().changes.single())
        assertEquals(desk, merged.resolve(id, false).rows.getValue(id).current)
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsServerChange() {
        clean.merge(clean.request(), ResponsePage("other", emptyList(), false))
    }
}
