/**
 * This computer, as it names itself: mid-sentence and leading one
 * (`deviceNames.ts`, the one owner of what a device is called). It stands
 * apart from that file, which imports the whole message catalog: the process
 * task commands run in reads it without one (docs/axi-commands/kept-process.md).
 */
// i18n-exempt: English sentences' own name for it; words in the person's language read `hereWords`
export const HERE = {
  this: "this computer",
  This: "This computer",
} as const;
