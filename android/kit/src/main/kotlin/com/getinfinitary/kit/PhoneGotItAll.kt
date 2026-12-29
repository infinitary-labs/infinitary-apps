package com.getinfinitary.kit

import kotlinx.serialization.json.JsonPrimitive

/**
 * Got it on every merge note (issue #3258), the Mac's `gotItAll.ts` and `notesToGotIt` and the iPhone's `PhoneGotItAll`:
 * one press for the notes about merged work that need nothing but a Got it.
 */
object PhoneGotItAll {
    /**
     * Whether the press may take this card: a live note the computer marked as about merged work with nothing in its
     * thread (`NoteDone.together`, src/shared/cardLeave.ts). A computer older than the mark sends none, so its notes are
     * left alone.
     */
    fun takes(card: PhoneCard): Boolean =
        card.actions.isEmpty() && !card.isPast && card.value["ended"].isNull &&
            card.awaiting == null && card.sentBackAt == null &&
            card.value["noteDone"]["together"] == JsonPrimitive(true)

    /**
     * The notes the press takes now: shown on Home or put aside, within the project focus, with nothing unsent on this
     * phone and no reply on its way.
     */
    fun notes(cards: List<PhoneCard>, focus: String?, board: PhoneBoard?, intents: List<PhoneIntent>, unsent: (String) -> Boolean): List<PhoneCard> {
        val replying = intents.mapNotNullTo(HashSet()) { (it.kind as? PhoneIntent.Kind.Reply)?.card }
        return PhoneConversation.waiting(cards, focus, board).filter { takes(it) && it.id !in replying && !unsent(it.id) }
    }
}
