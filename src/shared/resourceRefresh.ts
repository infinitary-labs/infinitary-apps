/**
 * Subscribers renew demand, not sampling: only the core owns the shared loop.
 * It stands apart from `resources.ts`, which imports the whole message
 * catalog: the process task commands run in reads it without one
 * (docs/axi-commands/kept-process.md).
 */
export const RESOURCE_REFRESH_MS = 2_000;
