# Subscriptions from the phone

A phone that controls the first mate connects, renews, renames, pauses and disconnects subscriptions with the iPhone's steps and rules (`docs/ios.md`, "Subscriptions from the phone").
They open from Home on a first mate with none, from Intelligence and from a card's Sign in.
The steps come from the same script as the Settings pages; the kit's `PhoneSubscriptions` runs it, and `SubscriptionSheet.kt` draws its step.
The owner confirms each connection, renewal and disconnection with the fingerprint, face or screen lock (`BiometricPrompt`), and a phone with no screen lock is refused and told to set one.
The screen lock covers the app, so a yes waits up to 10 seconds for the computer to be back in reach before the step says it is out of reach.
A provider's page opens in a Custom Tab, or in the phone's browser where none offers them, and the sheet reads its sign-in again by its id as the app comes back in front.
A typed code or key is never saved with the screen's state, so a rotation keeps the step and drops the words.
`PhoneSubscriptionsTest` holds what the app adds to the script,
and the `subscriptions` and `subscriptions-manage` journeys drive it against stand-in providers (`tests/helpers/phoneSignIns.ts`),
on a phone and the tablet.

## Code hosts

Signing in to and out of GitHub, GitHub Enterprise, GitLab and Bitbucket takes the same sheet and the iPhone's steps and rules (`docs/ios.md`, "Code hosts from the phone").
It opens from a card's Sign in, from Add on a card whose project needs it, and from Projects in Settings.
A typed key stays in the sheet until the owner's yes and is dropped on a no.
The `code-hosts` and `code-hosts-manage` journeys drive it against stand-in hosts (`tests/helpers/phoneCodeHosts.ts`).
