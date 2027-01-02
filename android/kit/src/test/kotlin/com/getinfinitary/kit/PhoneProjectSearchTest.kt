package com.getinfinitary.kit

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * https://github.com/infinitary-labs/infinitary-apps/issues/3631: the phone's Projects page narrows its rows by the
 * computer's rule (`settings/projectSearch.ts`), and the maintainers' ask on the change that the same words find the same
 * projects everywhere. Fixture: the page in the shape the Settings script answers.
 */
class PhoneProjectSearchTest {
    private val page = Json.decodeFromString<PhoneProjectsPage>(
        listOf("harbor-ledger" to "HBL", "İstanbul" to "STB", "kırmızı" to "KRM").joinToString(
            prefix = """{"summary":"","foot":"","search":{"label":"Search by name or key","noMatch":"No project matches","clear":"Clear"},"projects":[""",
            postfix = "]}",
        ) { (name, key) ->
            """{"id":"$name","name":"$name","line":"","personal":false,"notes":[],"terms":["$name","$key"],""" +
                """"delivery":{"title":"","description":"","value":"pr","choices":[]},""" +
                """"asks":{"title":"","label":"","description":"","fixed":false,"asksFirst":true},""" +
                """"rigor":{"title":"","description":"","value":"standard","choices":[]}}"""
        },
    )

    private fun found(words: String) = page.found(words).map { it.id }

    @Test fun typedWordsKeepTheRowsTheyAreInAsOnTheComputer() {
        assertEquals(listOf("harbor-ledger"), found("  LEDG "))
        assertEquals(listOf("İstanbul"), found("i̇stan"))
        assertEquals(listOf("İstanbul"), found("İst"))
        // The computer lowercases "İ" to an "i" and a combining dot, and leaves the dotless "ı" as it is.
        assertEquals(emptyList<String>(), found("istanbul"))
        assertEquals(emptyList<String>(), found("kirmizi"))
    }
}
