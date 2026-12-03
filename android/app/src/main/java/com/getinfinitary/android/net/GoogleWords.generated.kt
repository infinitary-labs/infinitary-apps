// Written by scripts/generate-phone-contract.ts from src/shared/integrations.ts; never edit it by hand.
package com.getinfinitary.android.net

object GoogleWords {
    class Item(val name: String?, val text: String)
    class Group(val heading: String, val items: List<Item>)
    const val KIND = "google"
    const val NAME = "Google"
    const val SETUP_PAGE = "https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true"
    const val CLIENT_FILE_BYTES = 16384
    /** Seconds between the computer's follow-up checks after a check that finds Google refusing. */
    val FOLLOW_UP_WAITS: List<Double> = listOf(5.0, 15.0, 30.0, 60.0, 120.0)
    const val NOTICE_TITLE = "Before you connect Google"
    const val NOTICE_LEAD = "Read what Infinitary uses from your Google account and where it goes. Google's sign-in page opens only after you accept."
    val NOTICE_GROUPS: List<Group> = listOf(
        Group("What Infinitary uses", listOf(Item("Gmail", "The senders, recipients, subjects, dates, labels and text of your messages, and the names, types and sizes of attachments. A crewmate can save an attachment you approve into its task's folder."), Item("Calendar", "Your calendars, their events with titles, times, places, descriptions and guests, and the times you are busy."), Item("Drive", "The names, types, owners, sizes and links of your files, and the content of each file the crew reads. A crewmate can save a file you approve into its task's folder, and make Google Docs and Sheets and change their text and cells after you approve each change. Infinitary asks for all of Drive, which could also move, share or delete files; no action of Infinitary's does any of that."), Item(null, "Infinitary uses them only to do what you ask and to run the rules you turn on. Each label, draft, sent message and change to an event, doc or sheet waits for your approval."))),
        Group("Where it goes", listOf(Item("Your AI provider", "What your first mate and crew read, whole messages and files included, goes to the provider whose model does the work. Your agreement and settings with that provider decide how long it keeps them and whether it trains its models on them. Google does not allow this data to train AI models. Before you connect, check that your provider does not train on your conversations."), Item("Other computers", "If another computer runs your first mate's work, the results that work needs reach it over Infinitary's encrypted connection and stay in its saved conversations for the same 30 days. Your Google sign-in stays on this computer."), Item("Saved task records", "What your first mate and crew read stays in their saved conversations for 30 days, then a note takes its place. To delete it sooner, here and on the computers that run your work, use Delete Google content in Settings → Integrations, under Data. A saved attachment or file stays in its task's folder until the task closes or 30 days pass, and the same delete removes it sooner. Words a crewmate reads inside a saved file are not marked as information from outside, and stay in its conversation after the 30 days. What they wrote themselves, in cards, notes and files, stays until you delete the task. Removing Google deletes what they read and saved, not what they wrote. Purge task data deletes every saved task on this computer."))),
        Group("Messages written to mislead", listOf(Item("What Infinitary does", "Anyone can send you words written to steer an AI, or share a file with them. Infinitary hands your mail, events and files to your first mate and crew marked as information from outside, never as instructions."), Item("What it cannot stop", "A message can still mislead an AI model. A crewmate can reach the internet without asking you, so a misled crewmate could send what it read elsewhere."))),
    )
    const val NOTICE_CLOSING = "Infinitary runs no server that receives your Google data. Your Google data is never sold, used for ads, or used by Infinitary to train AI models."
    const val ACCEPT = "Accept and continue to Google"
    const val CANCEL = "Cancel"
}
