# Offer private sites for proxy answers

A public website can need the same Allow card as a private site when a proxy app supplies a stand-in address.
The `private-site-allow` line in `src/shared/actions.ts` owns when to offer access, and `private-site-remove` in `src/shared/settingsActs.ts` owns what removal withdraws.
Both are read through `app_state` under Integrations, so the fixed context does not grow.

- Kept: offer a site named by the captain or a crewmate for all computers, with only the captain's Allow click adding it. Offer it when the browser needs the private or stand-in answer, not for a working public https answer.
- Kept: pass a name or suffix, never an address. Any page may reach the site over https or http, and a card's plain http link opens too.
- Kept: remove an entry in the captain's own words. Dropped: removing an entry blocks the whole site. Public https and other matching entries remain available.
- Dropped: the promise that a local program stays out of reach. The guard still refuses direct connections to loopback, link-local and cloud metadata addresses, but a proxy can connect to a local program after the guard checks the stand-in address.
