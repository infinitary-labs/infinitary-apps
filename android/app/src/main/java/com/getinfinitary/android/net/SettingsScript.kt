package com.getinfinitary.android.net

import android.annotation.SuppressLint
import android.content.Context
import android.webkit.WebView
import kotlinx.coroutines.CompletableDeferred
import org.json.JSONObject
import org.json.JSONTokener
import java.util.Locale

/**
 * The computer's own Settings rules and words, run on the phone (docs/android.md, "Settings pages in the computer's
 * words"). The script is the code the computer's Settings runs, bundled by `scripts/generate-phone-settings.ts` and read
 * from the iPhone app's own copy at build time: the phone hands it what the computer answered and draws the rows it hands
 * back, so no rule or sentence is written a second time in Kotlin. It runs in a WebView that loads no page, no network and
 * no timers are used, as the iPhone runs it in JavaScriptCore.
 */
@SuppressLint("SetJavaScriptEnabled")
class SettingsScript(context: Context, private val language: String = settingsLanguage(Locale.getDefault())) {
    private val web = WebView(context.applicationContext).apply {
        settings.javaScriptEnabled = true
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.blockNetworkLoads = true
    }
    private val source = context.applicationContext.assets.open(ASSET).use { it.readBytes().toString(Charsets.UTF_8) }
    private var loaded: CompletableDeferred<Boolean>? = null

    /** Loads the script once; false when it does not load, so every page stays unread and its row off Settings. */
    private suspend fun ready(): Boolean {
        loaded?.let { return it.await() }
        val answer = CompletableDeferred<Boolean>().also { loaded = it }
        web.evaluateJavascript("$source\n;typeof PhoneSettingsWords === 'object' && typeof PhoneSettingsWords.page === 'function' && (PhoneSettingsWords.language(${JSONObject.quote(language)}), true)") {
            answer.complete(it == "true")
        }
        return answer.await()
    }

    /** One page from the computer's raw answers; null when the script cannot build it, and the caller keeps the page it last drew. */
    suspend fun page(name: String, input: JSONObject): JSONObject? {
        if (!ready()) return null
        val answer = CompletableDeferred<String?>()
        web.evaluateJavascript("(function(){try{return PhoneSettingsWords.page(${JSONObject.quote(name)}, ${JSONObject.quote(input.toString())})}catch(e){return null}})()") { answer.complete(it) }
        return decode(answer.await())
    }

    fun close() { web.destroy() }

    companion object {
        const val ASSET = "settings/SettingsWords.generated.js"

        /** The catalog's own language for a locale, as the app speaks it: a catalog language by its tag, its script or its language alone. */
        fun settingsLanguage(locale: Locale): String {
            val catalog = listOf("ar", "de", "es", "fr", "ja", "ko", "pt-BR", "zh-Hans", "zh-Hant")
            val tag = locale.toLanguageTag()
            catalog.firstOrNull { it.equals(tag, ignoreCase = true) }?.let { return it }
            if (locale.language == "zh") {
                val traditional = locale.script == "Hant" || (locale.script.isEmpty() && locale.country in setOf("TW", "HK", "MO"))
                return if (traditional) "zh-Hant" else "zh-Hans"
            }
            return catalog.firstOrNull { it.substringBefore('-') == locale.language } ?: "en"
        }

        /** What `evaluateJavascript` hands back for a string: JSON text holding the string, or `null`. */
        fun decode(raw: String?): JSONObject? {
            if (raw == null || raw == "null") return null
            val text = runCatching { JSONTokener(raw).nextValue() as? String }.getOrNull() ?: return null
            return runCatching { JSONObject(text) }.getOrNull()
        }
    }
}
