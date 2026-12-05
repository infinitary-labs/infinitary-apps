package com.getinfinitary.android.net

import android.content.Context
import com.getinfinitary.android.R
import com.getinfinitary.android.ui.fill
import org.json.JSONObject
import java.text.DateFormat
import java.util.Date
import java.util.Locale

/**
 * What the Google row says of its client when that outranks its row's health, and its one next step: the computer's
 * `googleClientState` (src/renderer/src/settings/GoogleClientSetup.tsx), in the same order and the catalog's own words
 * (the iPhone's `PhoneGoogleClientState`).
 */
class GoogleClientState(
    val words: String, val detail: String, val tone: Tone, val next: Next, val link: String? = null,
    /** The services Google refused, for the words while it still does and once it stops. */
    val offCount: Int? = null, val offNames: String? = null,
) {
    /** `Quiet`: the sign-in works, and the line only offers more. */
    enum class Tone { Danger, Warning, Quiet }
    /** `Open` opens the Google Cloud page that marks the client for agents, `TurnOn` the one that turns refused services on; `SignInAgain` signs in to grant what the sign-in left out. */
    enum class Next { SetUpAgain, Open, TurnOn, SignInAgain }

    fun nextWords(context: Context): String = context.getString(when (next) {
        Next.SetUpAgain -> R.string.integrationsGoogleSetUpAgain
        Next.Open -> R.string.integrationsGoogleOpenCloud
        Next.TurnOn -> R.string.integrationsGoogleTurnOnCloud
        Next.SignInAgain -> R.string.phoneGoogleSignInAgain
    })

    companion object {
        private val SERVICES = listOf("gmail", "calendar", "drive", "docs", "sheets")

        private fun name(context: Context, service: String) = context.getString(when (service) {
            "gmail" -> R.string.integrationsGoogleServiceGmail
            "calendar" -> R.string.integrationsGoogleServiceCalendar
            "drive" -> R.string.integrationsGoogleServiceDrive
            "docs" -> R.string.integrationsGoogleServiceDocs
            else -> R.string.integrationsGoogleServiceSheets
        })

        /** Sentences as one line: one ending in a full-width stop, as Chinese and Japanese write it, takes no space after. */
        fun sentences(parts: List<String>): String =
            parts.filter { it.isNotEmpty() }.fold("") { line, part -> if (line.isEmpty()) part else if (line.last().toString() in listOf("。", "！", "？")) line + part else "$line $part" }

        fun list(context: Context, items: List<String>): String {
            val locale = context.resources.configuration.locales[0] ?: Locale.getDefault()
            return android.icu.text.ListFormatter.getInstance(locale).format(items)
        }

        private fun plural(context: Context, id: Int, count: Int, vararg values: Pair<String, String>) =
            context.resources.getQuantityString(id, count).fill("count" to count.toString(), *values)

        fun of(context: Context, client: JSONObject?, health: String?, computer: String): GoogleClientState? {
            if (client == null) return null
            if (!client.isNull("refused")) return GoogleClientState(context.getString(R.string.integrationsGoogleStopped), context.getString(R.string.integrationsGoogleStoppedDetail), Tone.Danger, Next.SetUpAgain)
            if (health == null || health == "needs_reauth") return null
            val mcp = client.optJSONObject("mcp")
            val link = mcp?.optString("link")?.takeIf { it.startsWith("https://") }
            if (mcp != null && link != null) {
                if (mcp.optString("refused") == "agent") {
                    return GoogleClientState(context.getString(R.string.integrationsGoogleAgentRefused), context.getString(R.string.integrationsGoogleAgentRefusedDetail), Tone.Warning, Next.Open, link)
                }
                if (mcp.optString("refused") == "service") {
                    val off = strings(mcp.optJSONArray("off") ?: mcp.optJSONArray("services"))
                    val names = list(context, off.map { name(context, it) })
                    val count = maxOf(off.size, 1)
                    // What still works: the rest, less Drive, Docs and Sheets while the sign-in leaves them out.
                    val works = SERVICES.filter { it !in off && !(client.optBoolean("withoutDrive") && it in listOf("drive", "docs", "sheets")) }
                    return GoogleClientState(
                        if (off.size in 1..3) context.getString(R.string.integrationsGoogleTurnOn).fill("services" to names) else context.getString(R.string.integrationsGoogleTurnOnAll),
                        sentences(listOf(
                            if (works.isEmpty()) "" else plural(context, R.plurals.integrationsGoogleServiceWorks, works.size, "services" to list(context, works.map { name(context, it) })),
                            plural(context, R.plurals.integrationsGoogleServiceOffDetail, count, "services" to names),
                            context.getString(R.string.integrationsGoogleTurnOnSteps),
                        )), Tone.Warning, Next.TurnOn, link, count, names)
                }
            }
            if (!client.isNull("endsAt")) {
                val date = DateFormat.getDateInstance(DateFormat.MEDIUM).format(Date(client.optDouble("endsAt").toLong()))
                return GoogleClientState(context.getString(R.string.integrationsGoogleStops).fill("date" to date), context.getString(R.string.integrationsGoogleStopsDetail).fill("date" to date), Tone.Warning, Next.SetUpAgain)
            }
            if (client.optBoolean("withoutDrive")) {
                return GoogleClientState(context.getString(R.string.integrationsGoogleWithoutDrive), context.getString(R.string.phoneGoogleWithoutDriveDetail).fill("computer" to computer), Tone.Quiet, Next.SignInAgain)
            }
            return null
        }

        /** The words Google's services came back on say, once a return check finds them on. */
        fun servicesOn(context: Context, before: GoogleClientState?): String =
            if (before?.offCount != null && before.offNames != null) plural(context, R.plurals.integrationsGoogleServicesOn, before.offCount, "services" to before.offNames) else context.getString(R.string.integrationsGoogleAgentOn)

        private fun strings(list: org.json.JSONArray?): List<String> = list?.let { l -> (0 until l.length()).map { l.optString(it) } } ?: emptyList()
    }
}
