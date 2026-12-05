package com.getinfinitary.android.net

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.net.Socket

/**
 * Signing in to Google from this phone (docs/android.md, "Google in Settings"): the browser comes back to this phone's own
 * loopback address and the phone passes only that GET to the computer, answering the browser with the page the computer
 * said (the iPhone's rule, `PhoneSignInReturnListener`).
 */
@RunWith(RobolectricTestRunner::class)
class SignInReturnTest {
    private fun ask(port: Int, request: String): String = Socket("127.0.0.1", port).use { socket ->
        socket.getOutputStream().apply { write(request.toByteArray()); flush() }
        socket.getInputStream().readBytes().toString(Charsets.UTF_8)
    }

    @Test
    fun passesTheBrowsersGetToTheComputerAndAnswersItsPage() {
        val passed = mutableListOf<String>()
        val listener = SignInReturnListener.start(0) { path -> passed += path; SignInAnswer(200, "<p>Signed in</p>") }
        assertNotNull(listener)
        val answer = ask(listener!!.port, "GET /oauth/return?code=abc&state=s1 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        listener.stop()
        assertEquals(listOf("/oauth/return?code=abc&state=s1"), passed)
        assertTrue(answer.startsWith("HTTP/1.1 200 OK"))
        assertTrue(answer.endsWith("<p>Signed in</p>"))
        assertTrue(answer.contains("content-length: 16"))
    }

    @Test
    fun passesNothingButAGet() {
        val passed = mutableListOf<String>()
        val listener = SignInReturnListener.start(0) { path -> passed += path; SignInAnswer(200, "") }!!
        val answer = ask(listener.port, "POST /oauth/return HTTP/1.1\r\nHost: 127.0.0.1\r\ncontent-length: 0\r\n\r\n")
        listener.stop()
        assertTrue(passed.isEmpty())
        assertTrue(answer.startsWith("HTTP/1.1 405 Method Not Allowed"))
    }

    @Test
    fun aPortAlreadyTakenIsNoListener() {
        val first = SignInReturnListener.start(0) { SignInAnswer(200, "") }!!
        assertNull(SignInReturnListener.start(first.port) { SignInAnswer(200, "") })
        first.stop()
    }

    @Test
    fun readsASignInPageOnlyWhenItIsWholeAndWebOnly() {
        val page = SignInPage.of(JSONObject("""{"url":"https://accounts.example/o/oauth2","id":"r-1","port":51234}"""))!!
        assertEquals(51234, page.port)
        assertEquals("r-1", page.id)
        assertNull(SignInPage.of(JSONObject("""{"url":"file:///etc/passwd","id":"r-1","port":51234}""")))
        assertNull(SignInPage.of(JSONObject("""{"url":"https://a.example","id":"","port":51234}""")))
        assertNull(SignInPage.of(JSONObject("""{"url":"https://a.example","id":"r-1","port":0}""")))
    }
}
