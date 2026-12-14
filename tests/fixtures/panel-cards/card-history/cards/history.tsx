import type { PanelProps } from "@infinitary/contracts";
import { CardRows } from "../rows";

/** The card-history fixture's All cards card: the same rows, on the stack. */
export default function History({ reads, point }: PanelProps) {
  return <CardRows reads={reads} point={point} />;
}
