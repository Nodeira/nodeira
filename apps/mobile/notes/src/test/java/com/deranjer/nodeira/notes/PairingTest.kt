package com.deranjer.nodeira.notes

import com.google.zxing.BinaryBitmap
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.io.File
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Assume.assumeNotNull
import org.junit.Test

class PairingTest {
    @Test fun publicHttpsUsesPlatformTrustWhenCaOmitted() {
        val token = "a".repeat(64)
        val profile = Json.decodeFromString<Device>("""{"url":"https://notes.example.org","token":"$token"}""")
        assertNull(profile.ca)
        Transport(profile)
        assertThrows(IllegalArgumentException::class.java) { Transport(profile.copy(url = "http://notes.example.org")) }
        assertThrows(java.security.cert.CertificateException::class.java) { Transport(profile.copy(ca = "broken")) }
    }

    @Test fun onlyAnnounceNewerProductionBuilds() {
        for (value in listOf(null, "", "14.0", "-1", "014", "+14", "13", "12", "2147483648", "2100000001"))
            assertNull(productionUpdate(value, 13, true))
        assertNull(productionUpdate("14", 13, false))
        assertEquals(14, productionUpdate("14", 13, true))
    }

    @Test fun redeemOnceAndSyncOverPrivateTls() {
        val path = System.getenv("NODEIRA_TEST_QR")
        assumeNotNull(path)
        val pixels = File(requireNotNull(path)).readBytes()
        val source = PlanarYUVLuminanceSource(pixels, 1024, 1024, 0, 0, 1024, 1024, false)
        val code = QRCodeReader().decode(BinaryBitmap(HybridBinarizer(source))).text
        val invitation = Json.decodeFromString<Device>(code)
        val client = Transport(invitation)
        val device = invitation.copy(token = client.enroll())
        assertThrows(SyncError::class.java) { client.enroll() }
        val batch = Batch("", 0, emptyList())
        val initial = Transport(device).exchange(batch)
        assertNull(initial.releaseCode) // Debug clients ignore production releases.
        val server = initial.server
        assertTrue(server.isNotEmpty())
        val pageId = requireNotNull(System.getenv("NODEIRA_TEST_PAGE"))
        val versions = Transport(device).revisions(server, pageId)
        assertTrue(versions.size in 2..50)
        assertTrue(versions.first().rev > versions.last().rev)
        val api = Transport(device)
        val previous = api.revision(server, pageId, versions.last().rev)
        assertEquals(pageId, previous.text("id"))
        var replica = Replica()
        do {
            val request = replica.request()
            val response = api.exchange(request)
            replica = replica.merge(request, response)
        } while (response.more)
        val dir = kotlin.io.path.createTempDirectory("assets").toFile()
        try {
            val assets = Assets(dir)
            val desktop = replica.rows.entries.first { it.value.current.isAttachment && it.value.current.attachment.text("name") == "test.md" }
            assertEquals("# original", api.download(desktop.key, assets).readText())
            val id = java.util.UUID.randomUUID().toString()
            val file = assets.receive(id, "# Android\r\n".byteInputStream())
            val vault = desktop.value.current.text("vault")
            val data = attachmentRecord(vault, null, id, "phone.md", file)
            val batch = Batch(server, replica.cursor, listOf(Change(id, 0, data)))
            assertThrows(RejectedUpload::class.java) { api.exchange(batch) }
            assertThrows(SyncError::class.java) { api.upload(id, assets, java.util.UUID.randomUUID().toString(), replica.cursor) }
            assertThrows(SyncError::class.java) { api.download(id, Assets(File(dir, "probe"))) }
            api.upload(id, assets, server, replica.cursor)
            api.upload(id, assets, server, replica.cursor)
            val response = api.exchange(batch)
            assertEquals(data, response.changes.single().data)
            replica = replica.merge(batch, response)
            val other = Assets(File(dir, "other"))
            other.receive(id, "different".byteInputStream())
            assertThrows(SyncError::class.java) { api.upload(id, other, server, replica.cursor) }
            assertArrayEquals(file.readBytes(), api.download(id, Assets(File(dir, "fresh"))).readBytes())
        } finally { dir.deleteRecursively() }
        // The desktop replica linked its imported checklist to a managed file.
        val linked = replica.rows.values.single { it.current.page.text("title") == "Packing" }.current
        val media = replica.targets(linked).single { it.linked }
        assertEquals("note.ogg", media.title)
        val file = replica.rows.getValue(media.id).current
        assertEquals(linked.page.text("id"), replica.targets(file).single { it.backlink }.id)
        replica = replica.edit(requireNotNull(replica.link(linked, media.id, false)))
        val unlink = replica.request()
        assertEquals(linked.page.text("id"), unlink.changes.single().id)
        val reply = api.exchange(unlink)
        assertEquals(unlink.changes.single().data, reply.changes.single().data)
        replica = replica.merge(unlink, reply)
        assertFalse(replica.rows.getValue(linked.page.text("id")).dirty)
        assertTrue(replica.targets(file).none { it.backlink })
        // Rust seeded a concurrent 13-habit merge. Keep every key for review
        // while rendering at most twelve columns in either report.
        val work = replica.rows.values.single { it.current.isVault && it.current.text("name") == "Work" }
        val workId = work.current.text("vault")
        val journal = requireNotNull(PagePlugin.parse(javaClass.getResource("/journal.json")!!.readText()))
        val habits = work.current.plugins(journal).getValue("nodeira-habits")
        val alreadyReviewed = !System.getenv("NODEIRA_TEST_UPDATE").isNullOrEmpty()
        assertEquals(!alreadyReviewed, habits.reviewSettings)
        assertEquals(13, habits.choices.size)
        assertEquals(12, habits.fields.size)
        assertEquals(if (alreadyReviewed) "custom_8" else "custom_7", habits.fields.last().key)
        assertTrue(habits.views.all { it.fields == habits.fields.map(PluginField::key) })
        val legacy = Change(workId, work.rev, JsonObject(work.current - "pluginSettings"))
        assertThrows(RejectedUpload::class.java) {
            api.exchange(Batch(server, replica.cursor, listOf(legacy)))
        }
        replica = replica.withSettings(workId, habits, habits.choices.map {
            when {
                it.key == "walk" -> it.copy(removed = true)
                alreadyReviewed && it.key == "read" -> it.copy(name = "Study")
                else -> it
            }
        })
        val repair = replica.request()
        assertEquals(workId, repair.changes.single().id)
        val repaired = api.exchange(repair)
        assertEquals(repair.changes.single().data, repaired.changes.single().data)
        replica = replica.merge(repair, repaired)
        val after = replica.rows.getValue(workId)
        assertFalse(after.dirty)
        val resolved = after.current.plugins(journal).getValue(habits.id)
        assertFalse(resolved.reviewSettings)
        assertEquals(13, resolved.choices.size)
        assertEquals("custom_8", resolved.fields.last().key)
        val entry = replica.rows.getValue(pageId)
        assertTrue(entry.current.isNote)
        assertNotEquals(previous, entry.current.page)
        val restore = replica.edit(entry.current.withPage(previous)).request()
        assertEquals(entry.rev, restore.changes.single().rev)
        val confirmed = api.exchange(restore).changes.single()
        assertTrue(confirmed.rev > entry.rev)
        assertEquals(previous, confirmed.data.page)
        assertEquals(entry.current.page, api.revision(server, pageId, entry.rev))
        val invalid = Change("bad", 0, note("bad", null))
        assertThrows(RejectedUpload::class.java) {
            Transport(device).exchange(Batch(server, 0, listOf(invalid)))
        }
        assertThrows(SyncError::class.java) {
            Transport(device).exchange(batch.copy(server = "00000000-0000-0000-0000-000000000001"))
        }
    }
}
