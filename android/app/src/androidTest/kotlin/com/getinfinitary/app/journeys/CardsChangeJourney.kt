package com.getinfinitary.app.journeys

import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.Configurator
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import java.util.Locale

/**
 * The `cards-change` part (scripts/android-test-plan.ts), what the iPhone's `testReadAChange` checks, for the request in
 * #2759 to read a change's lines from its card (docs/android/changes-lines.md): the merge card's line count takes a
 * finger and opens the change's files, which add up to it; a file opens on its added and deleted lines, each one said as
 * what it is, with text that looks like a page kept as text, a page at a time and a very long line cut; Back goes from the
 * lines to the files; a lost connection says so and Try again goes on; a newer version is offered and never swapped in;
 * Done returns to the card with its pick and its words; a choice waiting with Undo is sent once; and a change only another
 * computer holds names that computer.
 *
 * Data: the disposable test home's project, with no page online and a change of over a thousand files
 * (tests/helpers/phoneChange.ts).
 */
@RunWith(AndroidJUnit4::class)
class CardsChangeJourney : CardBodyJourney() {
    @Test fun aChangeIsReadFromItsCard() {
        launchFresh()
        join()
        cardTitle("Your phone is reading your Mac")
        val fixture = home("change-card")
        val title = fixture.getString("title")
        val files = fixture.getJSONObject("files")
        showCard(title)
        waitForShownBodyRevealed()

        // A pick and some words on the card, which reading the change must leave.
        reveal("the card's pick", ::isPick)
        device.tapWhenStill(pick().bounds.centerX(), pick().bounds.centerY())
        reveal("the card's field", ::isField)
        field().bounds.let { device.tapWhenStill(it.centerX(), it.centerY()) }
        assertTrue("No keyboard came for the card's field\n${dump()}", CardNodes.waitUntil(WAIT_MS) { CardNodes.keyboard(instrumentation) != null })
        device.executeShellCommand("input text $WORDS")
        keyboardDownIfUp()
        picked("The card never counted its pick and its words")

        // 1. The count is a control of a finger's size, and its change opens with every file counted.
        reveal("the card's line count", ::isCount)
        assertTrue("The count takes a whole finger: ${count().bounds}", count().bounds.height() >= dp(44) - 1)
        picture("change-count")
        val totals = listOf("added", "deleted").map { "%,d $it".format(Locale.US, fixture.getInt(it)) }
        // The card counts the generated files apart, so all it says adds up to the change.
        val counted = listOf("added", "deleted").map { what ->
            val said = Regex("([\\d,]+) $what").findAll(count().label).sumOf { it.groupValues[1].replace(",", "").toInt() }
            "%,d $what".format(Locale.US, said)
        }
        assertEquals("The card's counts add up: ${count().label}", totals, counted)
        openChange()
        val first = requireVisible(file(files, "picture"), "the change's first file", REACH_MS)
        assertTrue("The list names its files\n${dump()}", first.hasObject(By.textContains("art/logo.png")) || first.text.orEmpty().contains("art/logo.png"))
        seeText(fixture.getString("count"))
        eventually("The files never added up to the card's $totals") {
            val bar = nodes().firstOrNull { it.id == "change-size" }?.bounds
            nodes().firstOrNull { node -> bar?.contains(node.bounds) == true && totals.all { it in node.description } }
        }
        pictures("change-files") { requireVisible(file(files, "picture"), "the change's first file", REACH_MS) }

        // 2. The code file: each line says what the change did to it, hidden characters show as marks, and text that looks
        // like a page stays text.
        tap(file(files, "code"))
        line(fixture.getString("marked"))
        line(fixture.getString("pageLike"))
        line("3 Added")
        assertTrue("A line's number and sign are no stops of their own\n${dump()}", lines().none { it.label in listOf("3", "+", "-") })
        assertTrue("The title alone names the file\n${dump()}", nodes().count { it.className == "TextView" && it.label.endsWith("price.ts") } == 1)
        pictures("change-lines") { line(fixture.getString("marked")) }

        // 3. The long file goes on a page at a time, and the very long line is cut with what is left of it.
        backToFiles()
        tap(file(files, "long"))
        line("Show more")
        assertTrue("The first page ends before it", lines().none { fixture.getString("nextPage") in it.label })
        showOnScreen("Show more")
        lines().first { it.label == "Show more" }.bounds.let { device.tapWhenStill(it.centerX(), it.centerY()) }
        line(fixture.getString("nextPage"))
        backToFiles()
        tap(file(files, "wide"))
        line("wide wide wide")
        picture("change-wide")

        // 4. The connection drops: the lines say so, and Try again goes on once it is back.
        backToFiles()
        home("offline")
        tap(file(files, "renamed"))
        line("Try again")
        picture("change-dropped")
        home("online")
        eventually("Try again never read the lines once the connection was back", REACH_MS) {
            if (lines().any { "item.price * item.count" in it.label }) return@eventually true
            lines().firstOrNull { it.label == "Try again" && it.visible }?.bounds?.let { device.tapWhenStill(it.centerX(), it.centerY()) }
            CardNodes.waitUntil(2_000) { lines().any { "item.price * item.count" in it.label } }.takeIf { it }
        }

        // 5. The card moves on with a file open: its lines stay, and the newer version is offered over them.
        home("change-newer")
        requireVisible(NEWER, "the offer of the newer version", REACH_MS)
        line("item.price * item.count")
        picture("change-newer")
        tap(NEWER)
        assertTrue("The newer version is offered once\n${dump()}", waitForGone(NEWER, REACH_MS))
        tap(file(files, "code"))
        line("total = newest")

        // 6. Back goes to the files, Done to the card with its pick and its words.
        back()
        requireVisible(FILES, "the files, after Back")
        closeChange()
        waitForShownBodyRevealed()
        eventually("Reading the change lost the words typed on the card") { nodes().firstOrNull { isField(it) && WORDS in it.label } }
        picked("Reading the change lost the card's pick")

        // 7. A choice waiting with Undo as a change opens is sent once.
        showCard(home("change-first").getString("title"))
        waitForShownBodyRevealed()
        // The choice's card leaves the row, and the unread card that comes up in its place is the one with a change.
        val away = home("change-away")
        requireVisible(By.res("card-new"), "the unread card", REACH_MS)
        tap(By.res("card-action-go").enabled(true))
        requireVisible(By.res("swipe-undo"), "Undo after the choice")
        openChange()
        eventually("The waiting choice was never sent", REACH_MS) { sent().takeIf { it > 0 } }
        CardNodes.staysTrue(4_500, "The waiting choice was sent again") { sent() == 1 }
        closeChange()

        // 8. A change no folder on the computer holds names the computer that has it.
        showCard(away.getString("title"))
        waitForShownBodyRevealed()
        openChange()
        val standing = requireVisible(By.res("change-standing"), "why the change cannot be read", REACH_MS).text
        assertTrue("It names the computer that has the change: $standing", away.getString("computer") in standing)
        requireVisible(By.res("change-try-again"), "Try again")
        picture("change-away")
        closeChange()
    }

