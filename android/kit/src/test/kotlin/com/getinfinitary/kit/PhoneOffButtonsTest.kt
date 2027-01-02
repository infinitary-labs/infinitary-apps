package com.getinfinitary.kit

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

/**
 * A plan card's four buttons and the ones the computer marks off (docs/ios.md, "A dimmed button"), on the saved card the
 * iPhone's `PhoneOffButtonsTests` reads too.
 */
class PhoneOffButtonsTest {
    @Before fun words() = EnglishWords.use()

    private fun saved(name: String): PhoneCard = PhoneCard.read(iosFixture("PhonePlanCards.json")[name]!!)

    @Test fun everyPlanCardDrawsTheFourButtonsInOrder() {
        for ((name, approval) in listOf("ready" to "Approve and build", "critiquing" to "Approve and build", "steps" to "Start the next step")) {
            val card = saved(name)
            assertEquals(name, listOf("Save and defer", "Abandon", "Critique", approval), PhoneSwipeDecision.footerOrder(card).map { card.label(it) })
        }
    }

    @Test fun aButtonSaysWhyItIsOffAndOneLeftOnSaysNothing() {
        fun words(name: String) = saved(name).actions.flatMap { listOf(PhoneOffButton.words(it), PhoneOffButton.menuWords(it)) }
        assertEquals(List(8) { null }, words("ready"))
        assertEquals(listOf(null, null, null, null, "A critique is running. This card comes back with what it finds.", null, null, null), words("critiquing"))
        assertEquals(List(7) { null } + "This starts no crewmate, so there is nothing to set.", words("steps"))
    }

    /**
     * The rule: a throw presses the approval or offers Save and defer and Abandon, whatever else is off, and never a button
     * that is off. Every mix of no reason, a known one and one a later computer may send, on each button and the arrow.
     */
    @Test fun noThrowReachesAButtonThatIsOff() {
        val card = saved("ready")
        val ids = listOf("save-and-defer", "abandon", "critique", "approve")
        val reasons = listOf(null, "critique-running", "a-later-reason")
        var cases = 0
        for (mix in 0 until 81) for (menuOff in listOf(null, "no-crewmate", "a-later-reason")) {
            val off = listOf(mix % 3, mix / 3 % 3, mix / 9 % 3, mix / 27).map { reasons[it] }
            val actions = card.actions.mapIndexed { at, action ->
                JsonObject(action.jsonObject + listOfNotNull(
                    off[at]?.let { "off" to JsonPrimitive(it) },
                    menuOff?.takeIf { ids[at] == "approve" }?.let { "menuOff" to JsonPrimitive(it) },
                ))
            }
            val mixed = PhoneCard.read(JsonObject(card.value.jsonObject + ("actions" to JsonArray(actions))))
            val on = ids.filterIndexed { at, _ -> off[at] != "critique-running" }
            val case = "off: $off, arrow: ${menuOff ?: "on"}"
            assertEquals(case, on.filter { it == "approve" }, reached(mixed, PhoneSwipeSide.TowardMain))
            assertEquals(case, on.filter { it == "save-and-defer" || it == "abandon" }, reached(mixed, PhoneSwipeSide.TowardOther))
            cases += 1
        }
        assertEquals(243, cases)
    }

    /** The buttons a throw presses or offers in its menu; none where the card only says it takes a tap. */
    private fun reached(card: PhoneCard, side: PhoneSwipeSide): List<String>? =
        when (val outcome = PhoneSwipeDecision.resolve(card, side, PhoneSwipeCardState())) {
            is PhoneSwipeOutcome.PressAction -> listOf(outcome.action["id"].text.orEmpty())
            is PhoneSwipeOutcome.OpenMenu -> outcome.rows.map { it.id }
            PhoneSwipeOutcome.Resist(PhoneSwipeBlockReason.TakesATap) -> emptyList()
            else -> null
        }
}
