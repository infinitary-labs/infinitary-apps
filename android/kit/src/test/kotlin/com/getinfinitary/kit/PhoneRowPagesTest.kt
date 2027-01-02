package com.getinfinitary.kit

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * What the app adds to the computer's Settings pages (docs/android/settings-pages-that-change.md), the iPhone kit's
 * PhoneRowPagesTests: it asks the owner once for each `confirm`, sends each request as the script gives it, fills a
 * sealed row's hole with the field's words and hands them to nothing else, keeps the newest reading, and says when an
 * answer was lost. The script stand-in answers from a list; the rules across every order are
 * `phone-settings-rules.bounded.test.ts`'s.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class PhoneRowPagesTest {
    private class Home : RowPagesHome {
        val asked = mutableListOf<Pair<PhoneRequest, List<JsonElement>>>()
        val waits = mutableListOf<Boolean>()
        var answer: suspend (PhoneRequest) -> JsonElement = { JsonNull }
        override suspend fun ask(channel: PhoneRequest, args: List<JsonElement>, waits: Boolean): JsonElement {
            asked += channel to args
            this.waits += waits
            return answer(channel)
        }
        override val name = "harbor"
        override var inReach = true
        override var canChange = true
        override val changeRefusal: String? = "This phone can only look."
        override val changes = setOf("crew-approval")
    }

    private class Harness(test: TestScope, private val answers: List<PhoneBrowserGate.Answer> = listOf(PhoneBrowserGate.Answer.Yes)) {
        val home = Home()
        val inputs = mutableListOf<JsonElement>()
        val reasons = mutableListOf<String>()
        /** What the script answers next, by the event's type: its state beside its effects. */
        val says = mutableMapOf<String, (fresh: String) -> JsonElement>()
        private val script = PhoneSettingsScript { _, input ->
            val read = PhoneJson.format.parseToJsonElement(input)
            inputs += read
            val event = read["event"]
            PhoneJson.write(says[event["type"].text]?.invoke(event["fresh"].text.orEmpty()) ?: out())
        }
        val pages = PhoneRowPages(home, script, test.backgroundScope) { reasons += it; answers[reasons.size - 1] }
        fun event(type: String) = inputs.map { it["event"] }.last { it["type"].text == type }
    }

    private companion object {
        fun out(state: Map<String, Any?> = emptyMap(), vararg effects: Map<String, Any?>): JsonElement = StandInComputer.json(mapOf(
            "state" to state, "effects" to effects.toList(),
            "view" to mapOf("id" to "page", "title" to "Models", "under" to false, "rows" to emptyList<String>()),
        ))
        fun confirm(id: String, sealed: String? = null) = mapOf("do" to "confirm", "id" to id, "reason" to "Save the key") +
            (sealed?.let { mapOf("sealed" to it) } ?: emptyMap())
        fun pending(id: String, row: String) = mapOf("pending" to mapOf("id" to id, "row" to row))
        fun saves(id: String, sealed: String? = null) = mapOf("do" to "send", "id" to id, "channel" to "inf:settings:cost-limit:set",
            "args" to listOf(mapOf("usd" to mapOf(PhoneContract.sealedHole to "key"))), "takes" to "cost") + (sealed?.let { mapOf("sealed" to it) } ?: emptyMap())
        val reads = mapOf("do" to "read", "reads" to listOf(mapOf("as" to "cost", "channel" to "inf:settings:cost-limit:get")))
    }

    @Test fun aTypedKeyLeavesInItsOneRequestAfterTheOwnersYes() = runTest {
        val t = Harness(this)
        t.says["press"] = { fresh -> out(pending(fresh, "key"), confirm(fresh, "key")) }
        t.says["confirmed"] = { _ -> out(emptyMap(), saves(t.event("confirmed")["id"].text!!, "key")) }
        t.pages.open("models")
        t.pages.seal("key", "the-key")
        runCurrent()
        assertEquals(listOf("Save the key"), t.reasons)
        assertEquals("yes", t.event("confirmed")["answer"].text)
        val (channel, args) = t.home.asked.single()
        assertEquals(PhoneRequest.costLimitSet, channel)
        assertEquals("""[{"usd":"the-key"}]""", PhoneJson.write(kotlinx.serialization.json.JsonArray(args)))
        assertTrue(t.event("sent")["ok"].flag)
        assertFalse("The script never holds what was typed", t.inputs.any { PhoneJson.write(it).contains("the-key") })
    }

    @Test fun wordsFromAnEarlierPressNeverFillALaterChange() = runTest {
        val t = Harness(this, listOf(PhoneBrowserGate.Answer.No, PhoneBrowserGate.Answer.NoLock))
        t.says["press"] = { fresh -> out(pending(fresh, "key"), confirm(fresh, "key")) }
        t.pages.open("models")
        for (answer in listOf("no", "no-lock")) {
            t.pages.seal("key", "the-key")
            runCurrent()
            assertEquals(answer, t.event("confirmed")["answer"].text)
        }
        assertEquals(emptyList<Any>(), t.home.asked)
        // The words went with their no: another change under the same row has nothing to fill its hole.
        t.says["press"] = { fresh -> out(emptyMap(), saves(fresh, "key")) }
        t.pages.press("other")
        runCurrent()
        assertEquals("key", t.home.asked.single().second.single()["usd"][PhoneContract.sealedHole].text)
    }

    @Test fun aChangesAnswerStandsOverAReadingAlreadyOnItsWay() = runTest {
        val t = Harness(this)
        val slow = CompletableDeferred<JsonElement>()
        t.home.answer = { if (it == PhoneRequest.costLimit) slow.await() else JsonPrimitive("new") }
        t.says["open"] = { out(emptyMap(), reads) }
        t.says["press"] = { fresh -> out(emptyMap(), saves(fresh)) }
        t.pages.open("models")
        t.pages.press("cost")
        runCurrent()
        slow.complete(JsonPrimitive("old"))
        runCurrent()
        t.pages.back()
        runCurrent()
        assertEquals("new", t.inputs.last()["facts"]["answers"]["cost"].text)
    }

    @Test fun aLostAnswerIsSaidAsLostAndSentOnce() = runTest {
        val t = Harness(this)
        t.says["press"] = { fresh -> out(emptyMap(), saves(fresh)) }
        t.pages.open("models")
        t.home.answer = { throw PhoneError.Unconfirmed }
        t.pages.press("cost")
        runCurrent()
        assertTrue(t.event("sent")["away"].flag)
        assertNull(t.event("sent")["error"].text)
        assertEquals(1, t.home.asked.size)
    }

    @Test fun aPhoneThatMayOnlyReadSaysWhyAndOneOutOfReachSaysNothingOfIt() = runTest {
        val t = Harness(this)
        t.home.canChange = false
        t.pages.open("models")
        runCurrent()
        assertFalse(t.inputs.last()["facts"]["canChange"].flag)
        assertEquals("This phone can only look.", t.inputs.last()["facts"]["why"].text)
        t.home.inReach = false
        t.pages.returned()
        runCurrent()
        assertEquals("look", t.inputs.last()["event"]["type"].text)
        assertTrue(t.inputs.last()["facts"]["canChange"].flag)
    }
}
