package com.getinfinitary.app

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.MotionEvent
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import com.getinfinitary.kit.PhoneCardPage
import com.getinfinitary.kit.PhoneCardRequest
import com.getinfinitary.kit.PhoneChangedFile
import com.getinfinitary.kit.PhoneJson
import com.getinfinitary.kit.PhoneMessages
import com.getinfinitary.kit.PhoneSession
import com.getinfinitary.kit.get
import com.getinfinitary.kit.numeric
import com.getinfinitary.kit.text
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import java.security.MessageDigest

/** A file opened in a version of a card's change. */
data class ChangeOpening(val version: String, val file: PhoneChangedFile)

/**
 * The page that draws one changed file's lines (`ChangeLines.generated.js`, ios/Infinitary/CardRuntime/changeLines.ts;
 * docs/android/changes-lines.md), the iPhone's `ChangeLinesHost`. Only the app's own scripts and fonts load in it, its
 * rules give it no network, and the one thing it may ask is the next lines of the file this view opened: the card, the
 * version and the file are named here.
 */
@SuppressLint("ViewConstructor")
class ChangeLinesView(
    context: Context,
    private val cardId: String,
    private val session: PhoneSession,
    dark: Boolean,
    colorTheme: JsonElement,
    /** The file whose page is on the screen, so the sheet waits for it rather than showing the last one's lines. */
    private val onDrawn: (ChangeOpening?) -> Unit,
) : PressWebView(context, scrollsInside = true) {
    private val main = Handler(Looper.getMainLooper())
    private val pages = WebViewAssetLoader.Builder().addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context)).build()
    private val assets = CardBody.assets(context, session)
    private val loading = SupervisorJob()
    private val reads = CoroutineScope(loading + Dispatchers.Main)
    private var opening: ChangeOpening? = null
    private var closed = false
    /** Also read on WebView's own thread (`PhoneCardPage.lines`). */
    @Volatile private var loaded = false
    private val look = PhoneJson.write(PhoneJson.obj(
        "theme" to JsonPrimitive(if (dark) "dark" else "light"), "colorTheme" to colorTheme,
        "textScale" to JsonPrimitive(PhoneTextSize.linesScale(resources.configuration.fontScale)),
        "language" to JsonPrimitive(context.getString(R.string.catalog_language)),
        // The sheet's title names the file.
        "titled" to JsonPrimitive(true),
    ))

    init {
        webViewClient = Client()
        WebViewCompat.addWebMessageListener(this, CardBody.BRIDGE, setOf(PhoneCardPage.ORIGIN)) { _, message, _, isMainFrame, reply ->
            if (isMainFrame) receive(message, reply)
        }
        loadDataWithBaseURL("${PhoneCardPage.ORIGIN}/change/", PAGE, "text/html", "utf-8", null)
    }

    fun open(next: ChangeOpening) {
        if (next == opening) return
        opening = next
        onDrawn(null)
        show()
    }

    fun close() {
        closed = true
        loading.cancel()
        WebViewCompat.removeWebMessageListener(this, CardBody.BRIDGE)
        destroy()
    }

    private fun show() {
        val file = opening?.file ?: return
        if (!loaded || closed) return
        val asked = PhoneJson.obj(
            "file" to JsonPrimitive(file.id), "path" to JsonPrimitive(file.path),
            "words" to JsonArray(file.words.map(::JsonPrimitive)), "lines" to JsonPrimitive(file.hasLines),
        )
        evaluateJavascript("window.phoneChange.look($look); window.phoneChange.open(${PhoneJson.write(asked)})", null)
    }

    private fun receive(message: WebMessageCompat, reply: JavaScriptReplyProxy) {
        val asked = runCatching { PhoneJson.parse(message.data ?: return) }.getOrNull() ?: return
        val id = asked["id"].numeric ?: return
        val payload = asked["message"]
        fun refuse(error: String) {
            val refusal = PhoneJson.obj("id" to JsonPrimitive(id), "ok" to JsonPrimitive(false), "error" to JsonPrimitive(error))
            if (!closed) reply.postMessage(PhoneJson.write(refusal))
        }
        suspend fun answerRead(value: JsonElement) = postRead(reply, id, value) { !closed }
        val open = opening
        // Lines asked of a file left meanwhile are nobody's to draw.
        // i18n-exempt: a refusal the page never shows
        if (closed || open == null || payload["file"].numeric?.toInt() != open.file.id) return refuse("Another file is open.")
        val from = payload["from"].numeric?.toInt()
        when {
            payload["type"].text == "opened" -> { onDrawn(open); reads.launch { answerRead(JsonPrimitive(true)) } }
            payload["type"].text == "lines" && from != null -> reads.launch {
                try {
                    val lines = session.ask(PhoneCardRequest.`changeLines`, listOf(JsonPrimitive(cardId), JsonPrimitive(open.version), JsonPrimitive(open.file.id), JsonPrimitive(from)))
                    answerRead(PhoneJson.obj("value" to lines))
                } catch (error: Exception) {
                    if (error is CancellationException) throw error
                    refuse(error.message ?: PhoneMessages.`phoneCardWebCannotDo`())
                }
            }
            else -> refuse(PhoneMessages.`phoneCardWebCannotDo`())
        }
    }

    /** The lines scroll under the finger; left to the sheet around them, the drag would pull the sheet down. */
    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) parent?.requestDisallowInterceptTouchEvent(true)
        return super.onTouchEvent(event)
    }

    private inner class Client : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val address = request.url.toString()
            return when (PhoneCardPage.lines(address, request.isForMainFrame, request.method, loaded)) {
                PhoneCardPage.Answer.Page -> return null
                PhoneCardPage.Answer.Runtime -> pages.shouldInterceptRequest(request.url)
                PhoneCardPage.Answer.Asset -> CardBody.served(address, assets, loading)
                PhoneCardPage.Answer.Nothing -> null
            } ?: CardBody.noContent()
        }

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = true

        override fun onPageFinished(view: WebView, url: String) {
            if (closed || loaded) return
            loaded = true
            show()
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            main.post { WebRenderer.gone() }
            return true
        }
    }

    private companion object {
        /** The bridge is the page's one script of its own, named by its digest, so the policy admits no other. */
        val BRIDGE_DIGEST: String = Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(CardBody.BRIDGE_SHIM.toByteArray()), Base64.NO_WRAP)
        val PAGE = """
            <!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-$BRIDGE_DIGEST' ${PhoneCardPage.WORDS} ${PhoneCardPage.LINES}; style-src 'unsafe-inline'; font-src app-frame:; base-uri 'none'; form-action 'none'">
            <script>${CardBody.BRIDGE_SHIM}</script>
            <script src="${PhoneCardPage.WORDS}"></script>
            <script src="${PhoneCardPage.LINES}"></script></head><body></body></html>
        """.trimIndent()
    }
}
