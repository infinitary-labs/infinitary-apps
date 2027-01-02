# The heavy-run wrapper's own tests

`src/core/placed/loadWrapper.integration.test.ts` runs the real wrapper and native supervisor behind a stand-in launcher, with no task channel, in a budget of 35 s a case.
Its cases are 400 quick runs,
a stopped wrapper,
a wrapper paused just after a signal interrupts its wait,
on Linux up to 40 runs for each of three signals sent by a real `pkill` while busy programs hold the wrapper's processor,
a `SIGINT` arriving while the native supervisor starts slowly before calling `setsid`,
and four controlling-PTY cases covering foreground `TOSTOP`,
a background process group,
piped standard input with PTY output,
and a child in a sub-group whose wrapper ignores `SIGTTOU`.
It stays on the Mac lane's list because macOS exercises the native supervisor's `setsid` session isolation,
controlling-PTY signaling,
and startup interrupt handling directly,
while the 400 runs still guard descriptor and error-output cleanliness across rapid launches.
