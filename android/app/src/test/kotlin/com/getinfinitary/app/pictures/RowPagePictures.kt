package com.getinfinitary.app.pictures

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.getinfinitary.app.LocalPalette
import com.getinfinitary.app.PhoneLook
import com.getinfinitary.app.RowPageBody
import com.getinfinitary.kit.PhoneRowPage
import com.getinfinitary.kit.PhoneSettingRow
import com.getinfinitary.kit.PhoneSettingRow.Kind
import com.getinfinitary.kit.PhoneSettingRow.Option
import com.getinfinitary.kit.PhoneSettingRow.Tone

@Composable
private fun Page(page: PhoneRowPage) = PhoneLook {
    Column(Modifier.fillMaxSize().background(LocalPalette.current.panel)) { RowPageBody(page, onPress = { _, _ -> }, onSeal = { _, _ -> }, onBack = {}) }
}

/** The first page of Models: the first mate's model, the levels, and Crew actions after them. */
@Composable
fun SettingsModelsPicture() = Page(
    PhoneRowPage(
        id = "models", title = "Models", under = false,
        rows = listOf(
            PhoneSettingRow("seat", Kind.Group, label = "First mate model"),
            PhoneSettingRow("firstmate", Kind.Action, label = "First mate model", note = "Automatic", opens = true),
            PhoneSettingRow("levels", Kind.Group, label = "Levels"),
            PhoneSettingRow("level:low", Kind.Action, label = "Simple", note = "GPT-6 mini\u2003Grok 5 fast", value = "2", opens = true),
            PhoneSettingRow("level:medium", Kind.Action, label = "Standard", note = "GPT-6", value = "1", opens = true),
            PhoneSettingRow("reset", Kind.Action, label = "Reset to starting levels", tone = Tone.Danger),
            PhoneSettingRow("crew", Kind.Group, label = "Crew actions"),
            PhoneSettingRow("crew-actions", Kind.Pick, label = "Crew actions", value = "full", options = listOf(Option("full", "Full access"), Option("ask", "Ask first"))),
        ),
    ),
)

/** The kinds of row Models does not use, which the pages after it do, under a page with a refusal to show. */
@Composable
fun SettingsRowKindsPicture() = Page(
    PhoneRowPage(
        id = "kinds", title = "harbor", under = true,
        rows = listOf(
            PhoneSettingRow("line", Kind.Line, label = "Kept on", value = "harbor"),
            PhoneSettingRow("switch", Kind.Switch, label = "Cost limit", note = "A task asks before it spends more.", on = true),
            PhoneSettingRow("amount", Kind.Amount, label = "US dollars", value = "25", before = "$", send = "Save"),
            PhoneSettingRow("hours", Kind.Hours, label = "Quiet hours", from = "22:00", to = "07:00", send = "Save"),
            PhoneSettingRow("sealed", Kind.Sealed, label = "Key", standing = "A key is kept.", placeholder = "Paste a new key", send = "Save"),
            PhoneSettingRow("copy", Kind.Copy, label = "Run this on harbor", text = "example install --now"),
            PhoneSettingRow("progress", Kind.Progress, label = "Checking…", share = 0.4),
            PhoneSettingRow("ask", Kind.Question, text = "Remove the key?", yes = "Remove", no = "Cancel", tone = Tone.Danger),
        ),
        problem = PhoneRowPage.Problem(row = "amount", text = "The limit must be at least 0.01."),
    ),
)
