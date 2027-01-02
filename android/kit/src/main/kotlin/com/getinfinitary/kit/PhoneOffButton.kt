package com.getinfinitary.kit

import kotlinx.serialization.json.JsonElement

/**
 * Why a plan card's button, or the arrow beside it, does nothing now, as the computer marked it (`cardActionSchema`,
 * src/shared/cards.ts). A reason this phone does not know reads as none, so the button draws as usual.
 */
object PhoneOffButton {
    /** Why the whole button is off. */
    fun words(action: JsonElement): String? =
        if (action["off"].text == "critique-running") PhoneMessages.`cardCritiqueOffRunning`() else null

    /** Why only its arrow is off, while the button itself still presses. */
    fun menuWords(action: JsonElement): String? =
        if (action["menuOff"].text == "no-crewmate") PhoneMessages.`buildMenuOffNoCrewmate`() else null
}
