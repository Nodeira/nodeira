package com.deranjer.nodeira.notes

import java.time.LocalDate
import java.time.YearMonth
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class JournalTest {
    private val journal = requireNotNull(PagePlugin.parse(javaClass.getResource("/journal.json")!!.readText()))
    private val vault = "01940000-0000-7000-8000-000000000000"
    private val day = LocalDate.parse("2026-12-27")
    private val data = buildJsonObject { put("vault", vault); putJsonArray("folders") {} }
    private val clean = Replica("server", 1, mapOf(vault to Row(1, data, data)))

    @Test fun trashPreservesJournalIdentityAndFolderContents() {
        val (first, id) = clean.openPlugin(vault, journal, day)
        val raw = first.rows.getValue(id).current
        val entry = raw.field("mood", "happy")
        val edited = first.edit(entry)
        val folder = raw.obj("entry").text("folder")
        val month = YearMonth.from(day)
        val hidden = edited.folderTrash(vault, folder, true)
        assertTrue(hidden.pluginMonth(vault, journal, month).isEmpty())
        assertEquals(entry, hidden.rows.getValue(id).current)
        val restored = hidden.folderTrash(vault, folder, false)
        assertEquals(entry, restored.pluginMonth(vault, journal, month)[day])
        val removed = restored.trash(id, true)
        assertTrue(removed.pluginMonth(vault, journal, month).isEmpty())
        assertEquals(id, removed.openPlugin(vault, journal, day).second)
        assertEquals(entry.page, removed.trash(id, false).pluginMonth(vault, journal, month)[day]?.page)
        val local = Row(1, raw, entry)
        assertNull(local.mergeNote(removed.rows.getValue(id).current))
    }

    @Test fun captureReusesInboxAndKeepsLineBreaks() {
        val first = clean.capture(vault, "a", "Line one\n\nLine three")
        val folderId = first.rows.getValue("a").current.obj("entry").text("folder")
        assertEquals("1302354e-0905-5531-b0ea-780a7cb06c56", folderId)
        assertEquals(listOf("Line one", "", "Line three"), first.rows.getValue("a").current.blocks.map { it.words })
        val second = first.capture(vault, "b", "Another")
        assertEquals(1, second.rows.getValue(vault).current.items("folders").size)
        assertEquals(vault, second.request().changes.single().id)
        val hidden = second.folderTrash(vault, folderId, true).capture(vault, "c", "At root")
        assertEquals("", hidden.rows.getValue("c").current.obj("entry").text("folder"))
    }

    @Test fun matchesRustDailyIdsAndStagesFolder() {
        val (first, id) = clean.openPlugin(vault, journal, day)
        assertEquals("d8f73e10-34e0-5743-bbdf-64a79940b01f", id)
        val entry = first.rows.getValue(id).current
        assertEquals("2dcd3ef6-63e8-5eb5-87fe-c973f9c8a837", entry.obj("entry").text("folder"))
        assertEquals("c69e835c-da64-5204-aa42-6e245b1047e9", entry.blocks.single().text("id"))
        assertNotEquals(id, first.openPlugin(vault, journal, day.plusDays(1)).second)
        val sent = first.request()
        assertEquals(vault, sent.changes.single().id)
        val second = first.merge(sent, ResponsePage("server", listOf(sent.changes.single().copy(rev = 2)), false))
        assertEquals(id, second.request().changes.single().id)
    }

    @Test fun renamedDesktopEntryKeepsBodyAndExtensionData() {
        val (first, id) = clean.openPlugin(vault, journal, day)
        val raw = first.rows.getValue(id).current
        val desktop = raw.withPage(raw.page.set("id", "legacy").set("title", "Sunday"))
            .withBlocks(listOf(block("Coffee"))).field("weather", "sun").field("mood", "good")
        val pulled = clean.merge(clean.request(), ResponsePage("server", listOf(Change("legacy", 2, desktop)), false))
        val (again, opened) = pulled.openPlugin(vault, journal, day)
        assertSame(pulled, again)
        assertEquals("legacy", opened)
        val edited = desktop.field("mood", "great").field("listeningTo", "Birdsong")
        assertEquals("Great  •  Birdsong", journal.summary(edited))
        assertEquals("sun", edited.meta.text("weather"))
        assertEquals("Sunday", edited.page.text("title"))
        assertEquals(desktop.blocks, edited.blocks)
        assertEquals("legacy", again.edit(edited).request().changes.single().id)
        assertEquals("", journal.summary(edited.field("mood", "").field("listeningTo", "")))
    }

    @Test fun concurrentVaultRenameReplaysOnlyFolderAddition() {
        val (first, _) = clean.openPlugin(vault, journal, day)
        val merged = first.merge(first.request(), ResponsePage("server",
            listOf(Change(vault, 2, data.set("name", "Work"))), false))
        val update = merged.request().changes.single()
        assertEquals(2L, update.rev)
        assertEquals("Work", update.data.text("name"))
        assertEquals("Journal", update.data.items("folders").single().text("name"))
    }

    @Test fun calendarUsesMondayFirstAndPadsCompleteWeeks() {
        val leap = YearMonth.of(2024, 2).weeks()
        assertEquals(5, leap.size)
        assertEquals(listOf(null, null, null, LocalDate.of(2024, 2, 1)), leap.first().take(4))
        assertEquals(LocalDate.of(2024, 2, 29), leap.last()[3])
        assertNull(leap.last().last())
        val six = YearMonth.of(2026, 3).weeks()
        assertEquals(6, six.size)
        assertTrue(six.all { it.size == 7 })
        assertEquals(31, six.flatten().filterNotNull().size)
        assertEquals(4, YearMonth.of(2021, 2).weeks().size)
    }

    @Test fun backfillIsScopedToVaultAndMonthAndReopensEditedPage() {
        val other = "01940000-0000-7000-8000-000000000001"
        val otherData = data.set("vault", other)
        val initial = clean.copy(rows = clean.rows + (other to Row(2, otherData, otherData)))
        val past = day.minusMonths(1)
        val month = YearMonth.from(past)
        val today = initial.openPlugin(vault, journal, day).first
        val second = today.openPlugin(other, journal, past).first
        assertTrue(second.pluginMonth(vault, journal, month).isEmpty())
        val (added, id) = second.openPlugin(vault, journal, past)
        val page = added.rows.getValue(id).current
        val edited = added.edit(page.withPage(page.page.set("title", "A long walk")).field("mood", "good"))
        val entries = edited.pluginMonth(vault, journal, month)
        assertEquals(setOf(past), entries.keys)
        assertEquals("A long walk", entries.getValue(past).page.text("title"))
        assertEquals("good", entries.getValue(past).meta.text("mood"))
        val (again, reopened) = edited.openPlugin(vault, journal, past)
        assertSame(edited, again)
        assertEquals(id, reopened)
        assertNotEquals(id, again.openPlugin(other, journal, past).second)
    }

    @Test fun catalogDrivesNonDailyTemplateAndFields() {
        val raw = java.io.File("../../../packages/plugin-spec/examples/reading.json").readText()
        val catalog = data.set("pagePlugins", buildJsonObject {
            put("reading-log", Json.parseToJsonElement(raw))
        })
        val plugin = catalog.plugins(journal).values.single()
        assertFalse(plugin.daily)
        val (first, id) = clean.openPlugin(vault, plugin, day)
        val entry = first.rows.getValue(id).current
        assertEquals("reading-log", entry.pluginId)
        assertEquals("Books", first.rows.getValue(vault).current.items("folders").single().text("name"))
        assertEquals(listOf("What stood out?", "", "What should I try?"), entry.blocks.map { it.words })
        assertEquals("", entry.meta.text("date"))
        assertEquals("Ada  •  Finished", plugin.summary(entry.field("author", "Ada").field("status", "finished")))
        assertNotEquals(id, first.openPlugin(vault, plugin, day).second)
        assertTrue(catalog.set("disabledPlugins", buildJsonArray { add(plugin.id) }).plugins(journal).isEmpty())
    }

    @Test fun rejectsUnknownOrInvalidDefinitionsWithoutLosingOtherPlugins() {
        val raw = Json.parseToJsonElement(javaClass.getResource("/journal.json")!!.readText()).jsonObject
        assertEquals(journal.id, data.plugins(journal)[journal.id]?.id)
        assertTrue(data.set("pagePlugins", buildJsonObject {}).plugins(journal).isEmpty())
        for (bad in listOf(raw.set("apiVersion", JsonPrimitive(3)), raw.set("script", "ignored"),
            raw.set("id", "tasks"), raw.set("schedule", "hourly"),
            raw.set("fields", JsonArray(raw.items("fields") + raw.items("fields"))))) {
            assertNull(PagePlugin.parse(bad.toString()))
        }
        val mixed = data.set("pagePlugins", buildJsonObject {
            put("wrong", raw)
            put(journal.id, raw)
            put("invalid", JsonNull)
        })
        assertEquals(setOf(journal.id), mixed.plugins(journal).keys)
    }
}
