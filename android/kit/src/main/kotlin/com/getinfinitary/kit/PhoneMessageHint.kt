package com.getinfinitary.kit

/**
 * What a message from Home points the first mate at, as the iPhone's `PhoneMessageContext.fields` points it
 * (docs/ios.md, "Talk and tasks"): the task whose record shows beside Home goes
 * as `taskId`, what the message is about, and no card goes with it; with no record shown, the computer's card shown on
 * Home goes as `visibleCardId`, a hint and never the message's topic. A panel's own card is held on this phone alone, so the computer would hear of a card it never had.
 * A past card goes as `pastCardId` on the iPhone, never as the card in view.
 */
object PhoneMessageHint {
    fun fields(shown: PhoneCard?, record: String?): Map<String, String> = when {
        record != null -> mapOf("taskId" to record)
        else -> shown?.takeIf { it.panelEntryId == null && !it.isPast }?.let { mapOf("visibleCardId" to it.id) }.orEmpty()
    }
}
