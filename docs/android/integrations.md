# Integrations from the phone

Settings → Integrations connects, signs in again to and disconnects the computer's other services and MCP servers with the iPhone's steps and rules (`docs/integrations.md`, "From a phone").
The kit's `PhoneConnections` runs the shared script, and `IntegrationsPage.kt` draws its rows and steps.
The owner confirms each connection, renewal and disconnection with the fingerprint, face or screen lock (`BiometricPrompt`), and a phone with no screen lock is refused and told to set one.
A service's page opens in a Custom Tab,
or in the phone's browser where none offers them,
and the phone's own listener catches its return (`PhoneSignInReturnListener`),
as Google's does;
where it cannot listen,
the step asks for the address the browser ended on.
Whether the computer can keep a sign-in is read as Settings opens and again on each change to its Secrets, so a keyring set up in Secrets approvals readies the rows with Settings left open.
The Settings sheet stands at its full height on this page, since the list arrives after Google's row and would otherwise move it.
The connection is kept while a sign-in waits, since the browser sends the app away (`holdWhileAway`), and Google's sign-in and another's each hold it for themselves.
A typed secret is never saved with the screen's state, so a rotation keeps the step and drops it.
`PhoneConnectionsTest` holds what the app adds to the script,
and the `integrations` and `integrations-manage` journeys drive it against stand-in services (`tests/helpers/phoneIntegrations.ts`),
on a phone and the tablet.
