package com.getinfinitary.android

import android.content.Context
import com.getinfinitary.android.net.JoinedMac
import com.getinfinitary.android.ui.Look
import org.json.JSONArray
import org.json.JSONObject

/**
 * What the phone keeps between launches: the computer it joined and its own Theme. No card content and no invitation
 * code or key. The computer is one record, so a join or forget cut short leaves it as it was before or after.
 */
class Saved(context: Context) {
    private val prefs = context.getSharedPreferences("infinitary", Context.MODE_PRIVATE)

    var mac: JoinedMac?
        get() = prefs.getString("mac", null)?.let { text ->
            runCatching {
                val value = JSONObject(text)
                val addresses = value.getJSONArray("addresses")
                JoinedMac((0 until addresses.length()).map(addresses::getString), value.getString("pin"), value.getString("deviceId"), value.getString("name"))
            }.getOrNull()
        }
        set(value) = prefs.edit().apply {
            if (value == null) remove("mac")
            else putString("mac", JSONObject().put("addresses", JSONArray(value.addresses)).put("pin", value.pin).put("deviceId", value.deviceId).put("name", value.name).toString())
        }.apply()

    /** The color theme this device draws, by its built-in id, or none for Device, Dark and Light. */
    var theme: String?
        get() = prefs.getString("theme", null)
        set(value) = prefs.edit().apply { if (value == null) remove("theme") else putString("theme", value) }.apply()

    var look: Look
        get() = runCatching { Look.valueOf(prefs.getString("look", "Device")!!) }.getOrDefault(Look.Device)
        set(value) = prefs.edit().putString("look", value.name).apply()
}
