package com.getinfinitary.app

import android.app.Application
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.width
import com.getinfinitary.app.pictures.LAUNCH_CARD
import com.getinfinitary.kit.PhoneCard
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.StandInComputer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * #1244 and the standing direction "avoid layout shift where possible": as a reply turns a card's kind to Answering and
 * its answer turns it back, the task's key beside it stays where it was. In Spanish, whose word for Answering is longer
 * than the one for Decision, on a Pixel's 411 dp. A 320 dp phone with larger text has no room for the longer word
 * beside the key, and keeps the key whole.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(application = Application::class, sdk = [35], qualifiers = "w411dp-h891dp-xxhdpi")
class CardBarStaysPutTest : PhoneScreenFixture() {
    // Set as the test is made, before the Compose rule opens its window.
    init {
        RuntimeEnvironment.setQualifiers("+es")
    }

    private val replied = PhoneCard.read(JsonObject(LAUNCH_CARD.value + ("awaiting" to JsonPrimitive("answer"))))
    private var card by mutableStateOf(LAUNCH_CARD)
    private var width by mutableStateOf(411.dp)

    private fun draw() {
        val session = PhoneSession(mac, { StandInComputer() }, scope, "1.0.0")
        compose.setContent {
            PhoneLook(dark = false) {
                Box(Modifier.width(width)) {
                    CardBar(session, card, enabled = true, onPutAside = {}, minusLabel = PhoneMessages.`phoneRecordCardAside`(), links = null, counts = null)
                }
            }
        }
    }

    private fun keyWith(shown: PhoneCard, words: String) = run {
        card = shown
        compose.waitForIdle()
        compose.onNodeWithTag("card-kind").assertTextEquals(words)
        compose.onNodeWithTag("card-task-key").getUnclippedBoundsInRoot()
    }

    @Test fun aReplyAndItsAnswerLeaveTheKeyInPlace() {
        draw()
        val before = keyWith(LAUNCH_CARD, PhoneMessages.`uiCardKindDecision`())
        assertEquals("a reply moves the key", before, keyWith(replied, PhoneMessages.`uiCardKindAnswering`()))
        assertEquals("its answer moves the key", before, keyWith(LAUNCH_CARD, PhoneMessages.`uiCardKindDecision`()))
    }

    @Test @Config(fontScale = 1.5f) fun aNarrowBarKeepsTheKeyWholeFirst() {
        draw()
        val whole = keyWith(LAUNCH_CARD, PhoneMessages.`uiCardKindDecision`()).width
        width = 320.dp
        val narrow = keyWith(LAUNCH_CARD, PhoneMessages.`uiCardKindDecision`()).width
        assertEquals("the kept room cuts the key", whole.value, narrow.value, 0.5f)
    }
}
