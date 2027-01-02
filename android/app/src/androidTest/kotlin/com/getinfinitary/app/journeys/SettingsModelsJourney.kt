package com.getinfinitary.app.journeys

import android.graphics.Rect
import android.os.Build
import android.os.SystemClock
import android.view.KeyEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.UiObject2
import java.util.regex.Pattern
import org.json.JSONObject
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The `settings-models` part (scripts/android-test-plan.ts), what the iPhone's `testModelsFromThePhone` checks.
 * INF-24990's approved plan, "Models and routing": a person on a phone chooses the first mate's model, puts a model in a
 * level and sets its effort there, sets Crew actions and the cost limit, and resets the levels, with no window open. A
 * change the computer refuses says why under its row and leaves the row as it was; a question answered No sends nothing; a
 * change whose answer is lost is sent once and the page reads what the computer holds; an older computer is named as the
 * one to update; and a phone that may only read shows each value with nothing to press.
 *
 * Data: the `settings-pages` part's computer (`tests/helpers/phoneSettings.ts`), its accounts and every model invented or
 * from the app's own catalog, and the test home's own refusals, lost answer and restarts as another computer.
 * Completion: the computer holds exactly what the page shows, each change asked for as often as it was pressed.
 * Resources: this part's own emulator and test home; no account, sign-in, key or signing material.
 */
@RunWith(AndroidJUnit4::class)
class SettingsModelsJourney : SettingsJourney() {
    @Test fun choosesTheModelsFromThePhone() {
        launchFresh()
        join()
        tap(By.res("settings-button"))
        pressRow("intelligence")
        openModels()
        still("settings-models")

        press("row-firstmate")
        val model = pressFirst("row-firstmate-model=", "openai-codex/")
        keeps("models.firstmate", model)
        fact("The first mate's chosen model is marked") {
            requireSoon("$model is not the choice", 20_000) { reveal(By.res("row-firstmate-model=$model"), model).chosen }
        }
        still("settings-models-first-mate")
        // Escape from a keyboard goes back a page, as Back does, and leaves the sheet up.
        device.pressKeyCode(KeyEvent.KEYCODE_ESCAPE)
        titled("Models")

        val started = held("models", "levels", "low")
        press("row-level:low")
        titled("Simple")
        press("row-add:low")
        val added = pressFirst("row-take:", "openai-codex/")
        keeps("models.levels.low", (started.split(" ").filter(String::isNotEmpty) + added).sorted().joinToString(" "))
        titled("Simple")
        still("settings-models-level")
        press("row-model:$added")
        val holding = held("models", "levels", "low")
        val refusal = "The test home keeps this model here."
        fact("A refused change says why and leaves the row as it was") {
            home("refuse-next-change", body = """{"channel":"inf:models:slots:set","words":"$refusal"}""")
            press("row-use:low")
            says("row-page-problem", refusal)
            requireThat(reveal(By.res("row-use:low"), "the level's switch").isChecked, "The refused switch turned")
            keeps("models.levels.low", holding)
        }
        still("settings-models-refused")

        press("row-reasoning:low:$added")
        titled("Reasoning")
        val effort = pressFirst("row-pick=", "")
        keeps("models.efforts.low", "$added=$effort")
        still("settings-models-effort")
        press("row-page-back")
        press("row-speed=fast")
        keeps("models.fast", added)
        press("row-always")
        keeps("models.first", added)
        still("settings-models-speed")
        press("row-page-back")
        press("row-page-back")
        titled("Models")

        fact("Reset asks first, and only Yes sends it") {
            // From a keyboard: the question takes the button's place, so the keys go to its No, and back to the button after.
            keyTo(By.res("row-reset"), KeyEvent.KEYCODE_DPAD_DOWN)
            key(KeyEvent.KEYCODE_ENTER)
            requireSoon("The keyboard is not on No", 10_000) { focusedIn(By.res("row-question-no")) }
            says("row-question", "Model pins stay as they are.")
            still("settings-models-question")
            key(KeyEvent.KEYCODE_ENTER)
            requireThat(waitForGone(By.res("row-question"), 10_000), "The question stayed after No")
            requireSoon("The keyboard is not back on the button", 10_000) { focusedIn(By.res("row-reset")) }
            keeps("models.levels.low", holding)
            requireThat(held("asked", "inf:models:slots:reset").isEmpty(), "No sent the reset")
            press("row-reset")
            press("row-question-yes")
            keeps("models.levels.low", started)
            keeps("asked.inf:models:slots:reset", "1")
        }

        press("row-crew-actions=ask")
        keeps("models.crewActions", "ask")
        fact("A change whose answer is lost is sent once, and the page reads what the computer holds") {
            requireThat(reveal(By.res("row-cost-limit"), "the cost limit").isChecked, "A new computer stops and asks at its own limit")
            home("lose-reply", body = """{"channel":"inf:settings:cost-limit:set"}""")
            press("row-cost-limit")
            says("row-page-problem", "Could not confirm the change.")
            backInReach { home("online") }
            requireSoon("The page never read the limit the computer holds", 40_000) { !reveal(By.res("row-cost-limit"), "the cost limit").isChecked }
            keeps("asked.inf:settings:cost-limit:set", "1")
            keeps("models.costLimit", "none")
            press("row-cost-limit")
            keeps("models.costLimit", "50")
            reveal(By.res("row-cost-amount"), "the limit's amount")
        }
        still("settings-models-lost")
        closeModels()

        backInReach { home("models-older-home") }
        openModels()
        fact("An older computer is named as the one to update") {
            says("row-checks-older", "Update Infinitary on Test Mac mini before checking for new models here.")
            requireThat(!exists(By.res("row-checks")), "A computer that has no check for new models offers one")
            says("row-crew-older", "Update Infinitary on Test Mac mini to make changes.")
            requireThat(!exists(By.res("row-crew-actions=full")), "Crew actions can be chosen on a computer that has none")
        }
        still("settings-models-older")
        closeModels()

        backInReach { home("read-only") }
        openModels()
        fact("A phone that may only read shows each value with nothing to press") {
            reveal(By.res("row-crew-actions"), "what Crew actions is set to")
            requireThat(!exists(By.res("row-crew-actions=full")), "A reading phone can choose Crew actions")
            requireThat(!exists(By.res("row-reset")), "A reading phone can reset the levels")
            requireThat(!exists(By.res("row-checks")), "A reading phone can check for new models")
            requireThat(!reveal(By.res("row-cost-limit"), "the cost limit").isCheckable, "A reading phone can turn the cost limit")
        }
        still("settings-models-read-only")
        requireEveryFact()
    }

