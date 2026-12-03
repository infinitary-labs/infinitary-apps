package com.getinfinitary.android.net

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.util.Locale

/**
 * The computer's own Settings pages on this phone (docs/android.md, "Settings pages in the computer's words"): each
 * page reads what the computer's page reads, hands it to the computer's own rules and draws the rows back; a page the
 * computer refuses stays off Settings, and what a page changes goes through the computer's existing actions. The page
 * builder stands for the bundled script, which the computer's own tests own.
 */
@RunWith(RobolectricTestRunner::class)
class SettingsPagesTest {
    private class Computer(val answers: MutableMap<String, Any?> = mutableMapOf()) {
        val asked = mutableListOf<String>()
        val changes = mutableListOf<Pair<String, String>>()
        var built = mutableListOf<Pair<String, JSONObject>>()
        suspend fun read(channel: String, args: JSONArray): Any? {
            asked += channel
            if (channel !in answers) throw PhoneError(com.getinfinitary.android.R.string.phoneSessionChangeFailed)
            return answers[channel]
        }
        suspend fun change(channel: String, args: JSONArray): Any? { changes += channel to args.toString(); return answers[channel] ?: JSONObject.NULL }
        suspend fun build(page: String, input: JSONObject): JSONObject? { built += page to input; return JSONObject().put("page", page) }
    }

    private fun pages(computer: Computer, canChange: Boolean = true) =
        SettingsPages(computer::read, computer::change, computer::build, { "Studio" }, { true }, { canChange })

    @Test
    fun aRunbooksPageIsBuiltFromWhatTheComputerAnswered() = runBlocking {
        val computer = Computer(mutableMapOf(SettingsPages.RUNBOOKS to JSONObject("""{"books":[{"id":"a","enabled":true}]}""")))
        val pages = pages(computer)
        pages.refresh(SettingsSection.Runbooks)
        assertEquals("runbooks", pages.runbooks?.optString("page"))
        val input = computer.built.single().second
        assertEquals("Studio", input.getString("home"))
        assertEquals(true, input.getJSONObject("books").getJSONArray("books").getJSONObject(0).getBoolean("enabled"))
    }

    @Test
    fun aPageTheComputerRefusesStaysOffSettings() = runBlocking {
        val pages = pages(Computer())
        pages.refresh()
        assertNull(pages.runbooks)
        assertNull(pages.usage)
        assertNull(pages.projects)
        assertTrue(pages.read)
    }

    @Test
    fun turningARunbookOnAsksTheComputersOwnChannelOnceAndKeepsItsAnswer() = runBlocking {
        val computer = Computer(mutableMapOf(
            SettingsPages.RUNBOOKS to JSONObject("""{"books":[]}"""),
            SettingsPages.RUNBOOK_SET to JSONObject("""{"books":[{"id":"daily","enabled":true}]}"""),
        ))
        val pages = pages(computer)
        pages.refresh(SettingsSection.Runbooks)
        pages.setRunbook("daily", true)
        assertEquals(listOf(SettingsPages.RUNBOOK_SET to """["daily",true]"""), computer.changes)
        assertTrue(pages.changing.isEmpty())
        assertEquals("daily", computer.built.last().second.getJSONObject("books").getJSONArray("books").getJSONObject(0).getString("id"))
    }

    @Test
    fun aPhoneThatOnlyReadsChangesNothing() = runBlocking {
        val computer = Computer()
        val pages = pages(computer, canChange = false)
        pages.setRunbook("daily", true)
        pages.pauseAll()
        pages.configure("repo-1", JSONObject().put("rigor", "careful"))
        assertTrue(computer.changes.isEmpty())
    }

    @Test
    fun aProjectsStandingChoiceGoesToTheComputersOwnSettings() = runBlocking {
        val computer = Computer(mutableMapOf(
            SettingsPages.REPOS to JSONArray(), SettingsPages.REPOS_FOLDER to JSONObject("""{"path":"/p"}"""), SettingsPages.PROJECT_NAMES to JSONArray(),
            SettingsPages.PROJECT_CONFIGURE to JSONObject.NULL,
        ))
        val pages = pages(computer)
        pages.configure("repo-1", JSONObject().put("costLimit", JSONObject.NULL))
        assertEquals(listOf(SettingsPages.PROJECT_CONFIGURE to """["repo-1",{"costLimit":null}]"""), computer.changes)
        // The page reads again after the change, so it shows what the computer now says.
        assertTrue(computer.asked.contains(SettingsPages.REPOS))
    }

    @Test
    fun theUsagePeriodIsAskedAndTheUnitOnlyRebuilds() = runBlocking {
        val computer = Computer(mutableMapOf(SettingsPages.USAGE_SUMMARY to JSONObject("""{"total":1}""")))
        val pages = pages(computer)
        pages.refresh(SettingsSection.Usage)
        pages.setUsage("7d")
        val askedBefore = computer.asked.size
        pages.setUsageUnit("cost")
        assertEquals(askedBefore, computer.asked.size)
        assertEquals("cost", computer.built.last().second.getString("unit"))
        assertNotNull(pages.usage)
    }

    @Test
    fun theComputersLanguageIsTheCatalogsForThePhonesLocale() {
        assertEquals("pt-BR", SettingsScript.settingsLanguage(Locale.forLanguageTag("pt-BR")))
        assertEquals("pt-BR", SettingsScript.settingsLanguage(Locale.forLanguageTag("pt-PT")))
        assertEquals("zh-Hant", SettingsScript.settingsLanguage(Locale.forLanguageTag("zh-TW")))
        assertEquals("zh-Hans", SettingsScript.settingsLanguage(Locale.forLanguageTag("zh-CN")))
        assertEquals("de", SettingsScript.settingsLanguage(Locale.forLanguageTag("de-AT")))
        assertEquals("en", SettingsScript.settingsLanguage(Locale.forLanguageTag("sv-SE")))
    }

    @Test
    fun decodesWhatTheScriptHandsBack() {
        assertEquals("x", SettingsScript.decode("\"{\\\"a\\\":\\\"x\\\"}\"")?.getString("a"))
        assertNull(SettingsScript.decode("null"))
        assertNull(SettingsScript.decode(null))
        assertNull(SettingsScript.decode("\"not json\""))
        assertFalse(SettingsScript.decode("\"{}\"") == null)
    }
}
