package com.deranjer.nodeira.notes

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.util.AtomicFile
import java.io.ByteArrayOutputStream
import java.io.File
import kotlinx.serialization.*
import kotlinx.serialization.json.Json

/** Single writer, called under Notebook's disk mutex after the initial load. */
internal class ReplicaStore(context: Context, profile: String = "") : SQLiteOpenHelper(
    context, File(context.noBackupFilesDir, profile + "notes.sqlite3").absolutePath, null, 1
) {
    private val legacy = AtomicFile(File(context.noBackupFilesDir, profile + "replica.json"))
    private var committed: Replica? = null

    override fun onCreate(db: SQLiteDatabase) {
        // Chunk large notes and pending batches below Android's CursorWindow row limit.
        db.execSQL("""CREATE TABLE records (
            id TEXT NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL,
            PRIMARY KEY(id,part)) WITHOUT ROWID""")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        error("Unknown notes schema")
    }

    fun load(): Replica {
        var header: Replica? = null
        val rows = linkedMapOf<String, Row>()
        readableDatabase.rawQuery("SELECT id,part,data FROM records ORDER BY id,part", null).use { c ->
            var available = c.moveToFirst()
            while (available) {
                val key = c.getString(0)
                val buffer = ByteArrayOutputStream()
                var part = 0
                do {
                    check(c.getInt(1) == part++)
                    buffer.write(c.getBlob(2))
                    available = c.moveToNext()
                } while (available && c.getString(0) == key)
                val value = buffer.toString("UTF-8")
                if (key.isEmpty()) header = Json.decodeFromString<Replica>(value)
                else rows[key] = Json.decodeFromString<Row>(value).let {
                    if (it.dirty) it else it.copy(base = it.current)
                }
            }
        }
        val metadata = header
        if (metadata == null) {
            check(rows.isEmpty())
            val initial = if (legacy.baseFile.exists() || File(legacy.baseFile.path + ".bak").exists())
                Json.decodeFromString<Replica>(legacy.readFully().decodeToString())
            else Replica()
            save(initial)
            return initial
        }
        check(metadata.rows.isEmpty())
        return metadata.copy(rows = rows).also { committed = it }
    }

    fun save(snapshot: Replica) {
        val old = committed
        if (old === snapshot) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.compileStatement("INSERT INTO records VALUES(?,?,?)").use { insert ->
                fun write(key: String, bytes: ByteArray) {
                    db.delete("records", "id=?", arrayOf(key))
                    val chunk = 256 * 1024
                    for (start in bytes.indices step chunk) {
                        insert.bindString(1, key)
                        insert.bindLong(2, (start / chunk).toLong())
                        insert.bindBlob(3, bytes.copyOfRange(start, minOf(start + chunk, bytes.size)))
                        insert.execute()
                    }
                }
                if (old == null || old.cursor != snapshot.cursor || old.server != snapshot.server ||
                    old.pending !== snapshot.pending) {
                    write("", Json.encodeToString(snapshot.copy(rows = emptyMap())).encodeToByteArray())
                }
                for ((key, row) in snapshot.rows) {
                    require(key.isNotEmpty())
                    if (old?.rows?.get(key) !== row)
                        write(key, Json.encodeToString(row).encodeToByteArray())
                }
                old?.rows?.keys?.forEach {
                    if (it !in snapshot.rows) db.delete("records", "id=?", arrayOf(it))
                }
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        committed = snapshot
    }
}