    private fun nodes(): List<CardNode> = CardNodes.read(instrumentation)
    private fun isCount(node: CardNode) = node.className == BUTTON && COUNT.containsMatchIn(node.label)
    private fun isPick(node: CardNode) = node.className == "CheckBox"
    private fun isField(node: CardNode) = node.className == "EditText" && node.id.isEmpty()
    private fun pick(): CardNode = eventually("Never read: the card's pick") { nodes().firstOrNull(::isPick) }
    /** Chromium gives a page's checked state to a running screen reader alone, so the card's own count says both questions are answered. */
    private fun picked(why: String) { eventually(why) { nodes().firstOrNull { it.label.startsWith("2 of 2 picked") } } }
    private fun field(): CardNode = eventually("Never read: the card's field") { nodes().firstOrNull(::isField) }
    private fun count(): CardNode = eventually("The card's line count never became a control", REACH_MS) { nodes().firstOrNull { isCount(it) && it.visible } }
    private fun sent(): Int = home("change-sent", method = "GET").getInt("times")
    private fun file(files: JSONObject, name: String): BySelector = By.res("change-file-${files.getInt(name)}")
    private fun dp(value: Int): Int = (value * instrumentation.targetContext.resources.displayMetrics.density).toInt()

    private fun reveal(what: String, test: (CardNode) -> Boolean) {
        eventually("Never read: $what") { nodes().firstOrNull(test) }
        CardNodes.reveal(device) { nodes().firstOrNull(test)?.bounds }
    }

    private fun openChange() {
        reveal("the card's line count", ::isCount)
        count().bounds.let { device.tapWhenStill(it.centerX(), it.centerY()) }
        requireVisible(By.res("close-change"), "the change's reader")
    }

    private fun closeChange() {
        tap(By.res("close-change"))
        assertTrue("The reader never closed\n${dump()}", waitForGone(By.res("close-change")))
    }

    private fun backToFiles() {
        tap(By.res("change-back"))
        requireVisible(FILES, "the change's files")
    }

    /** What the lines' page publishes to TalkBack. */
    private fun lines(): List<CardNode> = nodes()

    private fun line(words: String): CardNode = eventually("The lines never said \"$words\"", REACH_MS) { lines().firstOrNull { words in it.label } }

    /** Brings a part of the lines' page onto the screen as TalkBack does, thousands of lines further down. */
    private fun showOnScreen(label: String) {
        fun find(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (node == null || node.text?.toString() == label || node.contentDescription?.toString() == label) return node
            return (0 until node.childCount).firstNotNullOfOrNull { find(node.getChild(it)) }
        }
        val windows = instrumentation.getUiAutomation(Configurator.getInstance().uiAutomationFlags).windows
        val part = windows.firstNotNullOfOrNull { find(it.root) } ?: return fail("The page never held \"$label\"")
        part.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SHOW_ON_SCREEN.id)
        eventually("\"$label\" never came onto the screen") { lines().firstOrNull { it.label == label && it.visible } }
    }

    /** The same view light and dark; the change of appearance makes the window again, where the reader opens as it was. */
    private fun pictures(name: String, shown: () -> Unit) {
        picture(name)
        try {
            night(true)
            shown()
            picture("$name-dark")
        } finally {
            night(false)
        }
        shown()
    }

    private companion object {
        const val WORDS = "Afterlunch"
        const val BUTTON = "Button"
        val COUNT = Regex("\\d added")
        val FILES: BySelector = By.res("change-files")
        val NEWER: BySelector = By.res("change-read-newer")
    }
}
