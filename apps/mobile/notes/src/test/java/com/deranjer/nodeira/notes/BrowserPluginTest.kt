package com.deranjer.nodeira.notes

import java.io.File
import java.time.LocalDate
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Assume.assumeNotNull
import org.junit.Test

class BrowserPluginTest {
    @Test fun editBrowserJournalAndReadHabitHistory() {
        val path = System.getenv("NODEIRA_BROWSER_FEED")
        assumeNotNull(path)
        val feed = Json.decodeFromString<ResponsePage>(File(requireNotNull(path)).readText())
        assertFalse(feed.more)
        val empty = Replica()
        val replica = empty.merge(empty.request(), feed)
        val owner = replica.rows.values.single { it.current.text("name") == "Plugin vault" }.current
        val vault = owner.text("vault")
        val bundled = requireNotNull(PagePlugin.parse(javaClass.getResource("/journal.json")!!.readText()))
        val plugins = owner.plugins(bundled)
        assertEquals(3, plugins.size)
        val journal = plugins.getValue(JOURNAL)
        val day = LocalDate.parse("2024-02-29")
        val (same, id) = replica.openPlugin(vault, journal, day)
        assertSame(replica, same)
        assertEquals(dailyId(vault, "$JOURNAL/$day"), id)
        val entry = replica.rows.getValue(id).current
        assertEquals("Excellent", journal.fields.first().display(entry.meta))
        assertEquals("High", journal.fields.single { it.label == "Energy" }.display(entry.meta))
        assertEquals(JsonPrimitive(true), entry.meta[journal.fields.single { it.label == "Outside" }.key])
        assertEquals("Birdsong", entry.meta.text("listeningTo"))
        val habits = plugins.getValue("nodeira-habits")
        assertEquals("Hike", habits.fields.single { it.key == "walk" }.label)
        val tracker = replica.rows.getValue(dailyId(vault, "${habits.id}/$day")).current
        assertEquals(2, replica.history(habits, tracker).completed("walk"))
        val batch = replica.edit(entry.field("listeningTo", "Android change")).request()
        assertEquals(1, batch.changes.size)
        File("$path.batch").writeText(Json.encodeToString(batch))
    }
}
