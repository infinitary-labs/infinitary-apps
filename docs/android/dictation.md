# Dictation that keeps listening

A card's reply, its notes, Home's message box and a task's message box offer the iPhone's microphone under its rules (`docs/ios.md`, "Dictation that keeps listening"):
where it stands, what its row holds, how the recording is cut, what ends it, where the words go, and that Send waits for every spoken word.
`PhoneDictationViews.kt` draws it, and in the shared kit `PhoneDictation.kt` and `PhoneRecordingPieces.kt` hold the recording and `PhoneSessionDictation.kt` joins it to the session.
`PhoneCallSound.kt` captures the sound.

Ctrl+Alt+D dictates into the field in front while the on-screen keyboard is down, and finishes, and Escape cancels.
Leaving the app ends it, and so does a change that has Android make the window again; the words stay.

`PhoneDictationTest` runs the iPhone's bounded check on the Kotlin code, and the `dictation` part runs the same journey.
