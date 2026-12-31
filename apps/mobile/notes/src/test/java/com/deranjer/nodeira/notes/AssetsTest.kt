package com.deranjer.nodeira.notes

import java.io.InputStream
import java.util.UUID
import kotlinx.serialization.json.Json
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AssetsTest {
    @get:Rule val dir = TemporaryFolder()
    private val id = UUID.randomUUID().toString()

    @Test fun partialDownloadsNeverReplaceOriginals() {
        val assets = Assets(dir.root)
        assertThrows(IllegalArgumentException::class.java) { assets.file("../file") }
        assertThrows(SyncError::class.java) { assets.receive(id, "cut".byteInputStream(), 7) }
        assertTrue(dir.root.listFiles().isNullOrEmpty())
        assets.receive(id, "original".byteInputStream(), 8)
        assertEquals("original", assets.receive(id, "another".byteInputStream()).readText())
    }

    @Test fun enforcesLimitEvenForUnknownProviderSize() {
        val assets = Assets(dir.root)
        fun source(bytes: Long) = object : InputStream() {
            var left = bytes
            override fun read(): Int = error("expected a buffered read")
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                if (left == 0L) return -1
                val n = minOf(left, len.toLong()).toInt()
                left -= n
                return n
            }
        }
        assertThrows(SyncError::class.java) { assets.receive(id, source(MAX_ASSET + 1)) }
        assertTrue(dir.root.listFiles().isNullOrEmpty())
        assertEquals(MAX_ASSET, assets.receive(id, source(MAX_ASSET)).length())
    }

    @Test fun uploadQueueSurvivesRestartAndDoesNotBlockNotes() {
        val text = "# Travel\r\n\r\nMonday\r\n"
        val file = Assets(dir.root).receive(id, text.byteInputStream())
        val data = attachmentRecord("v", null, id, "../travel.md", file)
        assertEquals("travel.md", data.attachment.text("name"))
        assertArrayEquals(text.toByteArray(), data.markdownBytes())
        val state = Replica("server", 4, mapOf(id to Row(0, null, data))).edit(note("v", null))
        val restored = Json.decodeFromString<Replica>(Json.encodeToString(Replica.serializer(), state))
        assertEquals(setOf(id), restored.uploads())
        assertTrue(restored.request().changes.single().data.isNote)
        assertEquals(2, restored.request(id).changes.size)
    }
}
