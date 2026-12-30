export class GitHubError extends Error {
  status: number;
  constructor(method: string, path: string, status: number);
}
export type GitHub = {
  repository: string;
  // oxlint-disable-next-line typescript/no-explicit-any -- GitHub's answers are its own JSON.
  get(path: string): Promise<any>;
  // oxlint-disable-next-line typescript/no-explicit-any -- GitHub's answers are its own JSON.
  find(path: string): Promise<any>;
  // oxlint-disable-next-line typescript/no-explicit-any -- GitHub's answers are its own JSON.
  all(path: string): Promise<any[]>;
  // oxlint-disable-next-line typescript/no-explicit-any -- GitHub's answers are its own JSON.
  send(method: string, path: string, body?: unknown): Promise<any>;
  readonly calls: number;
  // oxlint-disable-next-line typescript/no-explicit-any -- GitHub's answers are its own JSON.
  ask(text: string, options?: { retry?: boolean }): Promise<any>;
};
export function gitHub(options: { repository?: string; token?: string; fetchImpl?: typeof fetch }): GitHub;
/** The text of one file at `ref`, with its blob's id, or null where the version holds no such file. */
export function fileAt(gh: GitHub, path: string, ref: string): Promise<{ sha: string; text: string } | null>;