    // ---- Helpers

    private fun openModels() {
        settingsToTop()
        pressWhenOn(By.res("intelligence-models"))
        titled("Models")
        reveal(By.res("row-level:low"), "the levels")
    }

    /** The phone's own Back puts the page away from its first page, and Intelligence stays open under it. */
    private fun closeModels() {
        device.pressBack()
        requireThat(waitForGone(By.res("row-page-title"), 10_000), "The Models page stayed after Back")
    }

    private fun titled(words: String) = says("row-page-title", words)

    private fun says(tag: String, words: String) {
        requireSoon("$tag never said \"$words\"", 20_000) { words in wordsIn(reveal(By.res(tag), tag)) }
    }

    private fun press(tag: String) {
        requireSoon("$tag never took input", 20_000) { reveal(By.res(tag), tag).isEnabled }
        reveal(By.res(tag), tag).tapWhenStill()
    }

    /** Presses the first row tagged `lead`, then `start`, that is not the choice already, and gives its tag past `lead`. */
    private fun pressFirst(lead: String, start: String): String {
        var tag = ""
        requireSoon("No row starts with $lead$start", 20_000) {
            tag = device.findObjects(By.res(Pattern.compile(Pattern.quote(lead + start) + ".+")))
                .firstOrNull { it.isEnabled && !it.chosen }?.resourceName.orEmpty()
            tag.isNotEmpty()
        }
        press(tag)
        return tag.removePrefix(lead)
    }

    private fun held(vararg path: String): String {
        var value: Any? = home("settings-state", method = "GET")
        for (part in path) value = (value as? JSONObject)?.opt(part)
        return value?.toString().orEmpty()
    }

    /** A part of the page, scrolled to through the page's own scroll action, so no swipe drags the sheet closed. */
    private fun reveal(selector: BySelector, why: String): UiObject2 {
        val deadline = SystemClock.uptimeMillis() + 20_000
        var forward = true
        do {
            // A page that took another's place can be missing from the cached nodes, so each look reads them again.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) instrumentation.uiAutomation.clearCache()
            val page = instrumentation.uiAutomation.windows.firstNotNullOfOrNull { pageIn(it.root) }
            val frame = page?.let { node -> Rect().also(node::getBoundsInScreen) }
            val found = waitFor(selector, 500)
            val place = runCatching { found?.visibleBounds }.getOrNull()
            if (found != null && place != null && (frame == null || frame.contains(place.centerX(), place.centerY()))) return found
            if (page != null && !CardNodes.scroll(page, forward)) forward = !forward
        } while (SystemClock.uptimeMillis() < deadline)
        throw AssertionError("Never showed: $why\n${dump()}")
    }

    private fun pageIn(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
        if (node == null || node.viewIdResourceName == "row-page") return node
        return (0 until node.childCount).firstNotNullOfOrNull { pageIn(node.getChild(it)) }
    }
}
