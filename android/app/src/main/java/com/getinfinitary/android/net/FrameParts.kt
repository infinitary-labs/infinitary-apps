package com.getinfinitary.android.net

import org.json.JSONObject

/** Joins a frame the computer sent in parts, as the iPhone's PhoneParts does; one reader per connection. */
class FrameParts {
    private var owed = 0
    private var have = 0
    private val gathered = StringBuilder()

    /** The frame [text] is or completes, or null while a frame's parts are still arriving. */
    fun read(text: String): String? {
        if (owed == 0) {
            owed = header(text) ?: return text
            return null
        }
        gathered.append(text)
        have += text.toByteArray(Charsets.UTF_8).size
        if (have < owed) return null
        val exact = have == owed
        val whole = gathered.toString()
        owed = 0; have = 0; gathered.setLength(0)
        if (!exact) throw IllegalStateException("A frame's parts ran past the length their header named.")
        return whole
    }

    private fun header(text: String): Int? {
        if (text.toByteArray(Charsets.UTF_8).size > 64) return null
        val said = runCatching { JSONObject(text) }.getOrNull() ?: return null
        if (said.optString("t") != "parts") return null
        val bytes = said.optInt("bytes", 0)
        if (bytes < 1 || bytes > MAX_FRAME_BYTES) throw IllegalStateException("A frame's parts named no usable length.")
        return bytes
    }

    companion object {
        /** CONNECTION_MAX_FRAME_BYTES in src/shared/connection.ts. */
        const val MAX_FRAME_BYTES = 64 * 1024 * 1024
    }
}
