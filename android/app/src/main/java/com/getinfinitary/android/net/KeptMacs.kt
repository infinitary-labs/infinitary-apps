package com.getinfinitary.android.net

import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlin.coroutines.coroutineContext

/**
 * The computers the phone keeps and the one it shows (docs/ios.md, "Several computers"; `PhoneKeptMacs.swift`). A
 * computer is named by its pin, which a home keeps through a move, so joining one again replaces its record rather
 * than adding a second. The phone shows one at a time and never switches by itself.
 */
data class KeptMacs(val shown: JoinedMac? = null, val others: List<JoinedMac> = emptyList()) {
    val all: List<JoinedMac> get() = listOfNotNull(shown) + others

    /** A computer the phone joined: it shows, the one shown before stays among the others, a rejoined one takes its old place. */
    fun joined(mac: JoinedMac): KeptMacs {
        val kept = others.filter { it.pin != mac.pin }
        return KeptMacs(mac, if (shown != null && shown.pin != mac.pin) listOf(shown) + kept else kept)
    }

    /** Shows the kept computer with this pin, the one shown before going first among the others; unchanged for an unknown pin. */
    fun show(pin: String): KeptMacs {
        if (shown?.pin == pin) return this
        val next = others.firstOrNull { it.pin == pin } ?: return this
        return KeptMacs(next, listOfNotNull(shown) + others.filter { it.pin != pin })
    }

    /** The computer shown, as it now is (its name, once it has told it); another computer's record is never changed by this. */
    fun updated(mac: JoinedMac): KeptMacs = if (shown?.pin == mac.pin) copy(shown = mac) else this

    /** Forgets the computer shown: the one shown most recently among the others shows next, or none is left. */
    fun forgetShown(): KeptMacs = KeptMacs(others.firstOrNull(), others.drop(1))

    /** Forgets the computer with this pin, shown or not. */
    fun forget(pin: String): KeptMacs = if (shown?.pin == pin) forgetShown() else KeptMacs(shown, others.filter { it.pin != pin })

    companion object {
        /** A saved list read back: a computer listed twice keeps its first place, and the shown one wins over its copy among the others. */
        fun of(shown: JoinedMac?, others: List<JoinedMac>): KeptMacs {
            val seen = mutableSetOf<String>().also { set -> shown?.let { set += it.pin } }
            return KeptMacs(shown, others.filter { seen.add(it.pin) })
        }
    }
}

/**
 * Looks at each computer at once, and at each of its saved addresses at once, so an address that times out does not hide
 * one that answers; a computer answers as soon as one address does (the iPhone's look in "Several computers"). Each
 * computer's answer is reported when it is known, keyed by its pin; the phone never switches because of it.
 */
suspend fun look(macs: List<JoinedMac>, answers: suspend (JoinedMac, String) -> Boolean, report: (pin: String, answers: Boolean) -> Unit) = coroutineScope {
    macs.forEach { mac -> launch { report(mac.pin, anyAnswers(mac, answers)) } }
}

private suspend fun anyAnswers(mac: JoinedMac, answers: suspend (JoinedMac, String) -> Boolean): Boolean = coroutineScope {
    val results = Channel<Boolean>(mac.addresses.size)
    mac.addresses.forEach { address -> launch { results.send(answers(mac, address)) } }
    for (ignored in mac.addresses) {
        if (results.receive()) {
            coroutineContext[Job]!!.cancelChildren()
            return@coroutineScope true
        }
    }
    false
}
