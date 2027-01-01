# The microphone a window's call listens to

A window's call listens to the computer's input, or to the microphone the person picked in the call's row or in Settings, Live voice (`src/renderer/src/call/callMicrophone.ts`).
A browser keeps a stream on the device it opened with,
so `CallCapture` (`src/renderer/src/call/callAudio.ts`) looks again whenever the computer's devices change,
the pick changes or its microphone ends,
and moves when another one is wanted.
The call, its voice session and its mute stay as they are.

- The new microphone opens before the old one is let go, so no word falls between them.
  One that will not open leaves the call on the microphone it has.
- A picked microphone that is not connected gives way to the computer's input, and takes the call again once it is back.
- With no microphone left the call goes on: its row says "No microphone, connect one", the chips say "No microphone", and it hears again once one is connected.
- Chromium lists no device for a moment while its sound service restarts, so an empty list alone never takes away a microphone that still runs.
- Unmuting a call without a microphone tries again,
  since one that another program held says nothing when it becomes free.

The pick is kept in `call-microphone.json` in this computer's app data and in no setting of the home's, since a device's id is made for this app on this computer.
`CallMicrophoneStore` (`src/main/callMicrophone.ts`) is that file's one writer and tells every page each pick (`inf:call:microphone`),
so a pick in the cards over other apps reaches a call the window holds.
A page reads the pick before it draws, so no call starts on another microphone.
A paired browser keeps its own pick (`src/web/standIns.ts`).
The list calls the computer's input by the name the browser ends its default entry with.
It never goes by the entry's group, since on Windows the inputs of one sound card can share one.
A page reads the computer's microphones for a list only while the call's row or the Settings row is on screen, and for a call as it starts and while it is on.
The row offers the choice only when there is more than one microphone, or when a picked one is not connected.
Words that stand in the row, such as Muted and its key, take their width first, and the list is cut before them.

Settings and the row list the microphones by name whether dictation is on or off:
the app's own page may always read their names, and opens one only as dictation, a call or a card allows (`configurePermissions`, `src/main/security/permissions.ts`).
Until the browser gives the names, a picked microphone keeps its own name and is never called not connected.

Dictation, a card's own microphone and a phone's call choose theirs apart from this.

`callMicrophone.test.ts` checks which microphone a call hears and what the list says,
`permissions.test.ts` that names are read while none may open,
`tests/browser/call-microphone-row.test.tsx` that the row's words show whole,
`tests/browser/call-microphone-reads.test.tsx` that no microphone is listed without a call,
`src/main/callMicrophone.test.ts` that the file keeps the pick,
`tests/e2e/live-voice-microphone.spec.ts` that a restart without the window's own storage keeps it,
and `callController.bounded.test.ts` checks over every order of up to nine events that a call on hears the computer's input or says it cannot.
