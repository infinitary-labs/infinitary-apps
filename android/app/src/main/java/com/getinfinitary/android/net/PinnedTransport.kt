package com.getinfinitary.android.net

import android.annotation.SuppressLint
import com.getinfinitary.android.R
import okhttp3.ConnectionSpec
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.TlsVersion
import org.json.JSONObject
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

/**
 * One HTTPS and WebSocket client per computer, as the iPhone's PinnedTransport: TLS 1.3 only, the phone's own key shown
 * when asked, and the computer trusted by the pin of its public key alone, never by a name or a certificate authority.
 */
class PinnedTransport(private val pin: String, pairing: Boolean) {
    val rejectedPin = AtomicBoolean(false)

    private val trust = @SuppressLint("CustomX509TrustManager") object : X509TrustManager {
        override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) = throw CertificateException()
        override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
            val leaf = chain?.firstOrNull() ?: throw CertificateException()
            if (PhoneIdentity.pin(leaf) != pin) {
                rejectedPin.set(true)
                throw CertificateException("pin")
            }
        }
        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }

    val client: OkHttpClient = run {
        val context = SSLContext.getInstance("TLSv1.3")
        context.init(arrayOf(PhoneIdentity.keyManager()), arrayOf(trust), null)
        OkHttpClient.Builder()
            .sslSocketFactory(context.socketFactory, trust)
            // Deliberately trusts the pinned key, not the self-signed envelope's name.
            .hostnameVerifier { _, _ -> true }
            .connectionSpecs(listOf(ConnectionSpec.Builder(ConnectionSpec.RESTRICTED_TLS).tlsVersions(TlsVersion.TLS_1_3).build()))
            .followRedirects(false).followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .cache(null)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(if (pairing) 10 else 0, TimeUnit.SECONDS)
            .callTimeout(if (pairing) 15 else 0, TimeUnit.SECONDS)
            // A kept connection pings so a path that died without a close fails in about twenty seconds (the iPhone's patience).
            .pingInterval(if (pairing) 0 else 10, TimeUnit.SECONDS)
            .build()
    }

    fun url(address: String, path: String, websocket: Boolean = false): String {
        if (!JoinLink.validAddress(address)) throw PhoneError(R.string.phoneJoinLinkDamaged)
        return "${if (websocket) "wss" else "https"}://$address$path"
    }

    /** Whether a pinned computer answers there, by the non-mutating check a join sends first (426 on the socket path). */
    fun answers(address: String): Boolean = runCatching {
        client.newCall(Request.Builder().url(url(address, CONNECTION_PATH)).build()).execute().use { it.code == 426 }
    }.getOrDefault(false)

    /** The one-use join, tried at the first route that answers; never retried on another once a route answered. */
    fun pair(link: JoinLink, name: String): JoinedMac {
        for (address in link.routes) {
            if (!answers(address)) {
                if (rejectedPin.get()) throw PhoneError(R.string.phoneJoinWrongComputer)
                continue
            }
            return try {
                pair(link, address, name, again = false)
            } catch (error: PhoneError) {
                throw error
            } catch (_: Exception) {
                throw PhoneError(if (rejectedPin.get()) R.string.phoneJoinWrongComputer else R.string.phoneJoinUnavailable)
            }
        }
        throw PhoneError(R.string.phoneJoinUnavailable)
    }

    private fun pair(link: JoinLink, address: String, name: String, again: Boolean): JoinedMac {
        val body = pairBody(link, name, again)
        val request = Request.Builder().url(url(address, PAIR_PATH))
            .post(body.toString().toRequestBody("application/json".toMediaType())).build()
        client.newCall(request).execute().use { response ->
            val text = response.body?.string() ?: ""
            if (text.length > 4096) throw PhoneError(R.string.phoneJoinInvalidReply)
            val result = runCatching { JSONObject(text) }.getOrNull() ?: throw PhoneError(R.string.phoneJoinInvalidReply)
            if (response.code != 201) {
                val refusal = result.optString("refused")
                // This refusal proves the first request did not spend the link: a fresh link finds the earlier join.
                if (response.code == 409 && refusal == "paired" && !again) return pair(link, address, name, again = true)
                throw PhoneError(when (refusal) {
                    "malformed" -> R.string.phonePairUpdateMac
                    "expired", "used", "unknown" -> R.string.phonePairLinkSpent
                    else -> R.string.phonePairRefused
                })
            }
            val id = result.optString("deviceId")
            if (result.optString("kind") != "view" || id.isEmpty() || id.length > 64) throw PhoneError(R.string.phoneJoinInvalidReply)
            return JoinedMac(link.routes, link.pin, id, link.computer)
        }
    }

    companion object {
        const val PAIR_PATH = "/pair"
        const val CONNECTION_PATH = "/connection"
    }
}

/**
 * The join request. The computer's list of systems has no Android (`deviceSystemSchema`), so this phone joins as the one
 * phone system it knows, `ios`.
 */
fun pairBody(link: JoinLink, name: String, again: Boolean): JSONObject {
    val body = JSONObject().put("code", link.code).put("kind", link.kind).put("system", "ios").put("name", name)
    if (again) body.put("again", true)
    return body
}
