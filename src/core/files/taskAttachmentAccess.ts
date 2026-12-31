import type { CardFilePiece } from "@shared/cardFiles";
import type { TaskAttachment } from "@shared/taskAttachments";
import type { CardFileReads } from "./cardFileReads";
import type { TaskAttachmentOffers } from "./taskAttachmentOffers";
import { TaskAttachments } from "./taskAttachments";

export class TaskAttachmentAccess {
  private readonly references: TaskAttachments;

  constructor(
    private readonly offers: TaskAttachmentOffers,
    private readonly files: CardFileReads,
  ) {
    this.references = new TaskAttachments((reference) => this.offers.lookup(reference));
  }

  async feed(): Promise<TaskAttachment[]> {
    return this.references.feed(await this.offers.list());
  }

  async check(id: string): Promise<boolean> {
    return (await this.references.resolve(id)) !== undefined;
  }

  async piece(id: string, offset: number): Promise<CardFilePiece> {
    const offered = await this.references.resolve(id);
    if (!offered) throw new Error("The attachment is no longer available.");
    return this.files.offeredPiece(offered.cardId, offered.file, offset);
  }
}
