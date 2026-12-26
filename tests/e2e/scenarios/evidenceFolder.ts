import { crewmateEvidenceNote } from "../../../src/core/pi/piResources";

const [lead = "", tail = ""] = crewmateEvidenceNote("\u0000").split("\u0000");
const pattern = (words: string) => words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const EVIDENCE = new RegExp(`${pattern(lead)}(\\/[^\\n"\\\\]+?)${pattern(tail.slice(0, 15))}`);

/** The evidence folder a scripted crewmate's own instructions name, where a run's proof is kept. */
export function evidenceFolder(body: string): string {
  const folder = JSON.stringify(body).match(EVIDENCE)?.[1];
  if (!folder) throw new Error("The scripted crewmate needs its evidence folder.");
  return folder;
}
