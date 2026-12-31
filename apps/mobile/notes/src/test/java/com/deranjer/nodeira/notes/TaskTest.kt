package com.deranjer.nodeira.notes

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class TaskTest {
    @Test fun repeatAndDemote(){
        val m=Json.parseToJsonElement("""{"date":"2026-03-07","anchor":"2026-03-07","zone":"America/New_York","frequency":"daily","remindAt":"2026-03-07T14:00:00Z"}""").jsonObject
        val item=block("Milk",true).scheduled(m)
        val next=item.checkItem(true,Instant.parse("2026-03-07T18:00:00Z"))
        assertEquals("2026-03-08T13:00:00Z",next.schedule?.text("remindAt"))
        assertEquals("false",next.obj("props").text("checked"))
        val split=note("vault",null).withBlocks(listOf(item)).editBlock(0,"Milk\nTea")
        assertEquals(m,split.blocks[0].schedule)
        assertNull(split.blocks[1].schedule)
        assertFalse("nodeiraTask" in item.asKind("core.paragraph")!!.obj("props"))
        assertNull(item.scheduled(null).schedule)
    }

    @Test fun monthEnd(){
        val m=Json.parseToJsonElement("""{"date":"2027-01-31","anchor":"2027-01-31","zone":"UTC","frequency":"monthly"}""").jsonObject
        val now=Instant.parse("2027-01-10T18:00:00Z")
        val feb=block("Bills",true).scheduled(m).checkItem(true,now)
        assertEquals("2027-02-28",feb.schedule?.text("date"))
        assertEquals("2027-03-31",feb.checkItem(true,now).schedule?.text("date"))
    }
}
