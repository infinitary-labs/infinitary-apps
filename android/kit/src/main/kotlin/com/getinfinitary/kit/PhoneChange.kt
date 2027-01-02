package com.getinfinitary.kit

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import java.text.NumberFormat

/** One file of a card's change, as the computer names it (`changedFileSchema`, src/shared/changeLines.ts). */
data class PhoneChangedFile(
    /** Its place in the change's list, which is how a read names it: no ask ever carries a path. */
    val id: Int,
    val path: String,
    val added: Int,
    val deleted: Int,
    val generated: Boolean,
    /** What the change did to the file besides its lines, each in a few words (`changeWords`, ChangeReader.tsx). */
    val words: List<String>,
) {
    val hasLines: Boolean get() = added > 0 || deleted > 0

    /** The path up to its name, which a view draws quiet so the name reads first. */
    val folder: String get() = path.substring(0, path.lastIndexOf('/') + 1)
    val name: String get() = path.substring(path.lastIndexOf('/') + 1)

    companion object {
        fun of(value: JsonElement, place: Int): PhoneChangedFile? {
            val path = value["path"].text ?: return null
            val change = value["change"].text ?: return null
            val kind = value["kind"].text ?: return null
            val added = value["added"].numeric?.toInt() ?: return null
            val deleted = value["deleted"].numeric?.toInt() ?: return null
            return PhoneChangedFile(place, path, added, deleted, value["generated"].flag, words(value, change, kind, added > 0 || deleted > 0))
        }

        private fun words(value: JsonElement, change: String, kind: String, hasLines: Boolean): List<String> = buildList {
            value["from"].text?.let { add(PhoneMessages.`uiChangeReaderRenamed`(path = it)) }
            val before = value["sizeBefore"].numeric?.toLong()
            val after = value["sizeAfter"].numeric?.toLong()
            // A file only renamed says its old name and no more.
            if (!(change == "renamed" && !hasLines && before == after)) did(change, kind)?.let(::add)
            value["runs"].bool?.let { add(if (it) PhoneMessages.`uiChangeReaderRuns`() else PhoneMessages.`uiChangeReaderRunsNoMore`()) }
            if (kind != "text") {
                if (before != null && after != null && before != after) {
                    add(PhoneMessages.`uiChangeReaderSizes`(after = PhoneFileSize.words(after), before = PhoneFileSize.words(before)))
                } else (after ?: before)?.let { add(PhoneFileSize.words(it)) }
            }
        }

        private fun did(change: String, kind: String): String? = when (kind) {
            "picture" -> when (change) {
                "added" -> PhoneMessages.`uiChangeReaderKindPicture`()
                "deleted" -> PhoneMessages.`uiChangeReaderKindPictureDeleted`()
                else -> PhoneMessages.`uiChangeReaderKindPictureChanged`()
            }
            "binary" -> when (change) {
                "added" -> PhoneMessages.`uiChangeReaderKindBinary`()
                "deleted" -> PhoneMessages.`uiChangeReaderKindBinaryDeleted`()
                else -> PhoneMessages.`uiChangeReaderKindBinaryChanged`()
            }
            "link" -> when (change) {
                "added" -> PhoneMessages.`uiChangeReaderKindLink`()
                "deleted" -> PhoneMessages.`uiChangeReaderKindLinkDeleted`()
                else -> PhoneMessages.`uiChangeReaderKindLinkChanged`()
            }
            "submodule" -> when (change) {
                "added" -> PhoneMessages.`uiChangeReaderKindSubmodule`()
                "deleted" -> PhoneMessages.`uiChangeReaderKindSubmoduleDeleted`()
                else -> PhoneMessages.`uiChangeReaderKindSubmoduleChanged`()
            }
            else -> when (change) {
                "added" -> PhoneMessages.`uiChangeReaderKindText`()
                "deleted" -> PhoneMessages.`uiChangeReaderKindTextDeleted`()
                else -> null
            }
        }
    }
}

/** Lines added and deleted, as a row draws them and as TalkBack says them (`Counts`, ChangeReader.tsx). */
data class PhoneLineCounts(val added: Int, val deleted: Int) {
    constructor(files: List<PhoneChangedFile>) : this(files.sumOf { it.added }, files.sumOf { it.deleted })

    private fun number(count: Int): String = NumberFormat.getIntegerInstance(PhoneFormats.locale).format(count)
    val addedShown: String get() = "+${number(added)}"
    val deletedShown: String get() = "\u2212${number(deleted)}"
    val spoken: String get() = PhoneMessages.`settleLinesRest`(added = number(added), deleted = number(deleted))
}

/** What the computer answers for a card's change (docs/android/changes-lines.md). */
sealed interface PhoneChangeAnswer {
    /** The files of `version`, and the card's `newer` one once it has moved on. The written files come before the generated. */
    data class Ready(val version: String, val newer: String?, val written: List<PhoneChangedFile>, val generated: List<PhoneChangedFile>) : PhoneChangeAnswer {
        val all: List<PhoneChangedFile> = written + generated
    }

    /** This version cannot be read now; the computer that alone holds it, when that is why. */
    data class Unavailable(val computer: String?) : PhoneChangeAnswer

    companion object {
        fun of(value: JsonElement): PhoneChangeAnswer = when (value["state"].text) {
            "unavailable" -> Unavailable(value["computer"].text)
            "ready" -> {
                val version = value["version"].text ?: throw PhoneError.InvalidReply
                val listed = value["files"] as? JsonArray ?: throw PhoneError.InvalidReply
                val files = listed.mapIndexed { place, file -> PhoneChangedFile.of(file, place) ?: throw PhoneError.InvalidReply }
                Ready(version, value["newer"].text, files.filter { !it.generated }, files.filter { it.generated })
            }
            else -> throw PhoneError.InvalidReply
        }
    }
}
