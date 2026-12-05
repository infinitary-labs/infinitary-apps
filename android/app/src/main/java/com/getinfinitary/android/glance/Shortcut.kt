package com.getinfinitary.android.glance

import android.content.Context
import android.icu.text.ListFormatter
import com.getinfinitary.android.R
import com.getinfinitary.android.net.PhoneError
import com.getinfinitary.android.ui.fill
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone

/**
 * What the three shortcuts send and say, apart from the screen that shows them so tests reach it (`PhoneShortcut` on the
 * iPhone; docs/android.md, "The widget and the shortcuts"). Message your first mate uses the phone's own pinned
 * connection; Check what's waiting and Open a waiting card read the widget's record ([Glance]).
 */
object Shortcut {
    /** How long Message your first mate tries before it says nothing was sent. */
    const val SEND_LIMIT_MS = 15_000L
    /** How long Check what's waiting tries the computer before it answers from the record. */
    const val CHECK_LIMIT_MS = 8_000L
    private const val LOOK_MS = 100L
    /** The most a message holds, as the message box's own limit (`PhoneLimits.text`). */
    const val TEXT_MAX_CHARS = 20_000

    sealed interface Sent {
        /** The computer accepted the message. */
        data object Accepted : Sent
        /** The computer was not reached within the limit; nothing left the phone. */
        data object OutOfReach : Sent
        /** The message left the phone and no answer came back within the limit: it may or may not have arrived. */
        data object Unconfirmed : Sent
        /** The computer, or the phone's own rule, refused it, with the words saying why. */
        data class Refused(val reason: String) : Sent
        data object NoWords : Sent
        data object TooLong : Sent
    }

    /**
     * Sends [words] to the first mate once, as the message box sends words alone, and answers only once the computer
     * accepted, refused, or [limit] passed. It never queues, keeps or sends the words again. A phone that may only read
     * sends them as one plain string, the shape the computer lets through (`messages-while-reading`).
     */
    suspend fun send(
        words: String, context: Context, inReach: () -> Boolean, canChange: Boolean,
        invoke: suspend (JSONArray) -> Any?, limit: Long = SEND_LIMIT_MS,
    ): Sent {
        if (words.isBlank()) return Sent.NoWords
        if (words.length > TEXT_MAX_CHARS) return Sent.TooLong
        val deadline = System.currentTimeMillis() + limit
        while (!inReach()) {
            if (System.currentTimeMillis() >= deadline) return Sent.OutOfReach
            delay(LOOK_MS)
        }
        val args = JSONArray().put(if (canChange) JSONObject().put("text", words).put("images", JSONArray()) else words)
        return try {
            // Past the limit the request is cut here, but it has left: the words may have arrived.
            val answered = withTimeoutOrNull((deadline - System.currentTimeMillis()).coerceAtLeast(1)) { invoke(args); true }
            if (answered == true) Sent.Accepted else Sent.Unconfirmed
        } catch (error: PhoneError) {
            when (error.words) {
                // The session refuses before sending when contact went between the wait and the send.
                R.string.phoneJoinUnavailable -> Sent.OutOfReach
                R.string.phoneJoinUnconfirmed -> Sent.Unconfirmed
                else -> Sent.Refused(error.detail ?: context.getString(error.words))
            }
        }
    }

    /** What a send says, naming the computer. */
    fun said(context: Context, sent: Sent, computer: String): String = when (sent) {
        Sent.Accepted -> context.getString(R.string.phoneShortcutSent).fill("computer" to computer)
        Sent.OutOfReach -> context.getString(R.string.phoneShortcutOutOfReach).fill("computer" to computer)
        Sent.Unconfirmed -> context.getString(R.string.phoneShortcutUnconfirmed).fill("computer" to computer)
        is Sent.Refused -> sent.reason
        Sent.NoWords -> context.getString(R.string.phoneShortcutNoWords)
        Sent.TooLong -> context.getString(R.string.phoneComposerTooLong)
    }

    /**
     * What Check what's waiting says of the record: how many tasks wait and work, the waiting cards' titles, and, when
     * the computer was not reached, that these facts are from the record's time. A record that names no computer says to
     * open Infinitary, as the widget does.
     */
    fun said(context: Context, glance: Glance?, live: Boolean, now: Long = System.currentTimeMillis(), zone: TimeZone = TimeZone.getDefault(), locale: Locale = Locale.getDefault()): String {
        val computer = glance?.computer ?: return context.getString(R.string.phoneWidgetJoin)
        val lines = mutableListOf<String>()
        if (!live) lines += context.getString(R.string.phoneShortcutFrom).fill("computer" to computer.name, "time" to since((glance.at * 1000).toLong(), now, zone, locale))
        // As the widget lists them: while any task waits or any card is open.
        if (glance.waiting > 0 || glance.cards.isNotEmpty()) {
            lines += context.resources.getQuantityString(R.plurals.phoneShortcutWaiting, glance.waiting).fill("count" to glance.waiting.toString(), "computer" to computer.name)
            val titles = glance.cards.map { it.title }.toMutableList()
            val more = glance.open - glance.cards.size
            if (more > 0) titles += context.resources.getQuantityString(R.plurals.phoneShortcutMoreCards, more).fill("count" to more.toString())
            if (titles.isNotEmpty()) lines += context.getString(R.string.phoneShortcutCards).fill("cards" to list(titles, locale))
        } else {
            lines += context.getString(R.string.phoneShortcutNothingWaiting).fill("computer" to computer.name)
        }
        lines += context.resources.getQuantityString(R.plurals.phoneShortcutWorking, glance.working).fill("count" to glance.working.toString())
        return lines.joinToString(" ")
    }

    /** The first waiting card in the record, which Open a waiting card opens; null when none waits (`GlanceFacts.cards`). */
    fun firstCard(glance: Glance?): GlanceLink.Card? {
        val computer = glance?.computer ?: return null
        return glance.cards.firstOrNull()?.let { GlanceLink.Card(it.id, computer.pin) }
    }

    /** The time of day, with the month and day in front when it is not today (`PhoneFormats.since`). */
    fun since(at: Long, now: Long, zone: TimeZone = TimeZone.getDefault(), locale: Locale = Locale.getDefault()): String {
        val a = Calendar.getInstance(zone).apply { timeInMillis = at }
        val b = Calendar.getInstance(zone).apply { timeInMillis = now }
        val today = a.get(Calendar.YEAR) == b.get(Calendar.YEAR) && a.get(Calendar.DAY_OF_YEAR) == b.get(Calendar.DAY_OF_YEAR)
        val pattern = android.text.format.DateFormat.getBestDateTimePattern(locale, if (today) "jm" else "MMMd jm")
        return SimpleDateFormat(pattern, locale).apply { timeZone = zone }.format(at)
    }

    /** English reads "A, B and C"; another language reads as its own locale lists them (`PhoneFormats.list`). */
    fun list(items: List<String>, locale: Locale = Locale.getDefault()): String {
        if (locale.language != "en") return ListFormatter.getInstance(locale).format(items)
        if (items.size < 2) return items.joinToString("")
        return items.dropLast(1).joinToString(", ") + " and " + items.last()
    }
}
