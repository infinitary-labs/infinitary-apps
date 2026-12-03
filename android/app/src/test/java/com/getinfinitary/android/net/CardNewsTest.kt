package com.getinfinitary.android.net

import com.getinfinitary.android.R
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Card notifications (docs/android.md, "Card notifications"): which cards the computer sends are news for a phone in
 * the background. The rules are the computer's own `CardNotifier` (src/core/notifications.ts, cases in
 * src/core/notifications.test.ts): the first snapshot only seeds, a card is news when it reaches the stage, and a
 * reply is news when its author answers; a body update alone and an ended card are not.
 */
@RunWith(RobolectricTestRunner::class)
class CardNewsTest {
    private fun card(id: String, extra: String = "", title: String = "Footer fix", actions: String = "[]") =
        JSONObject("""{"id":"$id","author":"crewmate","title":"$title","actions":$actions$extra}""")

    private val merge = """[{"id":"merge","label":"Merge","effect":{"kind":"merge","after":"close"}}]"""
    private val choose = """[{"id":"small","label":"Small"},{"id":"large","label":"Large"}]"""

    @Test
    fun cardsAlreadyThereAtStartAreOldNews() {
        val watch = CardWatch()
        assertTrue(watch.observe(listOf(card("a"))).notices.isEmpty())
    }

    @Test
    fun aNewCardIsNewsOnce() {
        val watch = CardWatch().also { it.observe(emptyList()) }
        val first = watch.observe(listOf(card("a")))
        assertEquals(listOf("a"), first.notices.map { it.cardId })
        assertEquals(NoticeKind.Card, first.notices.single().kind)
        assertTrue(watch.observe(listOf(card("a"))).notices.isEmpty())
    }

