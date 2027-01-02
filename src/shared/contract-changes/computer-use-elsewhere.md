Adds the orders `inf:computer-use:policy` and `inf:computer-use:stop` (`src/shared/workComputerUse.ts`), which a home asks a computer that runs its work.
The first says whether the home's organization turned computer use off, each time that computer comes into reach and on each change; the second ends computer use for one task there.
An older computer has no computer use, so the home sends it neither and names it when asked to stop one.
A newer computer lets no task use an app until its home said the first order once, so under an older home it stays off.
