package com.deranjer.nodeira.notes

import java.io.File
import java.io.InputStream
import java.util.UUID
import kotlinx.serialization.json.*

const val MAX_ASSET = 64L * 1024 * 1024
val JsonObject.isAttachment get() = obj("entry")["file"] is JsonObject
val JsonObject.attachment get() = obj("entry").obj("file")

// Never use provider-supplied filenames to address the private storage directory.
class Assets(private val root: File) {
    fun file(id: String): File {
        require(UUID.fromString(id).toString() == id)
        return File(root, id)
    }

    fun receive(id: String, input: InputStream, length: Long = -1): File {
        val dest = file(id)
        if (length > MAX_ASSET) throw SyncError("Attachments are limited to 64 MiB.")
        root.mkdirs()
        val temp = File.createTempFile("incoming-", ".part", root)
        try {
            temp.outputStream().use { output ->
                val buffer = ByteArray(64 * 1024)
                var total = 0L
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    total += count
                    if (total > MAX_ASSET) throw SyncError("Attachments are limited to 64 MiB.")
                    output.write(buffer, 0, count)
                }
                if (length >= 0 && total != length) throw SyncError("Incomplete file. Retry the transfer.")
                output.fd.sync()
            }
            synchronized(this) {
                if (!dest.exists()) check(temp.renameTo(dest))
            }
            return dest
        } finally {
            temp.delete()
        }
    }
}

fun attachmentRecord(vault: String, folder: String?, id: String, displayName: String, file: File): JsonObject {
    val name = displayName.substringAfterLast('/').substringAfterLast('\\')
        .filterNot { it.isISOControl() }.trim().take(240).ifBlank { "Attachment" }
    val kind = when (name.substringAfterLast('.', "").lowercase()) {
        "pdf" -> "Pdf"
        "png", "jpg", "jpeg", "gif", "webp", "bmp" -> "Image"
        "md", "markdown" -> "Markdown"
        else -> "Other"
    }
    val initial = note(vault, folder)
    var page = initial.page.set("id", id).set("title", name)
    var crlf = false
    if (kind == "Markdown") {
        if (file.length() > 4 * 1024 * 1024) throw SyncError("Markdown notes must fit within 4 MiB.")
        val text = try { file.readBytes().decodeToString(throwOnInvalidSequence = true) }
            catch (_: java.nio.charset.CharacterCodingException) { throw SyncError("Markdown must use UTF-8.") }
        crlf = text.contains("\r\n")
        page = page.set("blocks", JsonArray(listOf(block(text.replace("\r\n", "\n")))))
        if (page.toString().toByteArray().size > 4 * 1024 * 1024) throw SyncError("Markdown notes must fit within 4 MiB.")
    }
    val metadata = buildJsonObject { put("name", name); put("kind", kind); put("crlf", crlf) }
    return initial.set("entry", initial.obj("entry").set("editor", page).set("file", metadata))
}

fun JsonObject.markdownBytes(): ByteArray {
    val separator = if (attachment["crlf"] == JsonPrimitive(true)) "\r\n" else "\n"
    return blocks.joinToString("\n") { it.words }.replace("\n", separator).toByteArray()
}
