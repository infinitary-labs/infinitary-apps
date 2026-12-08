import type { CutOff } from "@shared/authFailure";
import type { OfferedModel } from "../acp/acpReading";
import type { ServedModels } from "../models/servedModels";
import type { AccountVault } from "../pi/accountVault";
import type { SessionFactory } from "../session/session";
import { CursorAgentAuthBackend, type GrokProgram } from "./cursorAgentAuth";
import { CursorAgentOffers } from "./cursorAgentModels";
import type { CursorAgentSessionDeps } from "./cursorAgentSession";
import { createCursorAgentSessionFactory } from "./session";

/**
 * This computer's Cursor plan through the installed Grok Build
 * (docs/cursor-agent-client.md): the program signs in and holds the sign-in
 * in each account's own folder (`backend`), and its sessions name the
 * models it offers (`offers`, kept for the served list). `connect` hands it
 * the vault once it exists, which names each account's folder and hears a
 * session that found the program signed out.
 */
export class CursorAgentHome {
  readonly offers = new CursorAgentOffers();
  readonly backend: CursorAgentAuthBackend;
  private vault: Pick<AccountVault, "binding"> | undefined;
  private noteCutOff: ((accountId: string, cutOff: CutOff) => void) | undefined;

  /** Stand-ins for the program a test plays, and the home its instructions read. */
  constructor(
    private readonly standIns: {
      program?: GrokProgram;
      home?: CursorAgentSessionDeps["home"];
      isolationWaitMs?: number;
      loginTimeoutMs?: number;
    } = {},
  ) {
    this.backend = new CursorAgentAuthBackend({
      ...(standIns.program ? { program: standIns.program } : {}),
      ...(standIns.loginTimeoutMs !== undefined ? { loginTimeoutMs: standIns.loginTimeoutMs } : {}),
    });
  }

  connect(
    vault: Pick<AccountVault, "binding">,
    noteCutOff: (accountId: string, cutOff: CutOff) => void,
  ): void {
    this.vault = vault;
    this.noteCutOff = noteCutOff;
  }

  /** The crewmates' session factory: a changed offer re-reads that account's list. */
  sessions(clientVersion: string, served: Pick<ServedModels, "refresh">): SessionFactory {
    return createCursorAgentSessionFactory({
      clientVersion,
      accountHome: (accountId) => this.homeOf(accountId),
      ...(this.standIns.program ? { program: this.standIns.program } : {}),
      ...(this.standIns.home ? { home: this.standIns.home } : {}),
      ...(this.standIns.isolationWaitMs !== undefined
        ? { isolationWaitMs: this.standIns.isolationWaitMs }
        : {}),
      log: (line) => console.warn(`[cursor-agent-session] ${line}`),
      onOffered: (accountId: string, models: readonly OfferedModel[]) => {
        if (this.offers.note(accountId, models)) void served.refresh(accountId);
      },
      onCutOff: (accountId, cutOff) => this.noteCutOff?.(accountId, cutOff),
    });
  }

  private homeOf(accountId: string): string | undefined {
    try {
      const binding = this.vault?.binding(accountId);
      return binding?.via === "cursor-agent-folder" ? binding.home : undefined;
    } catch {
      return undefined;
    }
  }
}
