The core adds the Advisor pick to the routing settings: `inf:settings:routing:get` and `inf:settings:routing:set` carry an optional `claudeAdvisor`, `"off"` or `"opus"`, and a save may leave out `pins` to change only the pick, keeping the pins and saved pins as they are.
A window shows the Advisor row only once its home lists the change (`thisMac.claudeAdvisor`), since an older home drops the pick and refuses a save without pins.
The placed spec gains an optional `advisor`: `"opus"` gives a Claude crewmate's session settings `advisorModel` "opus" there, unless the crewmate is on Opus or Fable.
A home sends `advisor` only to a computer whose hello lists the change; a Claude crewmate on an older computer opens with no advisor, as before.
