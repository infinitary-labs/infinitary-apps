/**
 * Whose sign-in each API call to the GitHub stand-in carried, one line
 * `METHOD /path as login`. Kept here and not on `GitHubStub`: that type is
 * read by every GitHub journey, and a change to it makes the type checker
 * revisit them all.
 */
const calls: string[] = [];

/** Called by the stand-in each time it starts, so a journey reads only its own run. */
export function forgetCallers(): void {
  calls.length = 0;
}

export function noteCaller(method: string, path: string, login: string): void {
  calls.push(`${method} ${path} as ${login}`);
}

export function callersOf(): string[] {
  return [...calls];
}
