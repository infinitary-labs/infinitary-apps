The core adds the Advisor pick to the routing settings: `inf:settings:routing:get` and `inf:settings:routing:set` carry an optional `claudeAdvisor`, `"off"` or `"opus"`, and an older window that does not know it shows no Advisor row and leaves a saved pick as it is.
The placed spec gains an optional `advisor`: `"opus"` gives a Claude crewmate's session settings `advisorModel` "opus" there, unless the crewmate is on Opus or Fable.
A home sends `advisor` only to a computer whose hello lists the change; a Claude crewmate on an older computer opens with no advisor, as before.
