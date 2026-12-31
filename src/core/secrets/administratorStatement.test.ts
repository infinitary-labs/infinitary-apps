import {
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  administratorStatement,
  readAdministratorStatement,
  STATEMENT,
  statementFile,
} from "./administratorStatement";

/**
 * docs/secrets.md, "Confirming a phone in the terminal": the home counts a
 * statement only where root alone could have put it. Every file here that this
 * user could have made is refused; a statement root really wrote is read in
 * src/main/approvePhoneCommand.integration.test.ts.
 */

const OFFER = {
  home: "HOME",
  uid: 501,
  paired: "PAIRED",
  device: "DEVICE",
  label: "My phone",
  key: "a2V5",
  nonce: "bm9uY2U",
};

/** A small plain file root made in a folder only root changes, as every system has. */
function rootsOwn(): string {
  const folder = realpathSync("/etc");
  const found = readdirSync(folder)
    .map((name) => join(folder, name))
    .find((path) => {
      const facts = lstatSync(path);
      return (
        facts.isFile() &&
        facts.uid === 0 &&
        facts.nlink === 1 &&
        facts.size > 0 &&
        facts.size <= 256 &&
        (facts.mode & 0o022) === 0 &&
        (facts.mode & 0o004) !== 0
      );
    });
  if (!found) throw new Error(`No small file of root's own in ${folder}.`);
  return found;
}

describe("an administrator's statement", () => {
  it("changes with every part of the offer it covers", () => {
    const whole = administratorStatement(OFFER);
    expect(whole).toMatch(STATEMENT);
    const others = Object.keys(OFFER).map((part) =>
      administratorStatement({ ...OFFER, [part]: part === "uid" ? 502 : "another" }),
    );
    expect(new Set([whole, ...others]).size).toBe(1 + Object.keys(OFFER).length);
  });

  it.skipIf(process.getuid?.() === 0)(
    "reads root's own file, and none this user could have put there",
    async () => {
      const root = rootsOwn();
      expect(await readAdministratorStatement(root)).toBe(readFileSync(root, "utf8").trimEnd());

      const dir = realpathSync(scratchDir("infinitary-statement-"));
      const own = statementFile(dir, 501);
      writeFileSync(own, `${administratorStatement(OFFER)}\n`);
      expect(await readAdministratorStatement(own)).toBeUndefined();

      // A link to root's own file, and root's folder reached through a link.
      const link = join(dir, "link");
      symlinkSync(root, link);
      expect(await readAdministratorStatement(link)).toBeUndefined();
      const folder = join(dir, "folder");
      symlinkSync(realpathSync("/etc"), folder);
      expect(
        await readAdministratorStatement(join(folder, root.slice(root.lastIndexOf("/") + 1))),
      ).toBeUndefined();
      expect(await readAdministratorStatement(join(dir, "nothing"))).toBeUndefined();
    },
  );
});
