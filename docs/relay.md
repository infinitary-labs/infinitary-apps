# The relay

How a paired device reaches the first mate's computer from any network with nothing opened on that computer: through a relay its person runs on a server of their own.
The computer dials out to the relay and keeps that connection, so it works behind any router or firewall.
A device that reaches none of the computer's own addresses dials the relay, which asks the computer for a fresh connection and joins the two.
From then on the relay copies bytes: the device's own TLS 1.3 with the computer, both keys pinned (`docs/devices.md`, "Keys").
It never finishes that TLS and holds no key, so it carries only ciphertext.

It is off until the captain names a relay in Settings → Devices, and it changes nothing about joining.
A device joins with a link or a code where the computer listens (`docs/devices.md`, "Joining"), never through the relay, and hears the relay in the computer's welcome.
The relay is one more way to the same computer, after every address a device has, never a second first mate or a copy of anything.

## The wire

Before the relay joins two sockets, each side says one line of ASCII ending in a newline, at most 1,024 bytes, within 10 seconds (`src/core/connection/relayWire.ts`).

| Who | Says | The answer |
| --- | --- | --- |
| The computer, on its own connection | `INFINITARY-RELAY 1 HOME <pin>` | `CHALLENGE <nonce>`, or `NO <word>` |
| The computer | `PROOF <key> <signature>` | `READY`, or `NO <word>` |
| The relay, on the computer's connection, once per device | `OPEN <id>` | The computer opens one more connection saying `INFINITARY-RELAY 1 ACCEPT <id>` |
| A device | `INFINITARY-RELAY 1 DIAL <pin>` | `OK` once joined, or `NO <word>` |
| The computer, every 30 seconds | `PING` | `PONG` |

- **The pin** is the computer's pin, SHA-256 of its key's SubjectPublicKeyInfo in base64url: the one each device's grant pins and a link's `key` carries.
- **The proof** is the computer's public key, DER in base64url, and its ECDSA P-256 signature with SHA-256 over `INFINITARY-RELAY 1 home-proof <pin> <nonce>`.
  The relay checks that the key hashes to the pin and that the signature verifies, so only the holder of the key devices pin registers under its pin, and a signature is good for that relay's one challenge alone.
- **The id** is 16 random bytes the relay makes for each waiting device and says only on the computer's own connection.
- **After `OK`** the relay copies bytes both ways and reads none of them.
  The device's next bytes are its TLS ClientHello, which names no host.
- **A refusal** is one word: `malformed` (a line the relay cannot read), `away` (no computer under that pin now), `busy` (a limit below), `unproven` (the proof failed), `not-allowed` (the relay's person lets other computers alone use it) or `late` (the computer did not open the device's connection within 10 seconds).

## The computer's side

The connection keeps the way out (`relayRoute`, `src/core/connection/relayRoute.ts`, over `startRelayLink`, `src/core/connection/relayLink.ts`) while it listens for devices - something paired or a link open (`docs/connection.md`, "When and where it listens") - and pairing names a relay.
With nothing paired there is nothing to reach, so no way out is kept and Settings says the relay waits.
An organization's policy that leaves no kind of connection open over the network (`docs/managed-policy.md`, "Remote access by kind") keeps no way out either: a relayed device always arrives from another computer, so it is admitted, and its connection held to the policy, as one over the network (`socketRoute`), whatever address the relay itself has.
Letting the way out go, when the relay is turned off or the policy closes the network, cuts every socket the relay joined, welcomed or not.
It proves the key devices are shown now, and makes the way out again under a new key when the key changes (`identityTag`, `docs/reset.md`).

- **Each device the relay announces** gets one more connection to the relay, handed to the TLS listener that shows this computer's own key, exactly as a socket dialed directly reaches it: TLS 1.3, both certificates, no session resumed, and the same admission (`docs/connection.md`, "Who gets in").
- **A link is never used through the relay**: `/pair` on a relayed socket is 404, a link's code sent to `/firstmate` there is refused `unknown` and never checked, and the link stays open.
  `/connection`, `/firstmate` and `/infinitary-source` are admitted by the device's key there as anywhere.
- **Where the device came from.**
  The relayed socket's own addresses are the relay's and this computer's way out, never the device's, so pairing notes neither where it dialed (`reached.json`) nor where it dialed from (`admit` with `relayed`), and the reset farewells learn no address from it (`bindConnectionListener` with `relayed`), though a refusal it carries still counts toward a reset computer's tells (`docs/reset.md`).
  Pairing keeps in memory which devices' newest connection in this run came through the relay (`throughRelay` on the list).
  The phone catch-up log names the route `relay` (`docs/connection.md`, "The catch-up log").
- **Trying again.**
  A dropped way out, or a relay that does not answer, is tried again after 1, 2, 5, 10 and 30 seconds, then every minute; a refusal waits a minute.
  The computer pings every 30 seconds, and lets go of a way out that has said nothing for two pings.
