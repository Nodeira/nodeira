package com.deranjer.nodeira.notes

import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class FolderTest {
    private val vault = "test"
    private val a = buildJsonObject { put("id", "a"); put("name", "Work"); put("parent", JsonNull) }
    private val b = a.set("id", "b").set("name", "Reading")
    private val original = buildJsonObject { put("vault", vault); put("folders", JsonArray(listOf(a,b))) }
    private val clean = Replica("host", 1, mapOf(vault to Row(1, original, original)))
    private val Replica.owner get() = rows.getValue(vault)
    private val Replica.tree get() = owner.current.folderMap()
    private fun Replica.pull(data: JsonObject) = merge(request(),
        ResponsePage("host", listOf(Change(vault, cursor + 1, data)), false))

    @Test fun syncedPositionsOverrideRevisionAndPins() {
        val child = a.set("id","child").set("parent","b")
        val folders = original.set("folders", JsonArray(listOf(b,a,child))).explorerFolders()
        assertEquals(listOf("b","child","a"),folders.map { it.text("id") })
        fun entry(folder: String, position: Int?, rev: Long): Row {
            val draft = note(vault,folder)
            val data = if (position == null) draft.togglePin() else draft.withPage(
                draft.page.set("properties", buildJsonObject { put("treePosition",position) }))
            return Row(rev,data,data)
        }
        val first = entry("child",-1024,1)
        val second = entry("child",1024,3)
        val unranked = entry("child",null,6)
        val parent = entry("b",1,8)
        val last = entry("a",-2048,9)
        val ordered = listOf(last,unranked,parent,second,first).sortedWith(explorerOrder(folders))
        assertEquals(listOf(first,second,unranked,parent,last),ordered)
    }

    @Test fun existingPageWaitsForNewFolderAndDoesNotLoseItsBody() {
        val page = note(vault, "a")
        val id = page.page.text("id")
        val withPage = clean.copy(rows = clean.rows + (id to Row(1, page, page)))
        val added = withPage.saveFolder(vault, null, "  Books  ", "b")
        val target = added.tree.keys.last()
        assertEquals("Reading / Books", added.tree.path(target))
        val moved = added.moveEntry(id, "a", target)
        assertEquals(vault, moved.request().changes.single().id)
        val committed = moved.pull(moved.owner.current)
        val change = committed.request().changes.single()
        assertEquals(id, change.id)
        assertEquals(page.page, change.data.page)
        assertEquals(target, change.data.obj("entry").text("folder"))
        assertEquals(committed, committed.moveEntry(id, "a", "b"))
        assertEquals("", committed.moveEntry(id, target, "").rows.getValue(id).current.obj("entry").text("folder"))
    }

    @Test fun rejectStaleNamesCyclesMissingAndHiddenDestinations() {
        val next = clean.saveFolder(vault, a, "Archive", "b")
        assertEquals(next, next.saveFolder(vault, a, "Old", null))
        assertEquals(next, next.saveFolder(vault, b, "Reading", "a"))
        assertEquals(next, next.saveFolder(vault, null, "Oops", "missing"))
        val hidden = next.folderTrash(vault, "b", true)
        assertEquals(hidden, hidden.saveFolder(vault, null, "Oops", "a"))
    }

    @Test fun independentRenameMoveAndTrashMerge() {
        val local = clean.saveFolder(vault, a, "Local", null)
        val remote = clean.saveFolder(vault, a, "Work", "b").folderTrash(vault, "b", true)
        val merged = local.pull(remote.owner.current)
        assertFalse(merged.owner.conflict)
        assertEquals("Reading / Local", merged.tree.path("a"))
        assertTrue("a" in merged.owner.current.hiddenFolders())
    }

    @Test fun competingNamesSurviveRestartAndLaterRevisions() {
        val local = clean.saveFolder(vault, a, "Phone", null).saveFolder(vault, null, "Extra", "a")
        val server = clean.saveFolder(vault, a, "Desktop", null)
        val disputed = local.pull(server.owner.current)
        assertTrue(disputed.owner.conflict)
        assertTrue(disputed.request().changes.isEmpty())
        val restored = Json.decodeFromString<Replica>(Json.encodeToString(disputed))
        val next = restored.pull(server.saveFolder(vault, b, "Changed", null).owner.current)
        assertEquals("Phone", next.owner.folderChoices.getValue("a").text("name"))
        assertEquals(next, next.chooseFolder(vault, disputed.owner, "a", true))
        for (phone in listOf(true,false)) {
            val result = next.chooseFolder(vault, next.owner, "a", phone)
            assertFalse(result.owner.conflict)
            assertEquals(if (phone) "Phone" else "Desktop", result.tree.getValue("a").text("name"))
            assertEquals("Changed", result.tree.getValue("b").text("name"))
            assertEquals(3, result.request().changes.single().data.items("folders").size)
        }
    }

    @Test fun crossDeviceCycleNeverEntersTheTree() {
        val merged = clean.saveFolder(vault, a, "Work", "b")
            .pull(clean.saveFolder(vault, b, "Reading", "a").owner.current)
        assertTrue(merged.owner.conflict)
        assertEquals("Work / Reading", merged.tree.path("b"))
        assertEquals(merged, merged.chooseFolder(vault, merged.owner, "a", true))
        assertFalse(merged.chooseFolder(vault, merged.owner, "a", false).owner.conflict)
    }
}
