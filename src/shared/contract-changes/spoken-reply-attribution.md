# Spoken reply attribution

A message or first mate card reply may carry an ephemeral sender token, and its live input receipt echoes that token so only the sending window may speak the reply.
A freshly authored first mate reply may carry a live reply identity for deduplication and separate spoken words when the readable reply includes earlier updates. An optional `spokenStatus` on the first mate's idle state can carry a pending delivery status without changing the written line. Saved and replayed events do not use a reply identity for playback.
Older sides ignore the optional fields, keeping text and card actions without spoken playback.
