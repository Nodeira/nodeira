package com.deranjer.nodeira.notes

import java.time.LocalDate
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class SettingsTest {
    private val raw = Json.parseToJsonElement(javaClass.getResource("/habits.json")!!.readText())
    private val id = "01940000-0000-7000-8000-000000000000"
    private val plugin = requireNotNull(PagePlugin.parse(raw.toString()))
    private val data = buildJsonObject {
        put("vault", id)
        putJsonArray("folders") {}
        putJsonObject("pagePlugins") { put(plugin.id, raw) }
    }
    private val initial = Replica("server", 1, mapOf(id to Row(1, data, data)))
    private fun Replica.settings() = rows.getValue(id).current.plugins(plugin).getValue(plugin.id)

    @Test fun labelsAndHistorySurviveRemoveRestoreAndSync() {
        val (open, page) = initial.openPlugin(id, initial.settings(), LocalDate.parse("2026-12-26"))
        val checked = open.rows.getValue(page).current.field("walk", JsonPrimitive(true))
        val original = open.settings()
        val items = original.choices.map {
            if (it.key == "walk") it.copy(name = "Hike", removed = true) else it
        } + SettingItem("custom_abc", "Meditate")
        val updated = open.edit(checked).withSettings(id, original, items)
        val configured = updated.settings()
        assertEquals("", configured.summary(checked))
        assertTrue(configured.views.all { "walk" !in it.fields && it.fields.last() == "custom_abc" })
        assertEquals(data["pagePlugins"], updated.rows.getValue(id).current["pagePlugins"])
        val restored = updated.withSettings(id, configured, configured.choices.map { it.copy(removed = false) })
        assertEquals("Hike", restored.settings().summary(checked))
        assertEquals(checked, restored.rows.getValue(page).current)
        val incoming = restored.request().changes.single().copy(rev = 2)
        val fresh = initial.merge(initial.request(), ResponsePage("server", listOf(incoming), false))
        assertEquals(restored.settings(), fresh.settings())
    }

    @Test fun concurrentRenameKeepsDisjointChangesAndVaultMetadata() {
        val original = initial.settings()
        fun rename(key: String, name: String) = initial.withSettings(id, original,
            original.choices.map { if (it.key == key) it.copy(name = name) else it })
        val local = rename("walk", "Hike")
        val remote = rename("read", "Study").rows.getValue(id).current.set("name", "Work")
        val merged = local.merge(local.request(), ResponsePage("server", listOf(Change(id, 2, remote)), false))
        assertEquals(listOf("Hike", "Study"), merged.settings().fields.take(2).map { it.label })
        val retry = merged.request().changes.single()
        assertEquals(2L, retry.rev)
        assertEquals("Work", retry.data.text("name"))
        assertFalse(merged.merge(merged.request(), ResponsePage("server", listOf(retry.copy(rev = 3)), false))
            .rows.getValue(id).dirty)
    }

    @Test fun emptyAndDuplicateNamesAreRejectedAndEmptyTrackerIsRecoverable() {
        val original = initial.settings()
        assertFalse((original.choices + SettingItem("custom_x", " WALK ")).validNames())
        assertFalse(listOf(SettingItem("x", " ")).validNames())
        val empty = initial.withSettings(id, original, original.choices.map { it.copy(removed = true) }).settings()
        assertTrue(empty.fields.isEmpty() && empty.views.isEmpty())
        assertEquals(4, empty.choices.size)
    }
}
