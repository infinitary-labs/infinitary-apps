import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { hostEnv } from "../hostEnv";
import { isSignedOut, runVibeLogin } from "./account";
import { createVibeRuntime } from "./provider";
import { clearVibeModelsCache, discoverVibeModels } from "./provider-models";
import { VibeSessionPool } from "./provider-session";
import { ensureVibeHome, VIBE_HOME_DIR } from "./vibeAccountBackend";

/**
 * Intent: INA-3 asks for the opt-in live check on the installed `vibe-acp`
 * 3.2.9 using the person's own sign-in and allowance: model discovery with no
 * prompt, then two parallel crewmate sessions on one account sharing its
 * account's Vibe home.
 *
 * OPT-IN ONLY (`INFINITARY_VIBE_LIVE=1`), never in CI: it uses the account's
 * real sign-in and spends up to two turns of the person's Vibe allowance, so a
 * crewmate asks the person first. `INFINITARY_VIBE_LIVE_ACCOUNT_DIR` names the
 * account folder that holds `vibe/`; `INFINITARY_VIBE_LIVE_SIGN_IN=1` runs the
 * browser sign-in into that account and writes its URL to
 * `INFINITARY_VIBE_LIVE_URL_FILE` for the person to complete.
 */

const LIVE = process.env.INFINITARY_VIBE_LIVE === "1";
const ACCOUNT_DIR = process.env.INFINITARY_VIBE_LIVE_ACCOUNT_DIR;
const SIGN_IN = process.env.INFINITARY_VIBE_LIVE_SIGN_IN === "1";
const URL_FILE = process.env.INFINITARY_VIBE_LIVE_URL_FILE;

vi.setConfig({ testTimeout: 30 * 60 * 1000 });

describe.runIf(LIVE)("Mistral Vibe on this computer's own sign-in", () => {
  it("discovers models and runs two parallel crewmate sessions on one account", async () => {
    expect(
      ACCOUNT_DIR,
      "set INFINITARY_VIBE_LIVE_ACCOUNT_DIR to the account folder that holds vibe/",
    ).toBeTruthy();
    const accountDir = ACCOUNT_DIR as string;
    const home = await ensureVibeHome(accountDir);
    expect(home).toBe(join(accountDir, VIBE_HOME_DIR));
    const scratch = scratchDir("infinitary-vibe-live-");
    try {
      const env = { ...hostEnv(), VIBE_HOME: home };
      if (SIGN_IN) {
        const result = await runVibeLogin({
          cwd: accountDir,
          env,
          clientName: "infinitary-live-check",
          timeoutMs: 25 * 60_000,
          onSignInUrl: (prompt) => {
            if (URL_FILE) writeFileSync(URL_FILE, prompt.signInUrl, { mode: 0o600 });
          },
        });
        expect(result.method).toMatch(/^browser-auth/);
        expect(isSignedOut(result.attestation)).toBe(false);
      }
      expect(existsSync(home)).toBe(true);
      clearVibeModelsCache();
      const models = await discoverVibeModels({ cwd: scratch, env, fresh: true });
      expect(models.length).toBeGreaterThan(0);
      const model = models[0];
      if (!model) throw new Error("vibe-acp offered no model");
      console.log(
        `[vibe-live] model ${model.provider}/${model.id} levels ${JSON.stringify(model.thinkingLevelMap ?? {})}`,
      );
      const pool = new VibeSessionPool({ vibeHome: home });
      const { provider } = createVibeRuntime({
        pool,
        env,
        getCwd: () => scratch,
        getSettings: () => ({}),
      });
      const streamSimple = provider.streamSimple;
      if (!streamSimple) throw new Error("Vibe provider has no streamSimple");
      const ask = async (sessionId: string, text: string) => {
        const messages = [{ role: "user" as const, content: text, timestamp: Date.now() }];
        let answer = "";
        let done = false;
        const stream = streamSimple(model, { messages } as never, { sessionId });
        for await (const event of stream) {
          if (event.type === "done") {
            done = true;
            answer = event.message.content
              .filter((block): block is { type: "text"; text: string } => block.type === "text")
              .map((block) => block.text)
              .join("");
          }
        }
        expect(done).toBe(true);
        return answer.trim();
      };
      const [first, second] = await Promise.all([
        ask("live-parallel-one", "Reply with exactly one word: pine."),
        ask("live-parallel-two", "Reply with exactly one word: oak."),
      ]);
      console.log(
        `[vibe-live] first ${JSON.stringify(first.slice(0, 80))} second ${JSON.stringify(second.slice(0, 80))}`,
      );
      expect(first.length).toBeGreaterThan(0);
      expect(second.length).toBeGreaterThan(0);
      await pool.reset();
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
