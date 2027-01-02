package com.deranjer.nodeira.notes

import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class OrganizationTest {
    private val folders = listOf("a","b","c").map { buildJsonObject { put("name",it); put("id",it); put("parent",JsonNull) } }
    private val vault = buildJsonObject { put("vault","v"); put("name","Home"); put("folders",JsonArray(folders)) }
    private val clean = Replica("test",1,mapOf("v" to Row(1,vault,vault)))
    private val Replica.owner get() = rows.getValue("v")
    private fun Replica.pull(data:JsonObject) = merge(request(),ResponsePage("test",listOf(Change("v",cursor+1,data)),false))
    private fun manifest(name:String) = Json.parseToJsonElement(javaClass.getResource("/$name.json")!!.readText()).jsonObject

    @Test fun newVaultIsPublishedBeforeItsNotes() {
        val state = Replica("test").saveVault("v",null," Work ","work").edit(note("v",null))
        assertEquals("Work",state.owner.current.text("name"))
        assertEquals("v",state.request().changes.single().id)
        assertTrue(state.pull(state.owner.current).request().changes.single().data.isNote)
        assertEquals(state,state.saveVault("v",null,"New","star"))
    }

    @Test fun onlyMovedPageChangesAndOldGestureIsIgnored() {
        val pages=(1..3).map {
            val n=note("v","a")
            n.withPage(n.page.set("properties",buildJsonObject { put("treePosition",it*1024) }))
        }
        val ids=pages.map { it.page.text("id") }
        val state=clean.copy(rows=clean.rows+pages.associate { it.page.text("id") to Row(1,it,it) })
        val moved=state.reorder(vault,"a",false,ids,2,1)
        assertEquals(ids[2],moved.request().changes.single().id)
        assertEquals(1536L,moved.rows.getValue(ids[2]).rank())
        assertEquals(listOf(ids[0],ids[2],ids[1]),moved.fileSiblings(vault,"a").map { it.current.page.text("id") })
        assertSame(moved,moved.reorder(vault,"a",false,ids,2,1))
    }

    @Test fun concurrentOrderAndNameChoicesSurviveRestartAndAnotherRevision() {
        val moved=clean.reorder(vault,"",true,listOf("a","b","c"),2,0)
        val renamed=moved.saveVault("v",moved.owner.current,"Phone","home")
        val remote=vault.set("name","Server").set("folders",JsonArray(folders.reversed()))
        val conflict=renamed.pull(remote)
        assertEquals(setOf("name","order"),conflict.owner.vaultChoices.keys)
        assertTrue(conflict.request().changes.isEmpty())
        val restored=Json.decodeFromString<Replica>(Json.encodeToString(conflict)).pull(remote.set("extra","server"))
        val chosen=restored.resolveVaultField(restored.owner,"name",false)
        assertTrue(chosen.owner.conflict)
        val resolved=chosen.resolveVaultField(chosen.owner,"order",true)
        val synced=resolved.request().changes.single().data
        assertEquals("Server",synced.text("name"))
        assertEquals("server",synced.text("extra"))
        assertEquals("home",synced.text("icon"))
        assertEquals(listOf("c","a","b"),synced.folderMap().keys.toList())
    }

    @Test fun installingAndDisablingPluginsPreservesOtherDeviceEdits() {
        val journal=manifest("journal")
        val habits=manifest("habits")
        val id=habits.text("id")
        val added=clean.updatePlugins(vault,journal,id,habits)
        assertSame(added,added.updatePlugins(added.owner.current,journal,id,habits))
        assertSame(clean,clean.updatePlugins(vault,journal,id,vault))
        val changed=added.updatePlugins(added.owner.current,journal,JOURNAL).pull(vault.set("name","Remote"))
        assertEquals("Remote",changed.owner.current.text("name"))
        assertEquals(setOf(id),changed.owner.current.plugins(PagePlugin.parse(journal.toString())!!).keys)
        val enabled=changed.updatePlugins(changed.owner.current,journal,JOURNAL)
        assertTrue(enabled.owner.current.disabledIds.isEmpty())
        assertEquals(setOf(id,JOURNAL),enabled.owner.current.obj("pagePlugins").keys)
    }
}
