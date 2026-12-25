package com.getinfinitary.app

import android.app.Application
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import com.getinfinitary.kit.PhoneContract
import com.getinfinitary.kit.PhoneRequest
import com.getinfinitary.kit.StandInComputer
import com.getinfinitary.kit.get
import com.getinfinitary.kit.list
import com.getinfinitary.kit.text
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * INF-16976's approved plan, part 2: "a Tasks and Your asks switch at the top of the Tasks tab", where search also
 * matches the message's words, a tap opens the "N done" line, and "a home without the read shows no switch". Drawn from
 * the Mac's recorded answer; which rows each reading holds is `PhoneAskListTest`'s.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w411dp-h891dp-xhdpi")
class YourAsksTest : PhoneScreenFixture() {
    private val fixture by lazy { StandInComputer.recorded("PhoneAskList.generated.json") }

    private fun computer() = StandInComputer(mapOf(PhoneRequest.`board`.raw to fixture["board"]!!, PhoneRequest.`asks`.raw to fixture["asks"]!!))

    private fun taskId(key: String) =
        (fixture["board"]["tasks"].list + fixture["asks"]["tasks"].list).first { it["key"].text == key }["id"].text!!

    private fun yourAsks(dark: Boolean = false) {
        val computer = computer()
        val session = inReach(computer, dark = dark, changes = listOf(PhoneContract.taskAsksRead))
        compose.onNodeWithTag("tab-tasks").performClick()
        compose.onNodeWithTag("tasks-show-asks").performClick()
        until { computer.answer(); session.asks.answer.value != null }
        compose.waitForIdle()
    }

    private fun newestIsFirst() {
        val (newest, next) = listOf("ask-ask-secrets", "ask-ask-rows").map { compose.onNodeWithTag(it).assertIsDisplayed().getUnclippedBoundsInRoot().top }
        assertTrue("The newest message is drawn first: $newest, then $next", newest < next)
    }

    @Test fun theSwitchShowsEachMessageOverItsWork() {
        yourAsks()
        newestIsFirst()
        compose.onNodeWithTag("ask-task-${taskId("INF-3001")}").assertIsDisplayed()
        picture("your-asks-light")
        compose.onNodeWithTag("tasks-show-tasks").performClick()
        compose.onNodeWithTag("tasks-list").assertIsDisplayed()
        compose.onNodeWithTag("asks-list").assertDoesNotExist()
    }

    @Test fun yourAsksInTheDark() {
        yourAsks(dark = true)
        newestIsFirst()
        picture("your-asks-dark")
    }

    @Test @Config(qualifiers = "+ar") fun yourAsksInArabic() {
        yourAsks()
        compose.onNodeWithTag("ask-ask-secrets").assertIsDisplayed()
        picture("your-asks-arabic")
        // docs/i18n.md: an arrow that means onward turns over in a right-to-left language.
        assertEquals(Pointing.Left, compose.onNodeWithTag("ask-fold-ask-secrets").endArrowPointing())
    }

    @Test fun aTapOpensAndClosesTheDoneLine() {
        yourAsks()
        val done = "ask-task-${taskId("INF-3108")}"
        compose.onNodeWithTag(done).assertDoesNotExist()
        compose.onNodeWithTag("ask-fold-ask-secrets").performClick()
        compose.onNodeWithTag("asks-list").performScrollToNode(hasTestTag("ask-ask-secrets"))
        compose.onNodeWithTag(done).assertExists()
        picture("your-asks-done-open")
        compose.onNodeWithTag("ask-fold-ask-secrets").performClick()
        compose.onNodeWithTag(done).assertDoesNotExist()
    }

    @Test fun theSearchMatchesTheMessagesOwnWords() {
        yourAsks()
        compose.onNodeWithTag("tasks-search-open").performClick()
        // The words of one message, in no task's title or key.
        compose.onNodeWithTag("tasks-search").performTextInput("panel's rows")
        compose.onNodeWithTag("ask-ask-rows").assertIsDisplayed()
        compose.onNodeWithTag("ask-ask-secrets").assertDoesNotExist()
        picture("your-asks-search")
    }

    @Test fun aComputerWithoutTheReadShowsNoSwitch() {
        inReach(computer())
        compose.onNodeWithTag("tab-tasks").performClick()
        compose.onNodeWithTag("tasks-list").assertIsDisplayed()
        compose.onNodeWithTag("tasks-show").assertDoesNotExist()
        picture("tasks-no-switch")
    }
}
