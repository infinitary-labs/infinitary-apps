/**
 * Which workspace a Pi session belongs to, keyed by the Pi session id the
 * provider receives in its stream options. A Vibe session's ACP cwd must be
 * the task's workspace, not the provider's own default directory.
 */
const MAX_SESSIONS = 500;
const cwds = new Map<string, string>();

export function rememberVibeSessionCwd(sessionId: string, cwd: string): void {
  cwds.delete(sessionId);
  cwds.set(sessionId, cwd);
  if (cwds.size > MAX_SESSIONS) {
    const oldest = cwds.keys().next().value;
    if (oldest !== undefined) cwds.delete(oldest);
  }
}

export function vibeSessionCwd(sessionId: string | undefined): string | undefined {
  return sessionId ? cwds.get(sessionId) : undefined;
}

export function forgetVibeSessionCwd(sessionId: string): void {
  cwds.delete(sessionId);
}
