package com.deranjer.nodeira.notes

import java.time.LocalDate
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class JournalSettingsTest {
    private val raw = javaClass.getResource("/journal.json")!!.readText()
    private val journal = requireNotNull(PagePlugin.parse(raw))
    private val id = "01940000-0000-7000-8000-000000000000"
    private val vault = buildJsonObject {
        put("vault", id)
        putJsonArray("folders") {}
        putJsonObject("pagePlugins") { put(JOURNAL, Json.parseToJsonElement(raw)) }
    }
    private val start = Replica("server", 1, mapOf(id to Row(1, vault, vault)))
    private fun Replica.journal() = rows.getValue(id).current.plugins(journal).getValue(JOURNAL)
    private val original = start.journal()
    private val changes = original.choices.map {
        when (it.key) {
            "great" -> it.copy(name = "Delighted")
            "sad" -> it.copy(removed = true)
            else -> it
        }
    } + listOf(
        SettingItem("custom_calm", "Calm", kind = "mood"),
        SettingItem("custom_weather", "Weather", kind = "text"),
        SettingItem("custom_run", "Ran", kind = "checkbox"),
        SettingItem("custom_energy", "Energy", kind = "choice", options = "Low, High")
    )

    @Test fun preservesLegacyValuesAndRestoresFieldsAcrossSync() {
        val updated = start.withSettings(id, original, changes)
        val sent = updated.request().changes.single().copy(rev = 2)
        assertEquals(vault["pagePlugins"], sent.data["pagePlugins"])
        val remote = start.merge(start.request(), ResponsePage("server", listOf(sent), false))
        val configured = remote.journal()
        val mood = configured.fields.first()
        assertEquals("great", mood.stored("Delighted"))
        assertEquals("custom_calm", mood.stored("Calm"))
        assertFalse("Sad" in mood.options)
        val (opened, page) = remote.openPlugin(id, configured, LocalDate.parse("2026-12-27"))
        val entry = opened.rows.getValue(page).current.withBlocks(listOf(block("Memory")))
            .field("mood", "great").field("custom_weather", "Sunny")
            .field("custom_run", JsonPrimitive(true)).field("custom_energy", "high")
        assertEquals("Delighted  •  Sunny  •  Ran  •  High", configured.summary(entry))
        assertEquals("Sad", mood.display(entry.field("mood", "sad").meta))
        val hidden = opened.edit(entry).withSettings(id, configured, changes.map {
            if (it.key == "custom_weather") it.copy(removed = true) else it
        })
        assertFalse(hidden.journal().summary(entry).contains("Sunny"))
        val restored = hidden.withSettings(id, hidden.journal(), changes)
        assertEquals(entry, restored.rows.getValue(page).current)
        assertEquals(configured.summary(entry), restored.journal().summary(entry))
    }

    @Test fun rejectsInvalidOptionsAndConflictingNames() {
        assertFalse(original.validSettings(changes + SettingItem("custom_duplicate", " mood ", kind = "text")))
        assertFalse(original.validSettings(changes.map { it.copy(removed = true) }))
        assertFalse(original.validSettings(changes + SettingItem("custom_bad", "Scale", kind = "choice", options = "Ok,ok")))
    }

    @Test fun statsRespectRenamesAndMissingCheckboxes() {
        val state = start.withSettings(id, original, changes)
        val plugin = state.journal()
        val (opened, page) = state.openPlugin(id, plugin, LocalDate.parse("2024-02-29"))
        val data = opened.rows.getValue(page).current
        val fields = plugin.fields.associateBy { it.key }
        val mood = fields.getValue("mood")
        assertEquals("Delighted", mood.category(data.field("mood", "great"))?.label)
        assertEquals("Sad · Removed", mood.category(data.field("mood", "sad"))?.label)
        val run = fields.getValue("custom_run")
        assertNull(run.category(data))
        assertEquals("No", run.category(data.field(run.key, JsonPrimitive(false)))?.label)
        assertEquals("High", fields.getValue("custom_energy").category(data.field("custom_energy", "high"))?.label)
        assertNull(fields.getValue("custom_weather").category(data.field("custom_weather", "  ")))
    }

    @Test fun concurrentMoodAndFieldEditsMerge() {
        val local = start.withSettings(id, original, changes.filter { it.kind == "mood" })
        val other = start.withSettings(id, original, original.choices + changes.filter { it.kind != "mood" })
        val merged = local.merge(local.request(), ResponsePage("server", listOf(other.request().changes.single().copy(rev = 2)), false))
        assertEquals(start.withSettings(id, original, changes).journal(), merged.journal())
    }

    @Test fun competingRemovalsDoNotResurrectMoods() {
        fun removeFirst(first: Boolean) = start.withSettings(id, original, original.choices.mapIndexed { i, item ->
            item.copy(removed = (i < 3) == first)
        })
        val left = removeFirst(true)
        val right = removeFirst(false)
        val merged = left.merge(left.request(), ResponsePage("server", listOf(right.request().changes.single().copy(rev = 2)), false))
        val review = merged.journal()
        assertTrue(review.reviewSettings)
        assertTrue(review.fields.first().options.isEmpty())
        assertEquals("Great", review.fields.first().retired["great"])
        val (opened, page) = merged.openPlugin(id, review, LocalDate.parse("2024-02-29"))
        val data = opened.rows.getValue(page).current.field("mood", "great")
        assertEquals("Great · Removed", review.fields.first().category(data)?.label)
        val fixed = merged.withSettings(id, review, review.choices.map { it.copy(removed = it.key != "good") }).journal()
        assertFalse(fixed.reviewSettings)
        assertEquals(listOf("Good"), fixed.fields.first().options)
    }

    @Test fun overflowAndDuplicateLabelsKeepAllKeysForReview() {
        val moods = (0..26).map { SettingItem("custom_m$it", "Mood $it", kind = "mood") }
        val fields = (0..10).map { SettingItem("custom_f$it", "Field $it", kind = "text") }
        val left = start.withSettings(id, original, original.choices + moods.take(20) + fields.take(6))
        val right = start.withSettings(id, original, original.choices + moods.drop(20) + fields.drop(6))
        val merged = left.merge(left.request(), ResponsePage("server", listOf(right.request().changes.single().copy(rev = 2)), false))
        val review = merged.journal()
        assertTrue(review.reviewSettings)
        assertEquals(32, review.fields.first().options.size)
        assertEquals(12, review.fields.size)
        assertEquals(44, review.choices.size)
        val duplicate = journal.configured(buildJsonObject {
            putJsonObject("moods") { putJsonObject("custom_dup") { put("label", " GREAT ") } }
        })
        assertTrue(duplicate.reviewSettings)
        assertEquals("great", duplicate.fields.first().stored("Great"))
        assertEquals(6, duplicate.fields.first().options.size)
    }
}
