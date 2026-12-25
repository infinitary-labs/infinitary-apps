/** Throwaway switch: a trial edit draws only while the page names it in data-zz-trial, so one build shows both looks. */
export type Trial = "general" | "keyboard" | "themes" | "sharing" | "frame" | "runbooks" | "music";
export function trial(name: Trial): boolean {
  return (document.documentElement.dataset.zzTrial ?? "").split(" ").includes(name);
}
