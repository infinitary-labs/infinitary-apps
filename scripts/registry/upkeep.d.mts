import type { GitHub } from "./github.mjs";

export function sweep(options: {
  gh: GitHub;
  day: string;
  agreed?: boolean;
  now?: number;
}): Promise<Record<string, string>[]>;
export function appeal(comment: { gh: GitHub; number: number; commenter: number; body: string }): Promise<boolean>;
