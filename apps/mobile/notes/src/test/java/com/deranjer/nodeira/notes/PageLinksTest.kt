package com.deranjer.nodeira.notes

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class PageLinksTest {
    private val vault = buildJsonObject { put("vault", "personal"); put("folders", JsonArray(emptyList())) }
    private val a = note("personal", null)
    private val b = note("personal", null)
    private val c = note("personal", null)
    private val outside = note("other", null)
    private val JsonObject.id get() = page.text("id")
    private val state = Replica(rows = mapOf("personal" to Row(1, vault, vault)) +
        listOf(a, b, c, outside).associate { it.id to Row(1, it, it) })

    @Test fun renameTrashAndRestore() {
        assertNull(state.link(a, a.id, true))
        assertNull(state.link(a, outside.id, true))
        val linked = requireNotNull(state.link(a, b.id, true))
        val renamed = b.withPage(b.page.set("title", "New name"))
        val next = state.edit(linked).edit(renamed)
        assertEquals("New name", next.targets(linked).single { it.linked }.title)
        assertEquals(a.id, next.targets(renamed).single { it.backlink }.id)
        val deleted = next.trash(b.id, true)
        assertFalse(deleted.targets(linked).single { it.linked }.available)
        assertTrue(deleted.trash(b.id, false).targets(linked).single { it.linked }.available)
        assertNull(next.link(a, c.id, true))
        val unlinked = requireNotNull(next.link(linked, b.id, false))
        assertFalse(next.edit(unlinked).targets(renamed).any { it.backlink })
    }

    @Test fun inlineReferencesAreReadOnlyAndContributeBacklinks() {
        val run = buildJsonObject { put("type", "pageRef"); put("pageId", b.id) }
        val source = a.withBlocks(listOf(block().set("content", JsonArray(listOf(run)))))
        val next = state.edit(source)
        assertEquals(b.id, next.targets(source).single { it.inline }.id)
        assertTrue(next.targets(b).single { it.backlink }.id == a.id)
        assertNull(next.link(source, b.id, false))
    }

    @Test fun concurrentFirstLinksMerge() {
        val left = requireNotNull(state.link(a, b.id, true))
        val right = requireNotNull(state.link(a, c.id, true))
        val merged = requireNotNull(Row(1, a, left).mergeNote(right))
        assertEquals(setOf(b.id, c.id), state.targets(merged).filter { it.linked }.map { it.id }.toSet())
        assertEquals(merged, Row(1, a, right).mergeNote(left))
    }
}
