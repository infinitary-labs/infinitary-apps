package com.getinfinitary.android.net

import android.net.Uri

/** Why joining or a change did not go through; `message` is a catalog word id the screen shows. */
class PhoneError(val words: Int, val detail: String? = null) : Exception(detail)

/** An `infinitary://join` link as the Mac's Devices → A phone writes it, read by the iPhone's rules (JoinLink.swift). */
data class JoinLink(val addresses: List<String>, val pin: String, val code: String, val kind: String, val first: String? = null) {
    val computer: String get() = (first ?: addresses.first()).substringBeforeLast(':').trim('[', ']')

    /** The routes in the order a join tries them: the typed address, then the link's own with Tailscale's first. */
    val routes: List<String>
        get() {
            val rest = PhoneAddresses.preferred(addresses)
            val typed = first ?: return rest
            return listOf(typed) + rest.filter { it != typed }
        }

    /** The address its person typed, tried before the link's own. */
    fun trying(first: String) = copy(first = first)

    /** The typed host at the port the link names, as a route (an IPv6 literal gets its brackets). */
    fun typedAddress(host: String, damaged: Int): String {
        val port = addresses.first().substringAfterLast(':')
        val address = "${if (host.contains(':')) "[$host]" else host}:$port"
        if (!validAddress(address)) throw PhoneError(damaged)
        return address
    }

    companion object {
        private val keyPattern = Regex("^[A-Za-z0-9_-]{43}$")
        private val addressPattern = Regex("^(?:\\[[0-9a-fA-F:.]+]|[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}):[0-9]{1,5}$")
        private val fields = setOf("as", "at", "key", "code", "also", "via")

        fun validAddress(address: String): Boolean =
            addressPattern.matches(address) && address.substringAfterLast(':').toInt() in 1..65535

        /** Null when the link is damaged; [unsupported] when it is a link this phone may not use. */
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
