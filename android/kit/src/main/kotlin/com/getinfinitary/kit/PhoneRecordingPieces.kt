package com.getinfinitary.kit

import java.text.BreakIterator
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Says when a piece of a recording ends and when the recording reaches its guard, the iPhone's `PhoneRecordingPieces`:
 * the computer's own rule (`RecordingPieces`, `src/renderer/src/voice/recordingPieces.ts`), with shorter pieces, since a
 * phone sends each one whole over its connection (docs/composer.md, "Words spoken on a phone"). From `pauseFrom` samples
 * into a piece it ends at the first pause; one with no pause ends at `longest`.
 */
class PhoneRecordingPieces internal constructor(private val pauseFrom: Int, private val longest: Int) {
    enum class Verdict { Listen, Piece, Limit }

    constructor() : this(20 * PhoneContract.callAudioInRate, 30 * PhoneContract.callAudioInRate)

    private var inPiece = 0
    private var inRecording = 0
    private var quietRun = 0

    /** Counts one stretch of the microphone, which is the last of the piece it ends. */
    fun hear(samples: FloatArray): Verdict {
        inPiece += samples.size
        inRecording += samples.size
        if (inRecording >= LIMIT) return Verdict.Limit
        quietRun = if (loudness(samples) < QUIET) quietRun + samples.size else 0
        val paused = inPiece >= pauseFrom && quietRun >= PAUSE
        if (!paused && inPiece < longest) return Verdict.Listen
        inPiece = 0; quietRun = 0
        return Verdict.Piece
    }

    private fun loudness(samples: FloatArray): Double =
        if (samples.isEmpty()) 0.0 else sqrt(samples.sumOf { it.toDouble() * it } / samples.size)

    companion object {
        /** A recording left on by mistake ends here. */
        const val LIMIT_MINUTES = 20
        private const val LIMIT = LIMIT_MINUTES * 60 * PhoneContract.callAudioInRate
        /** A pause: this long with every stretch quieter than `QUIET`. */
        private const val PAUSE = PhoneContract.callAudioInRate * 150 / 1000
        private const val QUIET = 0.01
    }
}

/** Where spoken words go in a field's text, in UTF-16 units as every computer counts them, the iPhone's `PhoneSpokenWords`. */
object PhoneSpokenWords {
    data class Put(val text: String, val caret: Int)

    /** The computer's spacing (`insertVoiceTranscript`, `src/renderer/src/voice/voiceInput.ts`), and the caret after the words. */
    fun put(spoken: String, text: String, caret: Int): Put {
        var at = caret.coerceIn(0, text.length)
        // A caret inside a character, as after another screen changed the words, goes before it.
        if (at < text.length) BreakIterator.getCharacterInstance().run { setText(text); if (!isBoundary(at)) at = preceding(at) }
        val words = spoken.trim()
        if (words.isEmpty()) return Put(text, at)
        val before = text.substring(0, at)
        val after = text.substring(at)
        val lead = if (before.isEmpty() || before.last().isWhitespace() || before.last() in "([{") "" else " "
        val trail = if (after.isNotEmpty() && (after.first().isWhitespace() || after.first() in ".,;:!?)]}")) "" else " "
        val put = lead + words + trail
        return Put(before + put + after, at + put.length)
    }

    /**
     * Where a caret stands once the words around it changed from `old` to `new`: text put in or taken out before it moves
     * it, and one inside what changed goes to the change's end.
     */
    fun moved(caret: Int, old: String, new: String): Int {
        if (old == new) return caret
        val least = min(old.length, new.length)
        var head = 0
        while (head < least && old[head] == new[head]) head += 1
        if (caret <= head) return caret
        var tail = 0
        while (tail < least - head && old[old.length - 1 - tail] == new[new.length - 1 - tail]) tail += 1
        return if (caret >= old.length - tail) caret + new.length - old.length else new.length - tail
    }
}
