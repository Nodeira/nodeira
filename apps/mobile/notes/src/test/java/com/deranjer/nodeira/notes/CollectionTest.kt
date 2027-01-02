package com.deranjer.nodeira.notes

import org.junit.Assert.*
import org.junit.Test

class CollectionTest {
    @Test fun quickSearchCombinesTitleAndItems() {
        val draft = note("vault", "inbox")
        val list = draft.withPage(draft.page.set("title", "Market list"))
            .withBlocks(listOf(block("Fresh basil", true), block("Lemons", true)))
        assertTrue(list.matchesQuick("  LEMON   market basil "))
        assertTrue(list.matchesQuick(""))
        assertFalse(list.matchesQuick("market bread"))
    }

    @Test fun dateLabelsPreserveUnknownValues() {
        assertEquals("Today", shortDate(java.time.LocalDate.now().toString()))
        assertEquals("Tomorrow", shortDate(java.time.LocalDate.now().plusDays(1).toString()))
        assertEquals("", shortDate(""))
        assertEquals("unknown", timeLabel("unknown"))
    }
}
