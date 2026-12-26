Adds an optional `stamp` field to `PlacedState` carrying the session's contract version and prompt, instructions, and tool SHA-256 digests so the home can publish them in `v_sessions_v1`.
An older computer that runs work omits `stamp`, and the home leaves that session's digest columns null in `v_sessions_v1`.
An older home ignores `stamp` when reading `PlacedState`.
