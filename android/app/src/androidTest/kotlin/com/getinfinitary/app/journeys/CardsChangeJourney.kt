package com.getinfinitary.app.journeys

import androidx.test.ext.junit.runners.AndroidJUnit4
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.uiautomator.Configurator
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import org.json.JSONObject
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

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
        val log = StringBuilder("LAB DONE\n")
        val fixture = home("change-card")
        val title = fixture.getString("title")
        val files = fixture.getJSONObject("files")
        showCard(title)
        waitForShownBodyRevealed()
        val app = instrumentation.targetContext.applicationContext as com.getinfinitary.app.PhoneApp
        fun wear(look: com.getinfinitary.kit.PhoneLook) { instrumentation.runOnMainSync { app.appearance.choose(look) }; CardNodes.awaitSettled(); android.os.SystemClock.sleep(700) }

        // The tree TalkBack reads: every node with words, in order, over the files and over the lines.
        openChange()
        requireVisible(file(files, "code"), "the code file", REACH_MS)
        nodes().filter { it.label.isNotEmpty() }.take(30).forEach { log.appendLine("LAB TREE FILES: ${it.className} | ${it.label}") }
        for (look in com.getinfinitary.kit.PhoneLook.all) { wear(look); picture("lab-${look.raw}-files") }
        tap(file(files, "code"))
        line(fixture.getString("marked"))
        nodes().filter { it.label.isNotEmpty() }.take(40).forEach { log.appendLine("LAB TREE LINES: ${it.className} | ${it.label}") }
        assertTrue("A deleted line is one stop\n${dump()}", nodes().any { "Deleted" in it.label && "return 1" in it.label })
        assertTrue("An added line is one stop\n${dump()}", nodes().any { "Added" in it.label && "const sum = items" in it.label })
        for (look in com.getinfinitary.kit.PhoneLook.all) { wear(look); line(fixture.getString("marked")); android.os.SystemClock.sleep(500); picture("lab-${look.raw}-lines") }
        wear(com.getinfinitary.kit.PhoneLook.Device)
        for (size in listOf("1.5", "2.0")) {
            val before = resumedActivityNow()
            device.executeShellCommand("settings put system font_scale $size")
            CardNodes.waitUntil(8_000) { resumedActivityNow() !== before }
            CardNodes.awaitSettled()
            line(fixture.getString("marked")); picture("lab-text-$size-lines")
            backToFiles(); picture("lab-text-$size-files")
            CardNodes.waitUntil(20_000) { device.hasObject(file(files, "code")) || run { device.findObject(FILES)?.scroll(androidx.test.uiautomator.Direction.DOWN, 0.5f); false } }
            tap(file(files, "code"))
        }
        device.executeShellCommand("settings put system font_scale 1.0")
        android.os.SystemClock.sleep(3_000)
        CardNodes.awaitSettled()
        closeChange()

        // A change another computer holds opens on Try again once it can be read.
        val away = home("change-away")
        showCard(away.getString("title"))
        waitForShownBodyRevealed()
        openChange()
        requireVisible(By.res("change-try-again"), "Try again", REACH_MS)
        home("change-arrives")
        tap(By.res("change-try-again"))
        requireVisible(By.res("change-file-0"), "the files once they arrived", REACH_MS)
        picture("lab-arrived")
        closeChange()

        // The connection drops between two pages of one file.
        try {
        showCard(title)
        waitForShownBodyRevealed()
        openChange()
        tap(file(files, "long"))
        line("Show more")
        showOnScreen("Show more")
        home("offline")
        lines().first { it.label == "Show more" }.bounds.let { device.tapWhenStill(it.centerX(), it.centerY()) }
        line("Try again")
        line("const line2000 = ")
        assertTrue("The next page came with no connection", lines().none { fixture.getString("nextPage") in it.label })
        picture("lab-drop-between")
        home("online")
        eventually("Try again never went on", REACH_MS) {
            if (lines().any { fixture.getString("nextPage") in it.label }) return@eventually true
            if (lines().any { it.label == "Try again" }) showOnScreen("Try again")
            lines().firstOrNull { it.label == "Try again" && it.visible }?.bounds?.let { device.tapWhenStill(it.centerX(), it.centerY()) }
            CardNodes.waitUntil(2_000) { lines().any { fixture.getString("nextPage") in it.label } }.takeIf { it }
        }
        for (words in listOf("const line1 = 1;", "const line2000 = 2000;", "const line2001 = 2001;")) log.appendLine("LAB DROP: $words ${lines().filter { words in it.label }.map { it.className + " " + it.label }}")
        picture("lab-drop-after")
        closeChange()

        } catch (failed: Throwable) { log.appendLine("LAB FAILED drop: ${failed.message?.take(300)}"); picture("lab-failed-drop"); if (device.hasObject(By.res("close-change"))) closeChange() }

        try {
        // Presses as a screen reader makes them, and where its focus stands after Done.
        reveal("the card's line count", ::isCount)
        val reader = instrumentation.getUiAutomation(Configurator.getInstance().uiAutomationFlags)
        fun find(node: AccessibilityNodeInfo?, test: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? =
            if (node == null || test(node)) node else (0 until node.childCount).firstNotNullOfOrNull { find(node.getChild(it), test) }
        fun anywhere(test: (AccessibilityNodeInfo) -> Boolean) = reader.windows.firstNotNullOfOrNull { find(it.root, test) }
        fun focused() = reader.findFocus(AccessibilityNodeInfo.FOCUS_ACCESSIBILITY)?.let { "${it.className} | ${it.text ?: it.contentDescription}" }
        val spokenCount = count().label
        val counted = anywhere { it.className?.endsWith("Button") == true && spokenCount in listOf(it.text?.toString(), it.contentDescription?.toString()) }
        log.appendLine("LAB FOCUS: count found ${counted != null}, focus ${counted?.performAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS)}, now ${focused()}")
        log.appendLine("LAB FOCUS: press ${counted?.performAction(AccessibilityNodeInfo.ACTION_CLICK)}")
        val readerOpened = CardNodes.waitUntil(10_000) { device.hasObject(By.res("close-change")) }
        log.appendLine("LAB FOCUS: the count's press opened the reader: $readerOpened")
        if (readerOpened) {
            android.os.SystemClock.sleep(1_500)
            val done = anywhere { it.viewIdResourceName?.endsWith("close-change") == true }
            log.appendLine("LAB FOCUS: Done focus ${done?.performAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS)}, now ${focused()}, press ${done?.performAction(AccessibilityNodeInfo.ACTION_CLICK)}")
            CardNodes.waitUntil(10_000) { !device.hasObject(By.res("close-change")) }
            android.os.SystemClock.sleep(2_000)
            log.appendLine("LAB FOCUS: after Done ${focused()}")
        }

        } catch (failed: Throwable) { log.appendLine("LAB FAILED focus: ${failed.message?.take(300)}"); picture("lab-failed-focus"); if (device.hasObject(By.res("close-change"))) closeChange() }

        // A choice waiting with Undo is taken back after Done. Taps go to places measured before, since a search of the
        // screen takes longer than the wait.
        showCard("Your phone is reading your Mac")
        tap(By.res("note-done"))
        android.os.SystemClock.sleep(6_000)
        val first = home("change-first").getString("title")
        showCard(away.getString("title"))
        waitForShownBodyRevealed()
        reveal("the other card's line count", ::isCount)
        CardNodes.awaitSettled()
        val countAt = count().bounds
        openChange()
        android.os.SystemClock.sleep(1_000)
        val doneAt = requireVisible(By.res("close-change"), "Done").visibleBounds
        closeChange()
        showCard(first)
        waitForShownBodyRevealed()
        picture("lab-undo-before")
        val choiceAt = requireVisible(By.res("card-action-go").enabled(true), "the choice").visibleBounds
        val asked = android.os.SystemClock.uptimeMillis()
        fun since() = android.os.SystemClock.uptimeMillis() - asked
        device.click(choiceAt.centerX(), choiceAt.centerY())
        android.os.SystemClock.sleep(700)
        device.click(countAt.centerX(), countAt.centerY())
        val opened = since()
        android.os.SystemClock.sleep(900)
        val shown = instrumentation.uiAutomation.takeScreenshot()
        device.click(doneAt.centerX(), doneAt.centerY())
        val closed = since()
        android.os.SystemClock.sleep(500)
        val undo = device.findObject(By.res("swipe-undo"))
        undo?.click()
        log.appendLine("LAB UNDO: reader pressed ${opened} ms, Done pressed $closed ms, Undo there: ${undo != null}, pressed by ${since()} ms, sent: ${sent()}")
        java.io.File(instrumentation.targetContext.getExternalFilesDir(null), "journey-pictures/lab-undo-open.png").outputStream().use { shown.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        if (undo != null) {
            cardTitle(first)
            CardNodes.staysTrue(8_000, "A choice taken back was sent") { sent() == 0 }
            picture("lab-undone")
        }
        org.junit.Assert.fail(log.toString())
    }

    private fun resumedActivityNow(): android.app.Activity? {
        var found: android.app.Activity? = null
        instrumentation.runOnMainSync { found = androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(androidx.test.runner.lifecycle.Stage.RESUMED).firstOrNull() }
        return found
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
