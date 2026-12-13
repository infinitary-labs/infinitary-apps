import { randomBytes } from "node:crypto";
import type { CardFile } from "@shared/cardFiles";
import { TASK_ATTACHMENTS_MAX, type TaskAttachment } from "@shared/taskAttachments";
import { viewableKindOf } from "@shared/viewableFiles";

export type OfferedTaskAttachment = {
  cardId: string;
  lifecycleId: string;
  offerId: string;
  file: CardFile;
  task: TaskAttachment["task"];
  at: number;
  availability: TaskAttachment["availability"];
};

type Reference = Omit<OfferedTaskAttachment, "at" | "availability">;

function keyOf(item: Reference): string {
  return JSON.stringify([item.cardId, item.lifecycleId, item.offerId, item.file.id]);
}

export function safeTaskAttachmentLabel(name: string): string {
  const last = name.split(/[\\/]/).at(-1) ?? "";
  let label = "";
  for (const character of last) {
    const code = character.codePointAt(0) ?? 0;
    if (
      code < 32 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x061c ||
      code === 0x200e ||
      code === 0x200f ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x206f)
    )
      continue;
    if (label.length + character.length > 160) break;
    label += character;
  }
  return label.trim();
}

function sameFile(a: CardFile, b: CardFile): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.bytes === b.bytes &&
    a.sha256 === b.sha256 &&
    a.path === b.path &&
    a.computer === b.computer
  );
}

export class TaskAttachments {
  private references = new Map<string, Reference>();
  private ids = new Map<string, string>();

  constructor(
    private readonly lookup: (reference: Reference) => Promise<OfferedTaskAttachment | undefined>,
    private readonly mint: () => string = () => randomBytes(16).toString("hex"),
  ) {}

  feed(items: readonly OfferedTaskAttachment[]): TaskAttachment[] {
    const ordered = [...items].sort((a, b) => b.at - a.at || keyOf(a).localeCompare(keyOf(b)));
    const references = new Map<string, Reference>();
    const ids = new Map<string, string>();
    const result: TaskAttachment[] = [];
    for (const item of ordered) {
      const key = keyOf(item);
      const label = safeTaskAttachmentLabel(item.file.name);
      if (!label || ids.has(key)) continue;
      let id = this.ids.get(key);
      if (!id || references.has(id)) {
        do id = this.mint();
        while (references.has(id));
      }
      const reference: Reference = {
        cardId: item.cardId,
        lifecycleId: item.lifecycleId,
        offerId: item.offerId,
        file: { ...item.file },
        task: { ...item.task },
      };
      references.set(id, reference);
      ids.set(key, id);
      result.push({
        id,
        label,
        task: { ...item.task },
        at: item.at,
        availability: item.availability,
        viewability:
          item.file.kind === undefined
            ? "unknown"
            : viewableKindOf(item.file)
              ? "viewable"
              : "unsupported",
      });
      if (result.length === TASK_ATTACHMENTS_MAX) break;
    }
    this.references = references;
    this.ids = ids;
    return result;
  }

  async resolve(id: string): Promise<OfferedTaskAttachment | undefined> {
    const reference = this.references.get(id);
    if (!reference) return undefined;
    const current = await this.lookup(reference);
    if (
      !current ||
      current.availability === "unavailable" ||
      keyOf(current) !== keyOf(reference) ||
      current.task.id !== reference.task.id ||
      !sameFile(current.file, reference.file) ||
      this.references.get(id) !== reference
    )
      return undefined;
    return current;
  }
}
