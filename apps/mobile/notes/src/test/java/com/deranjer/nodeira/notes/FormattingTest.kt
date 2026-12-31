package com.deranjer.nodeira.notes

import java.io.File
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class FormattingTest {
    @Test fun standaloneCanvasAndLinkedPreviewKeepSeparateIds() {
        val source = canvasPage("vault","folder")
        val restored = Json.parseToJsonElement(source.toString()).jsonObject
        assertTrue(restored.isCanvasPage)
        assertEquals("folder",restored.obj("entry").text("folder"))
        val board = restored.blocks.single()
        val ref = figure("canvas-ref",restored.page.text("id")+"/"+board.text("id"))
        assertEquals("nodeira.canvas-ref",ref.text("kind"))
        assertEquals(board.text("id"),ref.obj("props").text("canvasId"))
        assertEquals(source.page.text("id"),ref.obj("props").text("pageId"))
        assertFalse(note("vault",null).withBlocks(listOf(board)).isCanvasPage)
    }

    @Test fun browserPagePreservesEmbedsDuringPhoneEdits() {
        val source = File("../../../packages/document-spec/fixtures/valid/formatting.json").readText()
        val stored = Json.parseToJsonElement(source).jsonObject
        val data = note("vault",null).withPage(stored)
        val first = data.blocks.first()
        assertTrue(first.editable)
        val formatted = first.formatRange(0,9,"blue")
        val run = formatted.items("content").first()
        assertEquals(listOf("blue","bold","highlight-yellow","italic","strike"),run.marks)
        assertEquals("https://example.org/",run.text("link"))
        assertEquals(first.words,formatted.words)
        assertEquals("callout",formatted.obj("props").text("decoration"))
        val updated = data.editBlock(0,"Formatted note!")
        assertEquals(data.blocks.drop(1),updated.blocks.drop(1))
        assertEquals("Review",updated.blocks[4].obj("props")["rows"]!!.jsonArray[1].jsonArray[0].jsonPrimitive.content)
        assertEquals("Next steps",updated.blocks[6].obj("props").items("cards").first().text("label"))
        assertEquals(1,updated.blocks[2].depth)
        assertEquals("rust",updated.blocks[3].obj("props").text("language"))
        assertEquals(updated,Json.parseToJsonElement(updated.toString()))
    }
    @Test fun listContinuationAndMarkSafety() {
        val list = block("Task").blockFormat("ordered")!!.blockFormat("indent")!!
        val split = note("home",null).withBlocks(listOf(list)).editBlock(0,"Task\nNext")
        assertEquals(listOf(1,2),numbers(split.blocks))
        assertEquals(1,split.blocks.last().depth)
        assertEquals(list,list.formatRange(0,4,"link","javascript:bad"))
        assertFalse(validWebAddress("file:///local"))
        assertTrue(validWebAddress("https://example.org"))
        val marked = list.formatRange(0,4,"strike")
        assertNull(marked.blockFormat("code"))
        assertEquals(list,marked.formatRange(0,4,"clear"))
    }
}
