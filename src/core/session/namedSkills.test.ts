import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  isUserOnly,
  namedInBoth,
  namedSkillsText,
  resolveNamedSkills,
  skillNamesIn,
} from "./namedSkills";

// Intent: issue 1387. The person runs a skill kept for the user alone by
// naming it in their own typed words, one as `/skill-name` or several as
// `$skill-name1 $skill-name2`; the app serves each named SKILL.md whole.

// A user-only skill as Claude Code's skills documentation writes one.
const DEPLOY = `---
name: deploy
description: Deploy the application to production
disable-model-invocation: true
---

Deploy $ARGUMENTS to production:

1. Run the test suite
2. Build the application
3. Push to the deployment target with \${CLAUDE_SKILL_DIR}/scripts/push.sh
`;

const RELEASE_NOTES = `---
name: release-notes
description: Write the release note for the current branch
disable-model-invocation: "true"
---

Read the branch's commits and write one release note in release-notes/changes/.
`;

function project(skills: Record<string, string>): string {
  const cwd = scratchDir("named-skills-");
  for (const [name, text] of Object.entries(skills)) {
    const dir = join(cwd, ".claude", "skills", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), text);
  }
  return cwd;
}

describe("skill names in typed words (issue 1387)", () => {
  it("reads a leading /name with the words after it as its arguments", () => {
    expect(skillNamesIn("/deploy staging after the tests pass")).toEqual([
      { name: "deploy", arguments: "staging after the tests pass" },
    ]);
    expect(skillNamesIn("/deploy")).toEqual([{ name: "deploy" }]);
  });

  it("reads every $name, each once, in the order first named", () => {
    expect(skillNamesIn("$deploy $release-notes then $deploy again")).toEqual([
      { name: "deploy" },
      { name: "release-notes" },
    ]);
    expect(skillNamesIn("/deploy prod and $release-notes")).toEqual([
      { name: "deploy", arguments: "prod and $release-notes" },
      { name: "release-notes" },
    ]);
  });

  it("names nothing with a slash past the first word, in code, as a price or a shell variable", () => {
    expect(skillNamesIn("please /deploy now")).toEqual([]);
    expect(skillNamesIn("run `$deploy` by hand")).toEqual([]);
    expect(skillNamesIn("```\n/deploy\n$release-notes\n```")).toEqual([]);
    expect(skillNamesIn("it costs $5 and reads $HOME, a$deploy too")).toEqual([]);
    expect(skillNamesIn("src/deploy.ts is broken")).toEqual([]);
  });

  it("leaves /feedback to the app", () => {
    expect(skillNamesIn("/feedback the card is cut off")).toEqual([]);
  });

  it("keeps only the ask's names the captain typed too", () => {
    expect(namedInBoth("Run /deploy staging, then $release-notes", ["/deploy staging"])).toEqual([
      { name: "deploy", arguments: "staging" },
    ]);
    expect(namedInBoth("$deploy the app", ["deploy the app"])).toEqual([]);
    expect(namedInBoth("deploy the app", ["$deploy the app"])).toEqual([]);
  });
});

describe("user-only skills (issue 1387)", () => {
  it("reads disable-model-invocation from the front matter alone", () => {
    expect(isUserOnly(DEPLOY)).toBe(true);
    expect(isUserOnly(RELEASE_NOTES)).toBe(true);
    expect(isUserOnly(DEPLOY.replace("true", "false"))).toBe(false);
    expect(isUserOnly("# Notes\n\ndisable-model-invocation: true\n")).toBe(false);
    // Front matter is parsed as a session parses it, so a comment after the value counts.
    const commented = DEPLOY.replace(
      "disable-model-invocation: true",
      "disable-model-invocation: true # only when asked",
    );
    expect(isUserOnly(commented)).toBe(true);
  });

  it("still reads a skill as user-only when its front matter does not parse", () => {
    // An unquoted colon in the description breaks the YAML; Antigravity's list must still hide it.
    const broken = DEPLOY.replace(
      "description: Deploy the application to production",
      "description: Deploy: the application: to production",
    );
    expect(isUserOnly(broken)).toBe(true);
    expect(isUserOnly(broken.replace("true", "false"))).toBe(false);
  });
});

