package com.getinfinitary.kit

import kotlinx.serialization.json.JsonPrimitive

/**
 * Got it on every note (issue #3258), the Mac's `gotItAll.ts` and `notesToGotIt` and the iPhone's `PhoneGotItAll`: one
 * press for the notes that need nothing but a Got it.
 */
object PhoneGotItAll {
    /** The catalog's name for Got it, which the computer saves beside a note's button. */
    private const val GOT_IT = "cardGotIt"

    /**
     * Whether the press may take this card: a live note whose one button is Got it, its author owing no answer. The
     * button's saved words tell Got it from Done, since a saved answer another card keeps open also closes no task. A
     * button that carries no such words, from a computer older than them, is left alone.
     */
    fun takes(card: PhoneCard): Boolean {
        val done = card.value["noteDone"]
        return card.actions.isEmpty() && !card.isPast && card.value["ended"].isNull &&
            card.awaiting == null && card.sentBackAt == null &&
            done["closesTask"] == JsonPrimitive(false) && done["said"]["label"]["m"].text == GOT_IT
    }

    /**
     * The notes the press takes now: shown on Home or put aside, within the project focus, with nothing unsent on this
     * phone and no reply on its way.
     */
    fun notes(cards: List<PhoneCard>, focus: String?, board: PhoneBoard?, intents: List<PhoneIntent>, unsent: (String) -> Boolean): List<PhoneCard> {
        val replying = intents.mapNotNullTo(HashSet()) { (it.kind as? PhoneIntent.Kind.Reply)?.card }
        return PhoneConversation.waiting(cards, focus, board).filter { takes(it) && it.id !in replying && !unsent(it.id) }
    }
}
