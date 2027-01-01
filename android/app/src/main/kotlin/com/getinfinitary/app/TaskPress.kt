package com.getinfinitary.app

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.getinfinitary.kit.PhoneAnswer
import com.getinfinitary.kit.PhoneBoard
import com.getinfinitary.kit.PhoneRequest
import com.getinfinitary.kit.PhoneRowOpening
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.PhoneTask
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive

/**
 * Where a press that names a task leads, in the Mac's `openTask` and `openTaskFromKey` order. A task's cards put aside
 * come back, on the phone and every computer, and its card shows on Home, a required step's through the computer's
 * `show-card` move, which turns Home to it. `record` opens the task's record, where there is no card to show.
 */
internal class TaskPress(private val session: PhoneSession, private val focus: ProjectFocus, private val scope: CoroutineScope) {
    /** The tasks whose pressed move only the computer can judge, until it answers: their rows show it working. */
    var working by mutableStateOf<Set<String>>(emptySet())

    /** A row of Tasks. */
    fun row(task: PhoneTask, record: () -> Unit) {
        val cards = session.cards.value
        val back = if (session.canChange) PhoneBoard.minimized(task, cards).map { it.id }.toSet() else emptySet()
        show(task, PhoneBoard.opening(task, cards, back, canChange = session.canChange), record)
    }

    /**
     * A task's key anywhere but in a card's bar, its crewmate's Open task, or its line under Your asks: what its row shows
     * while the task waits on the captain, otherwise its record, which leaves its put-aside cards where they are.
     */
    fun key(task: PhoneTask, record: () -> Unit) {
        val opening = PhoneBoard.openingFromKey(task, session.cards.value, canChange = session.canChange)
        if (opening == PhoneRowOpening.record) record() else show(task, opening, record)
    }

    private fun show(task: PhoneTask, opening: PhoneRowOpening, record: () -> Unit) {
        if (session.canChange) for (card in PhoneBoard.minimized(task, session.cards.value)) session.launch { attempt { bringBack(card.id) } }
        when (opening) {
            is PhoneRowOpening.card -> { focus.letThrough(opening.id); session.show(opening.id) }
            PhoneRowOpening.showCard -> if (task.id !in working) scope.launch {
                working += task.id
                try { attempt { PhoneAnswer.read(session.change(PhoneRequest.`run`, listOf(JsonPrimitive(task.id), JsonPrimitive("show-card")))).accepted(session.mac.value.name) }
                    .onFailure { record() } } finally { working -= task.id }
            }
            else -> record()
        }
    }
}
