import type { PanelProps } from "@infinitary/contracts";
import { CardRows } from "./rows";

/** The card-history fixture's rail page: every card it found, each opening on a click. */
export default function Panel({ reads, point }: PanelProps) {
  return <CardRows reads={reads} point={point} />;
}
