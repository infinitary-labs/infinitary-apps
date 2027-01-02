package com.getinfinitary.kit

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first

/**
 * Which of the computer's pushes a click's answer went ahead of are still on their way (`answers-between-parts`): the
 * answer comes between the parts of a longer list, so the list showing what the click did may land long after it. The
 * iPhone's `PhonePassed` keeps the same rules.
 */
internal class PhonePassed {
    /** The newest push an answer went ahead of. */
    private var newest = 0
    /** The newest push that landed. */
    private var landed = 0
    /** A reload's card list, which holds what every push before it did, has not landed. */
    private var reading = false
    private val _behind = MutableStateFlow(false)

    /** Whether what a press changed may still be on its way. */
    val behind: Boolean get() = _behind.value

    fun answered(after: Int) { newest = maxOf(newest, after); weigh() }

    /** [replacedBy] is the whole list that carries what this empty push replaced (`inf:replaced`). */
    fun landed(push: Int, replacedBy: Int?) {
        if (replacedBy != null && push <= newest) newest = maxOf(newest, replacedBy)
        landed = push
        weigh()
    }

    /** The computer's numbering starts over at [push], and everything before it is read again. */
    fun reloaded(push: Int) { newest = 0; landed = push; reading = true; weigh() }

    fun cardsRead() { reading = false; weigh() }

    /** Returns once nothing an answer went ahead of is still on its way. */
    suspend fun allLanded() { _behind.first { !it } }

    private fun weigh() { _behind.value = reading || newest > landed }
}
