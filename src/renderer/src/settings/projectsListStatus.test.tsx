import * as m from "@shared/i18n/messages.generated";
import type { RepoView } from "@shared/repos";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectsListStatus } from "./ProjectsTab";
import type { ListedProjects } from "./projectPresses";
import { SettingSave } from "./settingSave";

// Intent (issue 3673): Settings -> Projects says "No projects yet" only once the first mate's
// computer has answered that there are none. Before its answer the list says it is reading, and
// when the read fails it says why with Try again, which reads the list again.
const repo: RepoView = {
  id: "r1",
  name: "website",
  path: "/work/website",
  setupKind: "clone",
  kind: "project",
  origin: "https://github.com/example/website.git",
  host: { kind: "github", name: "GitHub" },
  delivery: "queue-pr",
  autonomy: false,
  decisionCards: "ask",
  mergeNotes: true,
  rigor: null,
  runsOn: null,
};

/** The tab's writer over the stubbed `window.infinitary.repos.list`, and what the list says. */
function openTab(list: () => Promise<RepoView[]>) {
  vi.stubGlobal("window", { infinitary: { repos: { list } } });
  const writer = new SettingSave<ListedProjects>(
    async () => ({ repos: await window.infinitary.repos.list(), projects: [] }),
    () => {},
  );
  const said = () => {
    const { value, error } = writer.state;
    return renderToStaticMarkup(
      <ProjectsListStatus
        listed={value !== null}
        empty={(value?.repos.length ?? 0) === 0}
        error={error}
        onReadAgain={writer.refresh}
      />,
    );
  };
  return { writer, said };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the Projects list before its first answer", () => {
  it("says it is reading while the list is slow, and the projects once they arrive", async () => {
    let answer: (repos: RepoView[]) => void = () => {};
    const { writer, said } = openTab(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const reading = writer.refresh();
    expect(said()).toContain("data-projects-reading");
    expect(said()).not.toContain(m.settingsProjectsEmpty());
    answer([repo]);
    await reading;
    expect(said()).toBe("");
  });

  it("says No projects yet only after an answer with none", async () => {
    const { writer, said } = openTab(async () => []);
    expect(said()).not.toContain(m.settingsProjectsEmpty());
    await writer.refresh();
    expect(said()).toContain(m.settingsProjectsEmpty());
  });

  it("says why a failed read failed and offers Try again, and drops both once a later read answers", async () => {
    const list = vi.fn<() => Promise<RepoView[]>>(async () => {
      throw new Error("first mate did not answer");
    });
    const { writer, said } = openTab(list);
    await writer.refresh();
    expect(said()).toContain(m.settingsSaveLoadFailed());
    expect(said()).toContain("data-projects-retry");
    expect(said()).not.toContain(m.settingsProjectsEmpty());
    list.mockResolvedValueOnce([]);
    await writer.refresh();
    expect(said()).toContain(m.settingsProjectsEmpty());
    expect(said()).not.toContain("data-projects-retry");
  });
});
