package com.getinfinitary.kit

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import java.util.Base64

/**
 * What the captain sent beside their words (docs/composer.md, "Pictures you sent" and "Files you sent";
 * `src/shared/attachments.ts`): each picture by the record that sent it and its number from 1, read whole with
 * `inf:pictures:sent`, and each text file by its name and size, never the preview the first mate read.
 */
data class PhoneSentPictures(
    /** The record to read from, as the computer named it (`SentPictureOwner`); handed back unread. */
    val owner: JsonElement,
    val pictures: List<Picture>,
) {
    data class Picture(val id: String, val name: String, val mimeType: String, val bytes: Int) {
        companion object {
            fun read(value: JsonElement): Picture {
                val fields = PhoneFields.of(value)
                return Picture(fields.string("id"), fields.string("name"), fields.string("mimeType"), fields.int("bytes"))
            }
        }
    }

    companion object {
        /** From a card line's or a past card's `sent`, kept as the computer sent it; null when it carries none. */
        fun of(json: JsonElement?): PhoneSentPictures? {
            if (json.isNull) return null
            return runCatching {
                val fields = PhoneFields.of(json!!)
                PhoneSentPictures(fields.raw("owner") ?: PhoneFields.refuse(), fields.list("pictures", Picture::read))
            }.getOrNull()?.takeIf { it.pictures.isNotEmpty() }
        }
    }
}

data class PhoneSentFile(
    val name: String,
    val bytes: Int,
    /** Pasted into the message box rather than a file of the captain's: its name is the app's, not theirs. */
    val pasted: Boolean = false,
    /** Null for a file that does not open, such as a paste or one from before its copy was recorded. */
    val open: Open? = null,
) {
    /** The record and number a tap reads the file by (`inf:files:sent`), as the computer named them. */
    data class Open(val owner: JsonElement, val number: Int)

    /** The row's name: the app's own words for a paste, else the file's. */
    val shownName: String get() = if (pasted) PhoneMessages.sentFilePasted() else name

    companion object {
        fun read(value: JsonElement): PhoneSentFile {
            val fields = PhoneFields.of(value)
            val open = fields.raw("open")?.let {
                val named = PhoneFields.of(it)
                Open(named.raw("owner") ?: PhoneFields.refuse(), named.int("number"))
            }
            return PhoneSentFile(fields.string("name"), fields.int("bytes"), fields.boolOr("pasted") ?: false, open)
        }

        /**
         * What the first piece of a sent file's read names, as the card file reference the fetch then holds every piece
         * to; throws the row's own words when the computer keeps no copy to read.
         */
        internal fun file(id: String, first: JsonElement?): PhoneCardFile = when (first["state"].text) {
            "gone", "changed" -> throw PhoneCardFileRefusal.Gone()
            "reference" -> throw PhoneCardFileRefusal.Stays()
            "ready" -> {
                val name = first["name"].text?.takeIf { it.isNotEmpty() }
                val size = first["bytes"].numeric
                val sha256 = first["sha256"].text?.takeIf { Regex("^[0-9a-f]{64}$").matches(it) }
                if (first["offset"].numeric != 0.0 || name == null || sha256 == null || size == null || size < 0 ||
                    size != Math.rint(size) || size > PhoneCardFileFetch.LARGEST
                ) throw PhoneCardFileRefusal.Mismatch()
                PhoneCardFile(id, name, size.toInt(), sha256)
            }
            else -> throw PhoneCardFileRefusal.Mismatch()
        }

        /** A card line's `files`; empty when it carries none, or one this phone cannot read. */
        fun list(json: JsonElement?): List<PhoneSentFile> {
            val files = json as? JsonArray ?: return emptyList()
            return runCatching { files.map(::read) }.getOrDefault(emptyList())
        }
    }
}

/** One picture's read: its bytes, or that its kept copy is gone or changed, which the row draws as gone. */
data class PhoneSentPictureRead(val state: String, val mimeType: String?, val data: String?) {
    /** The picture's bytes once it reads ready. */
    val image: ByteArray?
        get() = if (state == "ready") data?.let { runCatching { Base64.getDecoder().decode(it) }.getOrNull() } else null

    companion object {
        fun read(value: JsonElement): PhoneSentPictureRead {
            val fields = PhoneFields.of(value)
            return PhoneSentPictureRead(fields.string("state"), fields.stringOr("mimeType"), fields.stringOr("data"))
        }
    }
}

/**
 * A card line's words as the thread shows them: a captain's line that sent pictures or files shows their own words, its
 * pictures and files drawn apart, never the line naming them or a file's preview the first mate read.
 */
object PhoneSentLine {
    fun words(message: JsonElement?): String {
        val words = message["words"].text
        if (message["who"].text != "captain" || words == null) return message["text"].text ?: ""
        return words
    }

    /** The collapsed thread's cue: the shown words, or for a line that sent only pictures or files, what it sent. */
    fun cue(message: JsonElement?): String {
        val shown = words(message)
        if (shown.isNotBlank()) return shown
        if (PhoneSentPictures.of(message["sent"]) != null) return PhoneMessages.shellLastTurnPictureOnly()
        return PhoneSentFile.list(message["files"]).firstOrNull()?.shownName ?: shown
    }
}
