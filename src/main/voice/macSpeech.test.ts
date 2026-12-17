import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { MacSpeech, speechDeadlineMs } from "./macSpeech";

// INA-21: use the named installed voice locally, with reply text on stdin only.
describe("Mac speech", () => {
  it("allows long accepted replies more time while keeping a bounded deadline", () => {
    expect(speechDeadlineMs(20)).toBe(300_000);
    expect(speechDeadlineMs(16_000)).toBe(16_060_000);
  });

  it("sends made-up reply text through stdin to the selected voice", async () => {
    const dir = scratchDir("speech-");
    const observation = join(dir, "observed.json");
    const program = join(dir, "say.cjs");
    writeFileSync(
      program,
      `
      const fs = require('node:fs');
      if (process.argv.includes('?')) { console.log('Jamie (Premium)     en_GB    # Hello'); }
      else { let text = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', x => text += x); process.stdin.on('end', () => fs.writeFileSync(${JSON.stringify(observation)}, JSON.stringify({args:process.argv.slice(2), text}))); }
    `,
    );
    const speech = new MacSpeech({
      program: process.execPath,
      prefix: [program],
      platform: "darwin",
    });
    expect(await speech.say("The report is ready.")).toBe("finished");
    expect(JSON.parse(readFileSync(observation, "utf8"))).toEqual({
      args: ["-v", "Jamie (Premium)"],
      text: "The report is ready.",
    });
  });

  it("stops a speech subprocess without waiting for it to finish", async () => {
    const dir = scratchDir("speech-");
    const ready = join(dir, "ready");
    const program = join(dir, "say.cjs");
    writeFileSync(
      program,
      `
      const fs = require('node:fs');
      if (process.argv.includes('?')) console.log('Jamie (Premium)     en_GB    # Hello');
      else { fs.writeFileSync(${JSON.stringify(ready)}, 'ready'); process.stdin.resume(); setInterval(() => {}, 1000); }
    `,
    );
    const speech = new MacSpeech({
      program: process.execPath,
      prefix: [program],
      platform: "darwin",
    });
    const result = speech.say("The report is ready.");
    try {
      await vi.waitFor(() => expect(existsSync(ready)).toBe(true));
      speech.stop();
      expect(await result).toBe("cancelled");
    } finally {
      speech.stop();
      await result;
    }
  });

  it("refuses to synthesize when the named voice is absent", async () => {
    const dir = scratchDir("speech-");
    const observation = join(dir, "unexpected");
    const program = join(dir, "say.cjs");
    writeFileSync(
      program,
      `
      const fs = require('node:fs');
      if (process.argv.includes('?')) console.log('Alex     en_US    # Hello');
      else fs.writeFileSync(${JSON.stringify(observation)}, 'started');
    `,
    );
    const speech = new MacSpeech({
      program: process.execPath,
      prefix: [program],
      platform: "darwin",
    });
    expect(await speech.say("The report is ready.")).toBe("unavailable");
    expect(existsSync(observation)).toBe(false);
  });
});
