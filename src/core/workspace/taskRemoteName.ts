/** Only app-owned task branches get a saved native remote; no repository format changes. */
export const taskRemoteName = (branch: string): string => `infinitary-${branch}`;
