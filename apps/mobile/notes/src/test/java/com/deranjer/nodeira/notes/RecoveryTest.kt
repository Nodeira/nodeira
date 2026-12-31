package com.deranjer.nodeira.notes

import java.io.ByteArrayOutputStream
import java.io.File
import java.util.UUID
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class RecoveryTest {
    @Test fun offlineDraftAndAttachment() {
        val dir = kotlin.io.path.createTempDirectory().toFile()
        try {
            val root = System.getenv("NODEIRA_PHONE_DRILL")?.let(::File)
            val vault = UUID.randomUUID().toString()
            val metadata = buildJsonObject {
                put("vault", vault); put("name", "Phone"); put("icon", "P"); putJsonArray("folders") {}
            }
            val seed = if (root == null) Replica(UUID.randomUUID().toString(), 1,
                mapOf(vault to Row(1, metadata, metadata)))
            else Replica().merge(Replica().request(),
                Json.decodeFromString<ResponsePage>(File(root, "prior.json").readText()))
            val owner = seed.rows.values.first { it.current.isVault }.current.text("vault")
            val original = seed.rows.values.firstOrNull { it.current.page.text("title") == "Before" }?.current
                ?: note(owner, null)
            val pending = seed.edit(original.withPage(original.page.set("title", "Stale pending")))
            val latest = pending.edit(original.withPage(original.page.set("title", "Phone draft")))
            val assets = Assets(dir)
            val id = UUID.randomUUID().toString()
            val file = assets.receive(id, "Phone only\r\n".byteInputStream())
            val record = attachmentRecord(owner, null, id, "offline.md", file)
            val snapshot = latest.copy(pending = pending.request(), rows = latest.rows + (id to Row(0, null, record)))
            val out = ByteArrayOutputStream()
            assertEquals(if (root == null) 0 else 1, snapshot.writeRecovery(out, assets))
            assertFalse(out.toString("UTF-8").contains("Stale pending"))
            assertTrue(out.toString("UTF-8").contains("Phone draft"))
            if (root != null) File(root, "phone.nodeira").writeBytes(out.toByteArray())
            assertTrue(file.delete())
            assertThrows(IllegalStateException::class.java) { snapshot.writeRecovery(out, assets) }
        } finally { dir.deleteRecursively() }
    }
}
