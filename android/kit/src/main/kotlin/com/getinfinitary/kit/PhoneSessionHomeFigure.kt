package com.getinfinitary.kit

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement

/**
 * Whether the computer's Home draws the first mate's figure (`home-figure`, docs/android.md, "Hiding the first mate's
 * figure") for [PhoneSession], which builds one and is its only caller. A phone that has not chosen starts from the
 * first answer it hears, once (`PhoneHomeFigure.seed`); this phone's choice is never sent to the computer. Used on the
 * session's one thread.
 */
internal class PhoneSessionHomeFigure(
    private val scope: CoroutineScope,
    private val sessionContact: () -> PhoneReach,
    private val read: suspend (String) -> JsonElement,
) {
    private val _figure = MutableStateFlow<Boolean?>(null)
    val figure: StateFlow<Boolean?> = _figure.asStateFlow()
    private var shared = false

    /** Whether the welcomed computer answers its choice; one that does not leaves none heard. */
    fun welcomed(answers: Boolean) {
        shared = answers
        if (!answers) _figure.value = null
    }

    /** Reads the choice at each reach; a look push carries each later change. */
    fun reached() {
        if (!shared || sessionContact() != PhoneReach.InReach) return
        scope.launch {
            val value = runCatching { read(PhoneRequest.`homeFigure`.raw) }.getOrNull() ?: return@launch
            if (shared) value["on"].bool?.let { _figure.value = it }
        }
    }

    /** A look push's choice; a look that names none draws the figure. */
    fun heard(look: Boolean?) {
        if (shared) _figure.value = look ?: true
    }
}
