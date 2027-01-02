# A held batch's repair hears when the batch's checks end

A held batch sat ready for about 50 minutes: its first failed check had held it, and the later failures, a passed rerun and the end of its checks only updated the record, while its repair's own approved fix waited in line behind it.
The Firstmate's prompt and tools are unchanged.
A crewmate hears more: the new crewmate `batch-checks-ended` wake goes once, when the last check at a held batch's version or at its early run's commit has ended, to the batch's repair, a batch of one's own crewmate and that run's fix; it names every failed check with the checks like it in name, which may or may not have run its tests again, the cancelled ones and those that passed when run again.
Its one home is that wake.
A `run-watch` wake for a passed run says so to a crewmate whose task repairs a held batch, and reaches it while its own approved change waits.
The `batch-repair` skill says the app wakes the repair when those checks end.
The Firstmate's `batch-stalled` wake keeps its words and now also goes when the repair waits only for its own change's place in the batch line.
The fixed context does not grow.