    @Test
    fun aBodyUpdateAloneIsNotNews() {
        val watch = CardWatch().also { it.observe(listOf(card("a"))) }
        assertTrue(watch.observe(listOf(card("a", ""","body":"<p>changed</p>""""))).notices.isEmpty())
    }

    @Test
    fun aCardAwaitingItsAuthorsFirstCloseOutIsNotThereYet() {
        val watch = CardWatch().also { it.observe(emptyList()) }
        assertTrue(watch.observe(listOf(card("a", ""","awaiting":"answer""""))).notices.isEmpty())
        assertEquals(listOf("a"), watch.observe(listOf(card("a"))).notices.map { it.cardId })
    }

    @Test
    fun anAuthorsAnswerToACaptainReplyIsAReply() {
        val watch = CardWatch().also { it.observe(emptyList()) }
        watch.observe(listOf(card("a")))
        // The captain replied: the card stays on the stage, sent back, while its author answers.
        watch.observe(listOf(card("a", ""","awaiting":"answer","sentBackAt":1764000000000""")))
        val news = watch.observe(listOf(card("a")))
        assertEquals(NoticeKind.Reply, news.notices.single().kind)
        assertEquals(R.string.noticeReply, news.notices.single().ask)
    }

    @Test
    fun aCardThatLeftTheStageToAwaitItsAuthorReturnsAsAReply() {
        val watch = CardWatch().also { it.observe(emptyList()) }
        watch.observe(listOf(card("a")))
        assertEquals(listOf("a"), watch.observe(listOf(card("a", ""","awaiting":"answer""""))).gone)
        assertEquals(NoticeKind.Reply, watch.observe(listOf(card("a"))).notices.single().kind)
    }

    @Test
    fun anEndedCardIsNotNewsAndItsNotificationGoes() {
        val watch = CardWatch().also { it.observe(emptyList()) }
        watch.observe(listOf(card("a")))
        val news = watch.observe(listOf(card("a", ""","ended":{"how":"ended","at":1764000000000}""")))
        assertTrue(news.notices.isEmpty())
        assertEquals(listOf("a"), news.gone)
    }

    @Test
    fun aCardTheCaptainSawIsNotNewsAndItsNotificationGoes() {
        val watch = CardWatch().also { it.observe(emptyList()) }
        val seen = watch.observe(listOf(card("a", ""","currentUpdateSeen":true""")))
        assertTrue(seen.notices.isEmpty())
        assertEquals(listOf("a"), seen.gone)
    }

    @Test
    fun aCardThatLeftTheStackHasNothingLeftToSay() {
        val watch = CardWatch().also { it.observe(emptyList()) }
        watch.observe(listOf(card("a"), card("b")))
        assertEquals(listOf("a"), watch.observe(listOf(card("b"))).gone)
    }

    @Test
    fun aCardWithAMergeButtonAsksToMerge() {
        val watch = CardWatch().also { it.observe(emptyList()) }
        assertEquals(R.string.noticeReadyToMerge, watch.observe(listOf(card("a", actions = merge))).notices.single().ask)
    }

    @Test
    fun theOlderSettleMergeReadsAsAMerge() {
        val settle = """[{"id":"m","label":"Merge","effect":{"kind":"settle","mode":"merge"}}]"""
        val watch = CardWatch().also { it.observe(emptyList()) }
        assertEquals(R.string.noticeReadyToMerge, watch.observe(listOf(card("a", actions = settle))).notices.single().ask)
    }

    @Test
    fun aStoryNoteMergesOnItsOwn() {
        val watch = CardWatch().also { it.observe(emptyList()) }
        val story = card("a", ""","risk":{"blast":{"level":"low","why":"narrow"}}""")
        assertEquals(R.string.mergesOnItsOwn, watch.observe(listOf(story)).notices.single().ask)
    }

    @Test
    fun theOtherCardsAskByTheirKind() {
        val watch = CardWatch().also { it.observe(emptyList()) }
        val news = watch.observe(listOf(
            card("decision", actions = choose),
            card("note"),
            JSONObject("""{"id":"attention","author":"host","title":"t","actions":$choose}"""),
        )).notices.associate { it.cardId to it.ask }
        assertEquals(R.string.uiCardKindDecision, news["decision"])
        assertEquals(R.string.uiCardKindNote, news["note"])
        assertEquals(R.string.uiCardKindAttention, news["attention"])
    }

    @Test
    fun aReplyNamesTheAuthorsAnswerUnderTheCaptainsNewestReply() {
        val messages = listOf(
            JSONObject("""{"who":"captain","text":"Can it wait?"}"""),
            JSONObject("""{"who":"crewmate","text":"Old answer"}"""),
            JSONObject("""{"who":"captain","text":"And now?"}"""),
            JSONObject("""{"who":"host","text":"Card revised"}"""),
            JSONObject("""{"who":"crewmate","text":"  Yes,\n it can wait until Friday. ","revision":null}"""),
            JSONObject("""{"who":"crewmate","text":"revised","revision":{"n":2}}"""),
        )
        val notice = CardNotice(NoticeKind.Reply, "a", R.string.noticeReply, "Footer fix", null).withAnswer(messages)
        assertEquals("Yes, it can wait until Friday.", notice.answer)
        assertEquals("Footer fix\nYes, it can wait until Friday.", notice.body)
    }

    @Test
    fun aReplyAnsweredOnlyByARevisionNamesNoAnswer() {
        val messages = listOf(JSONObject("""{"who":"captain","text":"Can it wait?"}"""), JSONObject("""{"who":"host","text":"Card revised"}"""))
        assertNull(authorAnswer(messages))
    }

    @Test
    fun aLongBodyIsCutAtAWholeWordWithAnEllipsis() {
        val body = cutAtWord("Footer fix\n" + "word ".repeat(200), NOTICE_BODY_LIMIT)
        // 11 characters of name and line break, then 116 whole words of 5 each leaves room for 4 letters of the next: 595 and the ellipsis.
        assertEquals(596, body.length)
        assertTrue(body.endsWith("word…"))
    }

    @Test
    fun aTapOpensTheCardOnTheStackAndNothingForOneThatLeft() {
        val stack = listOf(card("a"), card("b"))
        assertEquals(1, pageOf(stack, "b"))
        assertNull(pageOf(stack, "gone"))
    }
}
