package com.deranjer.nodeira.notes

import java.time.LocalDate
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ReportsTest {
    private val raw = javaClass.getResource("/habits.json")!!.readText()
    private val plugin = requireNotNull(PagePlugin.parse(raw))
    private val vault = "01940000-0000-7000-8000-000000000000"
    private val day = LocalDate.parse("2024-03-01")

    @Test fun historyUsesSelectedDayAndOnlyMatchingPages() {
        val data = buildJsonObject { put("vault", vault); putJsonArray("folders") {} }
        var state = Replica(rows = mapOf(vault to Row(1, data, data)))
        fun add(date: LocalDate): JsonObject {
            val (next, id) = state.openPlugin(vault, plugin, date)
            val page = next.rows.getValue(id).current.field("walk", JsonPrimitive(true))
            state = next.edit(page)
            return page
        }
        val current = add(day)
        add(day.plusDays(1))
        add(day.minusDays(1))
        add(day.minusDays(7))
        val outside = add(day.minusDays(2)).set("vault", "another")
        state = state.edit(outside)
        val other = add(day.minusDays(3))
        state = state.edit(other.withPage(other.page.set("properties",
            other.page.obj("properties").set("pluginId", "other"))))
        val days = state.history(plugin, current)
        assertEquals(7, days.size)
        assertEquals("2024-02-29", days[1].date.toString())
        assertNull(days[2].meta)
        assertNull(days[3].meta)
        assertEquals(2, days.completed("walk"))
        val cleared = current.field("walk", JsonPrimitive(false))
        assertEquals(JsonPrimitive(false), cleared.meta["walk"])
        assertEquals(day.toString(), cleared.meta.text("date"))
        assertEquals(1, state.history(plugin, cleared).completed("walk"))
        assertEquals("Walk", plugin.summary(current))
    }

    @Test fun rejectsInvalidViewDefinitions() {
        for (bad in listOf(raw.replace("\"apiVersion\": 2", "\"apiVersion\": 1"),
            raw.replace("\"days\": 7", "\"days\": 32"), raw.replace("\"daily\"", "\"note\""),
            raw.replace("\"chart\"", "\"script\""), raw.replace("\"walk\", \"read\"", "\"oops\", \"read\""),
            raw.replace("\"walk\", \"read\"", "\"read\", \"read\""),
            raw.replace(", \"type\": \"checkbox\"", ""))) {
            assertNull(PagePlugin.parse(bad))
        }
    }
}
