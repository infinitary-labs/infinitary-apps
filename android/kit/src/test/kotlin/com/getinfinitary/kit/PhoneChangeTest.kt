package com.getinfinitary.kit

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test

/**
 * A card's change as the computer answers it (docs/android/changes-lines.md): each file keeps its place in the list,
 * which is all a read of its lines may name, and says what the change did to it, as the iPhone's PhoneChangeTests reads it.
 */
class PhoneChangeTest {
    @Before fun words() = EnglishWords.use()

    private fun answer(text: String) = PhoneChangeAnswer.of(Json.parseToJsonElement(text))

    @Test fun theFilesKeepTheirPlacesAndSayWhatTheChangeDid() {
        val change = answer(FILES) as PhoneChangeAnswer.Ready
        assertEquals("abc1234", change.version)
        assertEquals("def5678", change.newer)
        assertEquals(listOf(0, 2, 3, 4, 5), change.written.map { it.id })
        assertEquals(listOf(1), change.generated.map { it.id })
        assertEquals(
            listOf(listOf("Changed picture", "900 B → 6 KB"), listOf("Renamed from src/list.ts"), listOf("Can now run as a program"), listOf("Renamed from older.ts"), listOf("Deleted file")),
            change.written.map { it.words },
        )
        assertEquals(listOf(false, true, false, false, true), change.written.map { it.hasLines })
        assertEquals("src/" to "items.ts", change.written[1].let { it.folder to it.name })
        assertEquals("", change.written[2].folder)
        val counts = PhoneLineCounts(change.all)
        assertEquals(listOf("+1,201", "\u22125"), listOf(counts.addedShown, counts.deletedShown))
        assertEquals(PhoneMessages.`settleLinesRest`(added = "1,201", deleted = "5"), counts.spoken)
    }

    @Test fun aVersionOutOfReachNamesItsComputer() {
        assertEquals(PhoneChangeAnswer.Unavailable("Studio Mac"), answer("""{"state":"unavailable","computer":"Studio Mac"}"""))
        assertEquals(PhoneChangeAnswer.Unavailable(null), answer("""{"state":"unavailable"}"""))
    }

    @Test fun anAnswerWithAFileItCannotReadIsRefused() {
        for (broken in listOf("""{"state":"later"}""", """{"state":"ready","files":[]}""", """{"state":"ready","version":"abc1234","files":[{"path":"a"}]}"""))
            assertThrows(PhoneError::class.java) { answer(broken) }
    }

    private companion object {
        val FILES = """
            {"state":"ready","version":"abc1234","newer":"def5678","files":[
              {"path":"art/logo.png","change":"changed","kind":"picture","added":0,"deleted":0,"generated":false,"sizeBefore":900,"sizeAfter":6144},
              {"path":"made/table.gen.ts","change":"changed","kind":"text","added":1,"deleted":1,"generated":true},
              {"path":"src/items.ts","from":"src/list.ts","change":"renamed","kind":"text","added":1200,"deleted":2,"generated":false},
              {"path":"run.sh","change":"changed","kind":"text","added":0,"deleted":0,"generated":false,"runs":true},
              {"path":"old.ts","from":"older.ts","change":"renamed","kind":"text","added":0,"deleted":0,"generated":false},
              {"path":"gone.py","change":"deleted","kind":"text","added":0,"deleted":2,"generated":false}]}
        """.trimIndent()
    }
}
