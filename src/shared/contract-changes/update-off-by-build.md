The update status gains an optional `off` field, true on a build made to take no update from the public release feed.
A build with the field never checks, downloads or installs an update, and leaves the other update fields empty.
An older side ignores the field, so it shows such a build as up to date with no notice.
