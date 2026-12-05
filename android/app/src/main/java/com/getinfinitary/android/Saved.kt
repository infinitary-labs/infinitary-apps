package com.getinfinitary.android

import android.content.Context
import com.getinfinitary.android.net.HostKey
import com.getinfinitary.android.net.JoinedMac
import com.getinfinitary.android.net.KeptMacs
import com.getinfinitary.android.net.TrustStore
import com.getinfinitary.android.net.TrustedHomes
import com.getinfinitary.android.ui.Look
import com.getinfinitary.android.ui.OwnTheme
import org.json.JSONArray
import org.json.JSONObject

/**
 * What the phone keeps between launches: the computers it joined, the one shown first, and its own Theme. No card or
 * feed content. The list is one record written in one step, so a switch, join or forget cut short leaves the list as it
 * was before or after, never a computer missing (docs/ios.md, "Several computers").
 */
class Saved(context: Context) : TrustStore {
    private val prefs = context.getSharedPreferences("infinitary", Context.MODE_PRIVATE)

    var kept: KeptMacs
        get() {
            prefs.getString("kept", null)?.let { text ->
                val record = runCatching { JSONObject(text) }.getOrNull() ?: return KeptMacs()
                // A damaged record of one computer drops that computer only.
                val shown = record.optJSONObject("shown")?.let(::read)
                val others = record.optJSONArray("others")?.let { list -> (0 until list.length()).mapNotNull { list.optJSONObject(it)?.let(::read) } } ?: emptyList()
                return KeptMacs.of(shown, others)
            }
            // A phone that kept one computer before has only that record: it is read as that computer, shown.
            return KeptMacs.of(prefs.getString("mac", null)?.let { runCatching { read(JSONObject(it)) }.getOrNull() }, emptyList())
        }
        set(value) {
            prefs.edit()
                .putString("kept", JSONObject()
                    .put("shown", value.shown?.let(::write) ?: JSONObject.NULL)
                    .put("others", JSONArray(value.others.map(::write))).toString())
                .remove("mac")
                .apply()
        }

    private fun write(mac: JoinedMac) = JSONObject()
        .put("addresses", JSONArray(mac.addresses)).put("pin", mac.pin).put("deviceId", mac.deviceId).put("name", mac.name)

    private fun read(value: JSONObject): JoinedMac? = runCatching {
        val addresses = value.getJSONArray("addresses")
        JoinedMac((0 until addresses.length()).map(addresses::getString), value.getString("pin"), value.getString("deviceId"), value.getString("name"))
    }.getOrNull()

    /**
     * The computers' SSH keys this phone said yes to, by address and port (docs/android.md, "Joining by its address"): a
     * saved yes, never a secret. A write that fails to reach storage throws, so the sheet says it and asks again.
     */
    override var homes: TrustedHomes
        get() {
            val record = prefs.getString("trustedHomes", null)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return TrustedHomes()
            return TrustedHomes(record.keys().asSequence().mapNotNull { name -> record.optString(name).takeIf { it.isNotEmpty() }?.let { name to HostKey(it) } }.toMap())
        }
        set(value) {
            val record = JSONObject().also { out -> value.keys.forEach { (name, key) -> out.put(name, key.line) } }
            if (!prefs.edit().putString("trustedHomes", record.toString()).commit()) throw java.io.IOException("Could not keep the key")
        }

    /** Whether the person was asked about notifications: Settings says Off, not Turn on, once they said no. */
    var askedNotifications: Boolean
        get() = prefs.getBoolean("askedNotifications", false)
        set(value) = prefs.edit().putBoolean("askedNotifications", value).apply()

    /** The color theme this device draws, by id (`own:` and the id for one of the person's own), or none for Device, Dark and Light. */
    var theme: String?
        get() = prefs.getString("theme", null)
        set(value) = prefs.edit().apply { if (value == null) remove("theme") else putString("theme", value) }.apply()

    /** The last list of own themes each kept computer answered, by its pin, so Yours and a pick among them survive a relaunch and a computer out of reach. */
    var ownThemes: Map<String, List<OwnTheme>>
        get() {
            val record = prefs.getString("ownThemes", null)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return emptyMap()
            return record.keys().asSequence().associateWith { pin -> record.optJSONArray(pin)?.let { list -> (0 until list.length()).mapNotNull { list.optJSONObject(it)?.let(OwnTheme::of) } } ?: emptyList() }
        }
        set(value) = prefs.edit().putString("ownThemes", JSONObject().also { out -> value.forEach { (pin, themes) -> out.put(pin, JSONArray(themes.map { it.toJson() })) } }.toString()).apply()

    var look: Look
        get() = runCatching { Look.valueOf(prefs.getString("look", "Device")!!) }.getOrDefault(Look.Device)
        set(value) = prefs.edit().putString("look", value.name).apply()
}