describe("serving named skills (issue 1387)", () => {
  it("serves each named SKILL.md whole with its arguments and folder filled in", async () => {
    const cwd = project({ deploy: DEPLOY, "release-notes": RELEASE_NOTES });
    const dir = join(cwd, ".claude", "skills", "deploy");
    const text = namedSkillsText(
      await resolveNamedSkills(skillNamesIn("/deploy staging and $release-notes"), { cwd }),
    );
    expect(text).toContain(`<named_skill name="deploy" folder=${JSON.stringify(dir)}>`);
    expect(text).toContain("Deploy staging and $release-notes to production:");
    expect(text).toContain(`${dir}/scripts/push.sh`);
    expect(text).toContain("disable-model-invocation: true");
    expect(text).toContain("Read the branch's commits and write one release note");
    expect(text).not.toContain("not served");
  });

  it("puts arguments after a skill that names no place for them", async () => {
    const cwd = project({ "release-notes": RELEASE_NOTES });
    const text = namedSkillsText(
      await resolveNamedSkills(skillNamesIn("/release-notes for 2.4"), { cwd }),
    );
    expect(text).toContain("release-notes/changes/.\n\nARGUMENTS: for 2.4");
  });

  it("fills $ARGUMENTS[N] and $N from the words, and keeps the captain's $ signs as typed", async () => {
    const cwd = project({
      greet:
        "---\nname: greet\ndisable-model-invocation: true\n---\n\nGreet $0 in $ARGUMENTS[1]; all: $ARGUMENTS\n",
    });
    const text = namedSkillsText(
      await resolveNamedSkills(skillNamesIn(`/greet "Ana Lima" Portuguese $' $& costs`), { cwd }),
    );
    expect(text).toContain(`Greet Ana Lima in Portuguese; all: "Ana Lima" Portuguese $' $& costs`);
    expect(text).not.toContain("ARGUMENTS:");
  });

  it("gives a leading /name's arguments as typed, code included", () => {
    expect(skillNamesIn("/deploy `src/app.ts` to staging")).toEqual([
      { name: "deploy", arguments: "`src/app.ts` to staging" },
    ]);
  });

  it("tells a restarted conversation the skills were named earlier", async () => {
    const cwd = project({ deploy: DEPLOY });
    const text = namedSkillsText(await resolveNamedSkills([{ name: "deploy" }], { cwd }), {
      earlier: true,
    });
    expect(text).toContain(
      "named these skills in the Crewmate tab or a card reply earlier in this task",
    );
    expect(text).not.toContain("in their own typed words");
  });

  it("says why a named skill is not served", async () => {
    const cwd = project({ deploy: DEPLOY });
    const missing = namedSkillsText(await resolveNamedSkills([{ name: "lint" }], { cwd }));
    expect(missing).toContain("The captain also named the skill lint, which is not served");
    expect(missing).toContain("none of the working copy's skills has it");
    const off = namedSkillsText(
      await resolveNamedSkills([{ name: "deploy" }], { cwd, noRepositorySkills: true }),
    );
    expect(off).toContain("The captain also named the skill deploy, which is not served");
    const elsewhere = namedSkillsText(
      await resolveNamedSkills([{ name: "deploy" }], { elsewhere: true }),
    );
    expect(elsewhere).toContain("your task runs on another computer");
  });

  // Pi finds a SKILL.md at any depth under a skills folder and names it by its front matter,
  // so a name reaches such a skill too.
  it("serves a skill nested deeper under a skills folder, by its front matter's name", async () => {
    const cwd = project({});
    const dir = join(cwd, ".agents", "skills", "release", "deploy");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), DEPLOY);
    const text = namedSkillsText(
      await resolveNamedSkills(skillNamesIn("/deploy staging"), { cwd }),
    );
    expect(text).toContain(`<named_skill name="deploy" folder=${JSON.stringify(dir)}>`);
    expect(text).toContain("Deploy staging to production:");
    expect(text).not.toContain("not served");
  });

  it("serves a skill by the name its front matter gives its folder", async () => {
    const cwd = project({ "ship-it": DEPLOY });
    const dir = join(cwd, ".claude", "skills", "ship-it");
    const text = namedSkillsText(await resolveNamedSkills([{ name: "deploy" }], { cwd }));
    expect(text).toContain(`<named_skill name="deploy" folder=${JSON.stringify(dir)}>`);
  });

  // A working copy's skills load only from inside it, so a skill linked to a
  // folder elsewhere is never the project's own, named or not.
  it("serves no skill whose folder leads outside the working copy", async () => {
    const cwd = project({});
    const elsewhere = project({});
    mkdirSync(join(elsewhere, "deploy"));
    writeFileSync(join(elsewhere, "deploy", "SKILL.md"), DEPLOY);
    const skills = join(cwd, ".claude", "skills");
    mkdirSync(skills, { recursive: true });
    symlinkSync(join(elsewhere, "deploy"), join(skills, "deploy"), "junction");
    const text = namedSkillsText(await resolveNamedSkills([{ name: "deploy" }], { cwd }));
    expect(text).toContain("The captain also named the skill deploy, which is not served");
    expect(text).not.toContain("Deploy  to production");
  });

  it("serves the person's own skill only while Global instructions and skills is on", async () => {
    const cwd = project({});
    const home = project({});
    const dir = join(home, ".claude", "skills", "deploy");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), DEPLOY);
    const on = namedSkillsText(
      await resolveNamedSkills([{ name: "deploy" }], {
        cwd,
        personalResources: true,
        personalRoot: home,
      }),
    );
    expect(on).toContain(`<named_skill name="deploy" folder=${JSON.stringify(dir)}>`);
    const off = namedSkillsText(
      await resolveNamedSkills([{ name: "deploy" }], { cwd, personalRoot: home }),
    );
    expect(off).toContain("which is not served");
  });
});
