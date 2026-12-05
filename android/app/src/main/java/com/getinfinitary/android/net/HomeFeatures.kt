package com.getinfinitary.android.net

import android.content.Context
import com.getinfinitary.android.R
import com.getinfinitary.android.ui.fill
import org.json.JSONObject

/**
 * What the computer's welcome says its Settings pages and Devices take from this phone, read as the iPhone reads them
 * (`ReadOnlySession`): a name in either list of changes, or the major that folded it in (docs/contract.md, "Two lists of
 * names").
 */
data class HomeFeatures(
    /** The computer reads and sets how its crew animation groups the crew (`crew-grouping`). */
    val groupsCrew: Boolean = false,
    /** The computer answers its own update's requests (`home-update`), or speaks the major that folded it in. */
    val updates: Boolean = false,
    /** The computer works out the person's own color themes for a phone to draw (`own-themes-worked`). */
    val ownThemes: Boolean = false,
    /** The computer counts a saved interval rule's preview from that rule's own next run (`automation-preview-rule`). */
    val previewsRule: Boolean = false,
    /** The computer takes a sign-in's return from this phone (`sign-in-return`), or speaks the major that folded it in. */
    val signInReturn: Boolean = false,
    /** The contract the computer speaks, which names the side a phone that only reads updates. */
    val version: String? = null,
) {
    companion object {
        const val CREW_GROUPING = "crew-grouping"
        const val AUTOMATION_SEVERAL_TIMES = "automation-several-times"
        const val SIGN_IN_RETURN = "sign-in-return"
        const val HOME_UPDATE = "home-update"
        const val OWN_THEMES = "own-themes-worked"
        const val AUTOMATION_PREVIEW_RULE = "automation-preview-rule"

        /** The major that folded `home-update` in (`homeUpdateFolded`, PhoneContract.generated.swift). */
        const val HOME_UPDATE_FOLDED = 17
        /** The major that folded `sign-in-return` in (`foldedInto16Since`). */
        const val SIGN_IN_RETURN_FOLDED = 16

        fun of(welcome: JSONObject): HomeFeatures {
            val version = welcome.optString("protocolVersion").ifEmpty { null }
            val major = version?.substringBefore('.')?.toIntOrNull() ?: 0
            val names = listOf("changes", "laterChanges").flatMap { key -> welcome.optJSONArray(key)?.let { list -> (0 until list.length()).map { list.optString(it) } } ?: emptyList() }.toSet()
            return HomeFeatures(
                groupsCrew = CREW_GROUPING in names,
                updates = major >= HOME_UPDATE_FOLDED || HOME_UPDATE in names,
                ownThemes = OWN_THEMES in names,
                previewsRule = AUTOMATION_PREVIEW_RULE in names,
                signInReturn = major >= SIGN_IN_RETURN_FOLDED || SIGN_IN_RETURN in names,
                version = version,
            )
        }
    }
}

/**
 * The computer's own update as this phone reads and starts it (`inf:home-update:*`, the frozen shape in
 * src/shared/homeUpdate.ts; the iPhone's `PhoneHomeUpdate`).
 */
data class HomeUpdate(
    val version: String, val offered: String?, val step: String, val waitingFor: List<String>, val tasks: List<String>, val jobs: Int, val problem: String?,
) {
    /** The steps during which the update moves on by itself, so the phone reads again every few seconds. */
    val underWay: Boolean get() = step in setOf("starting", "downloading", "saving", "restarting", "resuming")
    /** The steps after which the computer quits to replace its copy: a connection that ends now is the restart. */
    val aboutToRestart: Boolean get() = step == "saving" || step == "restarting"
    /** Update starts the offered version: a newer one is offered, or the last try failed and it still is. */
    val offersUpdate: Boolean get() = offered != null && (step == "offered" || step == "failed")
    /** Update later lets the update go while it waits on running work. */
    val offersLater: Boolean get() = step == "saving"

    /** The line under the row naming the computer, or null when there is nothing to say there. */
    fun line(context: Context, name: String): String? {
        fun text(id: Int, vararg values: Pair<String, String>) = context.getString(id).fill("name" to name, *values)
        return when (step) {
            "offered" -> offered?.let { text(R.string.viewHomeUpdateOffered, "version" to it) }
            "elsewhere" -> problem
            "starting" -> text(R.string.viewHomeUpdateStarting)
            "downloading" -> offered?.let { text(R.string.viewHomeUpdateDownloading, "version" to it) }
            "saving" -> text(R.string.viewHomeUpdateSaving).let { saving ->
                if (waitingFor.isEmpty()) saving else saving + " " + text(R.string.viewHomeUpdateWaitingFor, "tasks" to GoogleClientState.list(context, waitingFor))
            }
            "restarting" -> text(R.string.viewHomeUpdateRestarting)
            "resuming" -> text(R.string.viewHomeUpdateResuming)
            "failed" -> text(R.string.viewHomeUpdateFailed).let { failed -> if (problem.isNullOrEmpty()) failed else "$failed $problem" }
            else -> null
        }
    }

    /** The row's second line: the line above, that the computer is up to date, or the version alone for a step this phone does not know. */
    fun status(context: Context, name: String): String =
        line(context, name) ?: if (step == "current") context.getString(R.string.viewHomeUpdateCurrent).fill("version" to version) else version

    /** The confirm dialog's message: the work that finishes first, the jobs that stop, and that nothing undoes it from afar. */
    fun confirmLines(context: Context, name: String): List<String> = buildList {
        add(if (tasks.isEmpty()) context.getString(R.string.viewHomeUpdateConfirmNoTasks) else context.getString(R.string.viewHomeUpdateConfirmTasks).fill("tasks" to GoogleClientState.list(context, tasks)))
        if (jobs > 0) add(context.getString(R.string.viewHomeUpdateConfirmJobs).fill("jobs" to jobs.toString()))
        add(context.getString(R.string.viewHomeUpdateConfirmNoUndo).fill("name" to name))
    }

    companion object {
        /** How long a computer restarting for an update has to come back before the phone says it has not (`PhoneHomeRestart.patience`). */
        const val RESTART_PATIENCE_MS = 180_000L

        fun of(answer: JSONObject): HomeUpdate {
            fun strings(name: String, from: JSONObject = answer) = from.optJSONArray(name)?.let { list -> (0 until list.length()).map { list.optString(it) } } ?: emptyList()
            val stops = answer.optJSONObject("stops") ?: JSONObject()
            return HomeUpdate(answer.optString("version"), answer.optString("offered").ifEmpty { null }, answer.optString("step"),
                strings("waitingFor"), strings("tasks", stops), stops.optInt("jobs"), answer.optString("problem").ifEmpty { null })
        }
    }
}
