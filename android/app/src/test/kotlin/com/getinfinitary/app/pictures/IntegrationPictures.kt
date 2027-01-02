package com.getinfinitary.app.pictures

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.getinfinitary.app.ConnectionStepBody
import com.getinfinitary.app.ConnectionsList
import com.getinfinitary.app.LocalPalette
import com.getinfinitary.app.PhoneLook
import com.getinfinitary.app.PhoneTheme
import com.getinfinitary.kit.PhoneConnectionStep
import com.getinfinitary.kit.PhoneConnectionStep.Action
import com.getinfinitary.kit.PhoneConnectionStep.Copy
import com.getinfinitary.kit.PhoneConnectionStep.Field
import com.getinfinitary.kit.PhoneConnectionStep.Form
import com.getinfinitary.kit.PhoneConnectionStep.Group
import com.getinfinitary.kit.PhoneConnectionStep.How
import com.getinfinitary.kit.PhoneConnectionStep.Rules
import com.getinfinitary.kit.PhoneConnectionsPage
import com.getinfinitary.kit.PhoneConnectionsPage.Add
import com.getinfinitary.kit.PhoneDotTone
import com.getinfinitary.kit.PhoneSignInStep.Button
import com.getinfinitary.kit.PhoneSignInStep.Page
import com.getinfinitary.kit.PhoneSignInStep.Tone

@Composable
private fun Step(step: PhoneConnectionStep) = PhoneLook {
    Box(Modifier.fillMaxSize().background(LocalPalette.current.panel)) {
        ConnectionStepBody(step, sending = false, onPress = {}, onSubmit = {}, onOpen = {}, onCopy = {})
    }
}

/** A computer that cannot keep a sign-in yet: why and what fixes it, and each choice that needs one off. */
@Composable
fun IntegrationsBlockedPicture() = PhoneLook {
    Box(Modifier.fillMaxSize().background(LocalPalette.current.panel).padding(PhoneTheme.space4)) {
        ConnectionsList(
            PhoneConnectionsPage(
                title = "Connections",
                rows = listOf(PhoneConnectionsPage.Row("mcp-linear", "Linear", "needs a sign-in again\u2003mcp.linear.app\u20033 actions", PhoneDotTone.Danger, "needs_reauth")),
                blocked = "Secrets is locked on harbor, so it cannot keep a sign-in. Unlock it in Settings → Secrets, in Infinitary on a computer.",
                addTitle = "Add an integration",
                adds = listOf("Notion", "Slack", "X", "Discord").map { Add(it.lowercase(), it, "harbor cannot keep a sign-in yet", off = true) } + Add("mcp", "MCP server"),
            ),
            onOpen = {}, onAdd = {},
        )
    }
}

/** A computer that has not said yet whether it can keep a sign-in: its connections stand, and every new one waits. */
@Composable
fun IntegrationsCheckingPicture() = PhoneLook {
    Box(Modifier.fillMaxSize().background(LocalPalette.current.panel).padding(PhoneTheme.space4)) {
        ConnectionsList(
            PhoneConnectionsPage(
                title = "Connections",
                rows = listOf(PhoneConnectionsPage.Row("mcp-linear", "Linear", "mcp.linear.app\u20033 actions", PhoneDotTone.Ok, "ok")),
                blocked = "Checking whether harbor can keep a sign-in…", checking = true,
                addTitle = "Add an integration",
                adds = listOf("Notion", "Slack", "X", "Discord", "MCP server").map { Add(it.lowercase(), it, off = true) },
            ),
            onOpen = {}, onAdd = {},
        )
    }
}

/** An app to make on the service's own page: each step with its page or the value to copy, then what comes back. */
@Composable
fun IntegrationAppStepsPicture() = Step(
    PhoneConnectionStep(
        id = "setup", title = "Set up your own Slack app", lines = listOf("Slack connects through an app you make in your own workspace."),
        how = listOf(
            How("Open Slack's page and create the app there.", link = Page("Open Slack's page", "https://api.slack.com/apps"), copy = Copy("Manifest, if Slack's page arrives empty", "{\"display_information\":{\"name\":\"Infinitary\"}}")),
            How("Copy the Client ID and Client Secret from Basic Information."),
        ),
        choices = emptyList(),
        form = Form(listOf(Field("name", "Name", value = "Slack", secret = false), Field("clientId", "Client ID", secret = false), Field("clientSecret", "Client Secret", secret = true)), send = "Connect Slack", sending = false),
        notes = emptyList(), links = emptyList(), buttons = listOf(Button("cancel", "Cancel", Tone.Plain)), foot = "harbor finishes the sign-in and keeps it. This phone keeps nothing.",
    ),
)

/** A connection that stands, with what it may do without asking, which the phone only shows. */
@Composable
fun IntegrationRulesPicture() = Step(
    PhoneConnectionStep(
        id = "manage", title = "Linear", lines = listOf("mcp.linear.app\u20033 actions"), how = emptyList(), choices = emptyList(), notes = emptyList(), links = emptyList(),
        buttons = listOf(Button("again", "Sign in again", Tone.Plain), Button("check", "Check now", Tone.Plain), Button("remove", "Disconnect", Tone.Danger), Button("close", "Close", Tone.Plain)),
        rules = Rules(
            "What it may do without asking", "Change these in Settings → Integrations, in Infinitary on a computer.",
            listOf(
                Group("reads", "Reads", "Always allowed", actions = listOf(Action("Read issues", "Always allowed"), Action("Search issues", "Always allowed"))),
                Group("changes", "Changes", "Asks you", actions = listOf(Action("Change an issue", "Asks you"))),
            ),
        ),
    ),
)
