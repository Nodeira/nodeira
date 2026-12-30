package com.deranjer.nodeira.notes

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeNotNull
import org.junit.Test

class AccountTest {
    @Test fun requireBareHttpsOrigin() {
        assertEquals("notes.example.org", AccountLogin("https://notes.example.org").origin.host)
        for (bad in listOf("http://notes.example.org", "https://u@notes.example.org", "https://example.org/a", "https://example.org/#test"))
            assertThrows(IllegalArgumentException::class.java) { AccountLogin(bad) }
    }

    @Test fun profileIsolation() {
        val key = profileKey("https://a.example.org", "one")
        assertEquals(key, profileKey("https://a.example.org/", "one"))
        assertNotEquals(key, profileKey("https://b.example.org", "one"))
        assertNotEquals(key, profileKey("https://a.example.org", "two"))
        assertTrue(key.matches(Regex("[a-f0-9]{64}-")))
        assertThrows(IllegalArgumentException::class.java) { profileKey("https://a.example.org", "") }
    }

    @Test fun nativeLogin() {
        val url = System.getenv("NODEIRA_LOGIN_URL")
        assumeNotNull(url)
        val ca = requireNotNull(System.getenv("NODEIRA_LOGIN_CA"))
        val trust = Transport(Device(requireNotNull(url), "t".repeat(40), ca))
        val account = AccountLogin(url, trust.client.newBuilder())
        val result = runBlocking { account.signIn("test", "example-only-long-password") }
        val session = Transport(result.copy(ca = ca))
        val page = session.exchange(Batch("", 0, emptyList()))
        val bytes = java.io.ByteArrayOutputStream()
        session.exportAccount(bytes)
        java.util.zip.ZipInputStream(bytes.toByteArray().inputStream()).use {
            assertEquals("manifest.json", it.nextEntry.name)
        }
        session.logout()
        assertThrows(SyncError::class.java) { session.exchange(Batch("", 0, emptyList())) }
        assertEquals("Personal", page.changes.single().data.text("name"))
    }
}
