package com.deranjer.nodeira.notes

import androidx.compose.ui.geometry.Offset
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class BoardAndRangeTest {
    private fun card(id: String, center: Offset = Offset.Zero, type: String = "text") =
        canvasCard(type, center, emptyList()).set("id", id)

    @Test fun enclosedCardsMoveOnceAndResizingDoesNotMoveChildren() {
        val cards = listOf(card("group", type = "group"), card("child"), card("outside", Offset(230f,0f)))
        val moved = cards.moveCards(setOf("group", "child"), Offset(30f,12f), false)
        assertEquals(Offset(30f,12f), moved[1].bounds.center)
        assertEquals(cards.last(), moved.last())
        assertEquals(moved, cards.moveCards(setOf("group"), Offset(30f,12f), false))
        val resized = cards.moveCards(setOf("group"), Offset(50f,-500f), true)
        assertEquals(cards[1], resized[1])
        assertEquals(64f, resized.first().bounds.height)
    }

    @Test fun wiresPreserveLegacySideAndRemoveDanglingReferences() {
        val source = buildJsonObject { put("cards",JsonArray(listOf(card("a"),card("b"),card("c")))) }
        val board = source.connected("a","b","bottom","top").connected("a","c","right","left")
        assertEquals(2, board.wires().size)
        assertEquals(board, board.connected("a","b","bottom","top"))
        assertEquals("bottom",board.items("cards")[0].text("side"))
        assertEquals("b",board.removeFromCanvas(emptySet(),board.wires().last()).wires().single().to)
        assertEquals("c",board.removeFromCanvas(emptySet(),board.wires().first()).wires().single().to)
        assertTrue(board.removeFromCanvas(setOf("a")).wires().isEmpty())
    }

    @Test fun webClipboardRoundTripAndPlainTextFallback() {
        val first = block("Oak").formatRange(0,3,"bold").formatRange(0,3,"rose").formatRange(0,3,"link","https://example.org/")
        val last = block("Plan").formatRange(0,4,"highlight-yellow")
        val lines = listOf(first.items("content"), emptyList(), last.items("content"))
        assertEquals(lines, readClip(lines.plain, lines.clipHtml()))
        val web = "<div><strong>Oak</strong></div><div><br></div><div><s>Plan</s></div>"
        assertEquals(listOf("strike"), readClip(lines.plain,web).last().single().marks)
        assertTrue(readClip("Other",web).first().single().marks.isEmpty())
        assertFalse("link" in readClip("Oak","<a href=\"file:///tmp/no\">Oak</a>").first().single())
    }

    @Test fun rangeSpliceKeepsSurroundingMarksAndStopsAtFigures() {
        val source = note("vault",null).withBlocks(listOf(block("Warm").formatRange(0,4,"bold"),
            block("oak").formatRange(0,3,"italic"),figure("canvas"),block("End")))
        val section = source.blocks.section(1)!!
        assertEquals("Warm\noak",section.text)
        assertEquals("rm\no",section.slice(2,6).plain)
        val next = section.replace(source,2,6,readClip("ve\nsn",null))!!
        assertEquals(listOf("Wave","snak"),next.blocks.take(2).map { it.words })
        assertEquals(source.blocks.map { it.text("id") }, next.blocks.map { it.text("id") })
        assertEquals(listOf("bold"), next.blocks[0].items("content").first().marks)
        assertEquals(listOf("italic"), next.blocks[1].items("content").last().marks)
        assertEquals(source.blocks.drop(2),next.blocks.drop(2))
        val task = source.withBlocks(listOf(block("Start"),block("Buy",true).scheduled(buildJsonObject {})))
        assertNull(task.blocks.section(0)!!.replace(task,0,9,listOf(emptyList())))
    }
}
