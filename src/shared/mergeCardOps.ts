import type { CardAction } from "./cards";

type MergeCardOp = { kind: "defer" } | { kind: "confirm" | "cancel"; binding: string };
const PREFIX = "merge-card:";

export function mergeCardEffect(op: MergeCardOp): NonNullable<CardAction["effect"]> {
  return { kind: "host", op: "keep-delivery", arg: PREFIX + JSON.stringify(op) };
}

export function readMergeCardOp(effect: CardAction["effect"]): MergeCardOp | undefined {
  if (effect?.kind !== "host" || effect.op !== "keep-delivery" || !effect.arg?.startsWith(PREFIX))
    return undefined;
  try {
    const value: unknown = JSON.parse(effect.arg.slice(PREFIX.length));
    if (!value || typeof value !== "object") return undefined;
    const op = value as { kind?: unknown; binding?: unknown };
    if (op.kind === "defer") return { kind: "defer" };
    if ((op.kind === "confirm" || op.kind === "cancel") && typeof op.binding === "string")
      return { kind: op.kind, binding: op.binding };
  } catch {
    return undefined;
  }
  return undefined;
}
