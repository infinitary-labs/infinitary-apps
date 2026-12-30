export type GitHubReader = {
  readonly calls: number;
  // oxlint-disable-next-line typescript/no-explicit-any -- GitHub's answers are its own JSON.
  read(path: string): Promise<any>;
  // oxlint-disable-next-line typescript/no-explicit-any -- GitHub's answers are its own JSON.
  readAll(path: string, options?: { key?: string; maxPages?: number }): Promise<any[]>;
};
export function gitHubReader(options: { repository?: string; token?: string; fetchImpl?: typeof fetch }): GitHubReader;
export function apiHeaders(token?: string): Record<string, string>;
