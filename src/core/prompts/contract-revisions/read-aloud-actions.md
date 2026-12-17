# Read aloud actions

The native card reader (the captain's "great, lets get this built") adds a window setting, Read cards aloud, with a speed, and the captain's recorded choice on the review was to let the first mate turn the switch on or off and set the speed.
Two new actions join the names `app_change` takes (`stringEnum(ACTION_NAMES)`): `read-aloud` (on or off) and `read-speed` (0.75 to 2, where 1 is normal).
Their descriptions are read through the catalog `app_state` serves, so each rule's one home is its action's description: a computer with no voice of its own cannot read aloud, and the voice is chosen only in the reading pill and Settings, never by the first mate.
Both are window settings, so they keep to the window the captain means.
The fixed context grows by the two names only, a few tokens.
