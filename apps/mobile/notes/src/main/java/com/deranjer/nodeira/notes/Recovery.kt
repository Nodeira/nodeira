package com.deranjer.nodeira.notes

import java.io.DataOutputStream
import java.io.OutputStream
import java.security.DigestOutputStream
import java.security.MessageDigest
import java.util.UUID
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

// Read by desktop sync/recovery/phone.rs. Network credentials and pending
// requests are deliberately absent. Every row comes from one immutable replica.
internal fun Replica.writeRecovery(output: OutputStream, assets: Assets): Int {
    require(UUID.fromString(server).toString() == server && rows.isNotEmpty())
    val digest = MessageDigest.getInstance("SHA-256")
    val stream = DigestOutputStream(output.buffered(), digest)
    val writer = DataOutputStream(stream)
    writer.writeBytes("NODEIRA-PHONE-1\n")
    writer.writeBytes(server)
    writer.writeLong(cursor)
    writer.writeInt(rows.size)
    var missing = 0
    for (vault in listOf(true, false)) for ((id, row) in rows) {
        if (row.current.isVault != vault) continue
        val bytes = Json.encodeToString(Change(id, row.rev, row.current)).encodeToByteArray()
        require(bytes.size <= 8 * 1024 * 1024)
        writer.writeInt(bytes.size)
        writer.write(bytes)
        if (row.current.isAttachment) {
            val file = assets.file(id)
            if (file.isFile) {
                val size = file.length()
                require(size in 0..MAX_ASSET)
                writer.writeLong(size)
                file.inputStream().use { check(it.copyTo(writer) == size) }
            } else {
                check(row.rev > 0)
                missing++
                writer.writeLong(-1)
            }
        }
    }
    stream.on(false)
    writer.write(digest.digest())
    writer.flush()
    return missing
}
