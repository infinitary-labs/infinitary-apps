Adds Hide task browsers in Settings: `inf:settings:hidden-browsers:get` reads whether task browsers in Chrome and Edge start with no window, and `inf:settings:hidden-browsers:set` changes it.
The answer of `inf:work:browser-policy` gains the optional field `hidden`, the home's setting, which a computer that runs work saves with that answer, so it stands while the home is out of reach.
A home without the field reads as off, so its task browsers keep their window.
An older computer ignores the field and keeps its task browsers' windows until it updates; an older window, which lacks the two requests, shows no switch.
