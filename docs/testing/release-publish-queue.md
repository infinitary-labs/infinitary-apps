# The final copy check's queue

A publishing release's `publish` job in `release.yml`,
its final copy check,
asks for the `release_publish` kind of `MAC_QUEUES`,
then `release_light`,
then `light`,
then the `mini-mac-virtual` label.
A dry run starts at `light`.

`release_publish` names `mini-mac-release-publish`,
which the placement service serves from the Mac mini's virtual Mac and each compute Mac's.
The job downloads every published Mac zip and disk image,
so its queue starts it only on a Mac with the disk those copies fill free.
It ranks right after `release_light`,
so a check that waits for disk never holds the room another light release job needs.

A Mac whose free disk the service cannot read starts no job until a reading succeeds.
Taking `release_publish` out of `MAC_QUEUES` sends the job back to `release_light`,
which asks for no disk of its own.
`tests/release-workflows-runners.test.ts` ("the final copy check's queue") evaluates every set of those kinds, in a publishing release and a dry run.

## The hosted check beside it

The job gates only the Mac zips and disk images.
The `other_copies` job,
on GitHub's hosted `ubuntu-24.04`,
starts with it and checks every other copy (`docs/alpha.md`, "The signed channel workflow").
The publication job does not list it in `needs`,
which would start the Mac's check only after the hosted one:
it reads the run every ten seconds for the `other-copies-<attempt>` artifact that job keeps last,
takes only one made since that job last started,
and holds its Mac while it waits.
Nothing switches without that artifact,
nor when it and the Mac's own list together leave out a copy.
Rerunning only the publication job reads the list the hosted check already kept,
for the seven days GitHub keeps it.

`tests/release-workflows-final-check.test.ts` ("the final check's fetch-back") drives both machines' steps against a stand-in server,
and `tests/release-zip.test.ts` drives the wait.