- **Where it stands**, as Settings reads it: `idle` while no way out is kept, `connecting`, `ready`, `unreachable` and `refused` with the relay's word (`deviceRelaySchema`, `src/shared/homeAddresses.ts`).
- **Telling devices.**
  The welcome names the relay while a way out is kept (`relay`), and a change of relay goes to every connected device on `inf:home:routes`.

## On a device

A device keeps the relay its computer's newest welcome or routes push named (`HomeLink.followRoutes`, `src/core/devices/homeLink.ts`), and none once they name none.
It keeps it beside its grant in `home-relay.json`, `{ "version": 1, "deviceId", "relay" }`, never in `home.json`, so a version that knows no relay still reads its grant (`JoinedHome`, `src/core/devices/joinedHome.ts`).
A device on the computer's own SSH connection keeps none, since it dials only that route.

Each dial tries the relay last (`dialHome`, `src/core/devices/dial.ts`): after the address that answered last, every address it keeps and every address announcing Infinitary on the local network (`docs/devices.md`, "Finding the home again").
So on the computer's network it never goes the long way round.
The dial to the relay names the pin, waits for `OK` and then makes the same pinned TLS as at an address (`pinnedSocket` with `{ relay }`): the computer's pin is checked before a byte of a request is written, and a relay that joins the device to any other computer is refused with `HomeKeyMismatchError`.
On macOS the dial goes through the system's own nc like any dial to an address (`docs/devices.md`, "Through macOS's own nc").
The grant's `at` stays the address that answered last; a device never takes the relay for the computer's address, and a connection through the relay names no address the computer answered at (`HomeLink.reachedAddress`), so nothing is given to the computer as reached and no address of the grant's is passed over for another computer that answered; a second computer with the same home number heard through the relay is told to the one the device follows with the relay beside the addresses it offers (`relay` on `inf:standby:other-home`), so that computer matches none of its own copies by those addresses and, if the captain keeps the other, steps down to it with the relay in its grant (`docs/devices.md`, "Two homes with one number").
A computer that runs work asks for its update and the computer's source (`fetchFromHome`) at its grant's own address, then through the relay, unless its grant is reached another way (`via`) or that address answers with another key.
A device from before this change, whose hello does not list `home-relay`, is never told the relay in a welcome or a routes push, and dials only its addresses.

## Running a relay

```
node scripts/relay.ts [--port 47624] [--host 0.0.0.0] [--allow <pin>]... [--allow-file <file>]
```

It needs Node 24 or later and nothing else: it imports only Node's own modules, so `scripts/relay.ts`, `src/core/connection/relayServer.ts` and `src/core/connection/relayWire.ts` are all it needs (`startRelay`).
Its port must be reachable from the first mate's computer and from the devices.
It keeps nothing on disk, and logs one line when a computer comes or goes and when a joined connection ends, with how long it lasted and how many bytes went each way, never an address or a byte of what was carried.

## Who may use a relay

- **A computer registers only by proving its key** (above, "The wire"): the relay knows no account, and a computer that names another's pin is refused `unproven`.
  A newer proof under the same pin takes the place of an older connection that may be gone without saying so, as after the computer's network moved, and is asked for every device still waiting on the older one, within the wait each already has.
- **Its person may name the only computers that use it**, by pin, with `--allow` or `--allow-file`; without either, any computer that proves its key may.
  An `--allow-file` that names no pin, even beside `--allow`, stops the relay before it listens, rather than letting every computer in.
  A computer's pin is the `key` part of a link it makes.
- **Limits**: 1,000 computers at once; 8,192 sockets at once and 96 from one address, refused and closed at once past either; 16 devices waiting for one computer; 64 devices, waiting or joined, through one computer, and 8 of them from one address, since a computer's pin is no secret (`RELAY_LIMITS`).
  A device joined through a computer holds its place until it closes, even when the computer's own connection goes and it registers again.
  The limits from one address count an IPv6 address by its /64, which one host commonly holds whole, and need each peer's own address: behind a proxy or NAT that hides it, every device it carries counts as one address.
- **A device is not checked by the relay**: anyone may ask to be joined to a registered computer, and the computer refuses a key that is not on its list with 401 on the upgrade, after the TLS, as on its own network.

## What the relay sees

The address each computer and device connects from, the computer's pin, when each connection opens and closes, and how many bytes go each way.
It never sees a request, a push, a word, a card or a file, either side's private key, or either certificate, which TLS 1.3 encrypts.
The lines before the join are not encrypted: anyone between a device and the relay sees which pin it dials, as anyone on the same network sees which address a device dials.
A pin is no secret; every link carries it.

## Settings -> Devices

