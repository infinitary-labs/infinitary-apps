package com.getinfinitary.android.net

import android.net.Uri

/** Why joining or a change did not go through; `message` is a catalog word id the screen shows. */
class PhoneError(val words: Int, val detail: String? = null) : Exception(detail)

/** An `infinitary://join` link as the Mac's Devices → A phone writes it, read by the iPhone's rules (JoinLink.swift). */
data class JoinLink(val addresses: List<String>, val pin: String, val code: String, val kind: String) {
    val computer: String get() = addresses.first().substringBeforeLast(':').trim('[', ']')

    /** The routes in the order a join tries them: the link's own, with Tailscale's first. */
    val routes: List<String> get() = PhoneAddresses.preferred(addresses)

    companion object {
        private val keyPattern = Regex("^[A-Za-z0-9_-]{43}$")
        private val addressPattern = Regex("^(?:\\[[0-9a-fA-F:.]+]|[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}):[0-9]{1,5}$")
        private val fields = setOf("as", "at", "key", "code", "also", "via")

        fun validAddress(address: String): Boolean =
            addressPattern.matches(address) && address.substringAfterLast(':').toInt() in 1..65535

        /** Throws [damaged] for a link that is not a join link, [unsupported] for one this phone may not use. */
        fun parse(text: String, damaged: Int, unsupported: Int): JoinLink {
            val trimmed = text.trim()
            val uri = runCatching { Uri.parse(trimmed) }.getOrNull()
            if (trimmed.length > 4096 || uri == null || uri.scheme != "infinitary" || uri.host != "join" ||
                !uri.path.isNullOrEmpty() || uri.fragment != null || uri.userInfo != null || uri.port != -1
            ) throw PhoneError(damaged)
            val values = mutableMapOf<String, String>()
            for (name in uri.queryParameterNames) {
                val all = uri.getQueryParameters(name)
                if (name !in fields || all.size != 1) throw PhoneError(damaged)
                values[name] = all[0]
            }
            val kind = values["as"]
            val at = values["at"]
            val pin = values["key"]
            val code = values["code"]
            if (kind !in setOf("mac", "view", "work") || at == null || pin == null || code == null ||
                !keyPattern.matches(pin) || !keyPattern.matches(code)
            ) throw PhoneError(damaged)
            if (kind == "work" || values["via"] != null) throw PhoneError(unsupported)
            val also = values["also"]?.split(',') ?: emptyList()
            if (also.size > 8) throw PhoneError(damaged)
            val addresses = (listOf(at) + also).distinct()
            if (!addresses.all(::validAddress)) throw PhoneError(damaged)
            return JoinLink(addresses, pin, code, kind!!)
        }
    }
}

/**
 * Which of a computer's addresses are on Tailscale's shared range, 100.64.0.0/10 (the iPhone's `PhoneAddresses`): such an
 * address is tried first, so a phone and a computer on the same Tailscale network meet there before any other route.
 * Names are never resolved or guessed.
 */
object PhoneAddresses {
    fun isTailscale(address: String): Boolean {
        if (!JoinLink.validAddress(address)) return false
        val parts = address.substringBeforeLast(':').split('.')
        if (parts.size != 4 || parts.any { part -> part.toIntOrNull()?.let { it in 0..255 && it.toString() == part } != true }) return false
        return parts[0] == "100" && parts[1].toInt() in 64..127
    }

    fun preferred(addresses: List<String>): List<String> {
        val unique = addresses.distinct().filter(JoinLink::validAddress)
        return unique.filter(::isTailscale) + unique.filterNot(::isTailscale)
    }
}

/** What this phone keeps about the computer it joined: no invitation code, key or card content. */
data class JoinedMac(val addresses: List<String>, val pin: String, val deviceId: String, val name: String)
