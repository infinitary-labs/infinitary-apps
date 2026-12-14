# Spoken reply attribution

A message or first mate card reply may carry an ephemeral sender token, and its live input receipt echoes that token so only the sending window may speak the reply.
A freshly authored first mate reply may carry a live reply identity for deduplication, which saved and replayed events do not use for playback.
Older sides ignore the optional fields and keep text and card actions without spoken playback.