**Over the internet**, under how other devices find this computer, reads off with **Use a relay** until a relay is set (design skill `components/devices/DevicesTab`, "Over the internet").
Use a relay asks for the relay's address in place; **Turn on** sets it, and **Turn off** lets it go, or says on the row that this computer did not take it.
The row shows too where this computer has no address of its own on a network, and an answer that arrives after a newer push draws nothing over it.
The row then names the relay in mono, says where the way out stands, and counts the devices whose newest connection came through it, and each such device's line says it was reached through the relay.
The request is `inf:devices:relay:set` (`reach: "views"`), and pairing writes the relay to `devices/relay.json`, `{ "version": 1, "at": "host:port" }`, or `at: null` once turned off (`PairingRelay`, `src/core/devices/pairingRelay.ts`).
The catalog line `device-relay` is the captain's own (tier `hands`): the first mate offers the setting and never chooses a relay.
A view from before this change is never sent `relay` or `throughRelay` (`home-relay`, `src/shared/contract-changes/home-relay.md`).

## Not yet

- The iPhone and iPad app does not dial the relay: its own dial is Swift (`docs/ios.md`).
- Joining from away: a link carries no relay, so a device joins where the computer listens.
- The relay's own leg is plain TCP; a relay run by Infinitary Labs does not exist.

## Tests

- `src/core/connection/relayServer.test.ts`: the relay alone, against sockets on loopback: a computer registers only with its own key's proof and an impostor under its pin is refused, the allow list, a device joined to the connection its computer opens with bytes copied both ways unread, `away`, `late`, `malformed`, `busy` per computer, per address, per address through one computer and from everywhere, waiting devices counted in a computer's joined places, no more computers than the limit however many prove at once, a ping sent with the proof answered, a newer proof taking an older connection's place, giving back the places its devices held, a device that left while waiting included, and asked for a device still waiting, a computer's joined places kept counted after its connection goes and it registers again, a line longer than the wire allows letting the computer go, and IPv4 counted as it is and IPv6 by its /64 however it is written.
- `src/core/connection/relayLink.test.ts`: the computer's side of the way out, against a stand-in relay: a burst of announcements longer than 4 KiB read whole, one connection opened for each, and a line longer than the wire allows, finished or not, closing the link.
- `src/core/connection/relayProgram.integration.test.ts`: the relay program refusing an allow file that names no computer, its path empty or beside `--allow`.
- `src/core/connection/connection.relay.test.ts`: the real pairing and connection with a relay on loopback: the way out kept only while a relay is set and something is paired, found again after the relay comes back and let go when turned off; a computer none of whose addresses answers controlling the first mate through the relay while the relay copies only TLS records; a key the computer does not hold refused with 401, a link refused through the relay and still open, and a relay that joins the device to another computer refused by the pin; every connected device told when the relay changes; a computer that runs work sent its update through the relay, and an address that answers with another key sending none through it; a dial through the relay ended by its stop and not its wait, and its TLS given only the wait the relay's answer left; Settings told at once when a device's newest request came through the relay, and when it no longer did; nothing of a device learned from a socket the relay joined; and under the remote access policy, no way out while the network is closed, a relayed device admitted only as one over the network, and every relayed socket cut once the policy closes the network.
- `src/core/devices/homeRelay.test.ts`: a device keeps the relay its welcome names beside its grant, and lets it go when the computer keeps none, when the work's home moves to this computer or when this computer's own first mate takes the work over; a connection through the relay names no address the computer answered at.
- `src/core/devices/homeLink.test.ts`: a second home heard through the relay told to the followed home with that relay beside the addresses it offers, and to a home from before the change without it.
- `src/core/standby/stepDown.test.ts`: a second home reported through the relay matching no copy by an address it offers, the hold kept while that copy answers, and keeping it stepping down to it with the relay in the grant.
- `src/core/devices/pairing.test.ts`: a computer's next connection through the relay letting go of the address it upgraded from.
- `src/core/helper/helper.test.ts`: a computer that runs work forgets a saved relay from its next run when its home is on this computer.
- `src/core/connection/relayCompatibility.test.ts`: a view from before the change is never sent `relay` or `throughRelay`, in an answer, a push, a welcome or a routes push.
- `tests/browser/devices-tab-relay.test.tsx`: Over the internet turned on, followed and turned off from the keyboard, Escape from any control in the question, and the focus kept on the row.
- `tests/browser/devices-tab-relay-answers.test.tsx`: the row offered with no address on a network, an answer, the first one too, that never draws over a newer push, a question open while the network comes keeping what was typed and the focus, a Turn off or Turn on not taken said with the focus back where it was asked, the focus kept on the row's button through a push, Escape while Turn on waits putting the focus on the row's button at once, Use a relay or, after a push drew the relay on, Turn off, with the answer after it leaving the focus where the person went, and that answer leaving a question opened since as it is.
