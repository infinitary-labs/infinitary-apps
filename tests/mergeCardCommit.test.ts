import { createHash } from "node:crypto";
import type { ChangePresentation } from "@shared/changePresentation";
import { inLanguage } from "@shared/i18n/current";
import { wordedActivity } from "@shared/i18n/wordedActivity";
import { WORK_TOOL_REQUESTS } from "@shared/workTools";
import { afterEach, describe, expect, it, vi } from "vitest";
import { presentationContentHash, presentationMarkdown } from "../src/core/forge";
import { GitHubForge } from "../src/core/forge/providers/github/githubForge";
import { PlacedTasks } from "../src/core/helper/placedTasks";
import { type TaskAsks, toolCallbacks } from "../src/core/helper/toolCallbacks";
import { type ChangeDelivery, createChangeDelivery } from "../src/core/orchestrator/changeDelivery";
import { ChangePresentations } from "../src/core/orchestrator/changePresentations";
import type { MergeGuard } from "../src/core/orchestrator/mergeOutcome";
import { seedTask } from "../src/core/tasks/seedTask";
import { TaskProtocol } from "../src/core/tasks/taskProtocol";
import { TaskTimeline } from "../src/core/tasks/taskTimeline";
import { type GitHubStub, startGitHubStub } from "./e2e/githubStub";
import {
  completionBody,
  fakeCrewmate,
  intentOf,
  METER_RISK,
  setup as setupCrew,
} from "./helpers/crewHarness";
import { type FakeForge, insertDirectPrTask, setup } from "./helpers/prCiHarness";
import { scratchDir } from "./helpers/scratchDirs";

vi.mock("../src/core/utilityQos", async (importOriginal) =>
  (await import("./helpers/unclampedQos")).unclampedQos(importOriginal),
);

// INFI-2's release handoff requires a merge commit at the checked batch head, not a
// squash, rebase, a host queue's choice, or a merge past the branch's rules.
const HEAD = "789a83463d0e5613995a2481c240243b5ae24e97";
const LATER = "43c8902ec41fcd98ee5ecabc0737c8bec0e660ef";
const REPO = "/repos/octo/meterlab";
const PULL = 151;
const PR = `${REPO}/pulls/${PULL}`;
const BRANCH = "release/batch-12";
const TITLE = "Release batch 12";
const taskId = "ab12cd34";

describe("the merge card for a repository-managed release batch", () => {
  let github: GitHubStub | undefined;
  afterEach(async () => {
    await github?.close();
    github = undefined;
  });

  async function onBatch() {
    const stub = await startGitHubStub();
    github = stub;
    const setHead = (headSha: string, body?: string) =>
      stub.serveNumbered({ number: PULL, branch: BRANCH, title: TITLE, headSha, body });
    setHead(HEAD);
    const sent: { method: string; path: string; body: unknown }[] = [];
    let retargeted = false;
    let onSettings: (() => void) | undefined;
    const storyBases: string[] = [];
    const rulesBases: string[] = [];
    let unavailable:
      | "settings"
      | "rules"
      | "malformed-rules"
      | "malformed-methods"
      | "retargeted"
      | "story-retargeted"
      | "raced-queue"
      | "raced-head"
      | undefined;
    const fetcher: typeof fetch = async (input, init) => {
      const { pathname: path } = new URL(String(input instanceof Request ? input.url : input));
      if (init?.method && init.method !== "GET")
        sent.push({
          method: init.method,
          path,
          body: init.body ? JSON.parse(String(init.body)) : undefined,
        });
      if (init?.method === "PUT" && /\/merge(?:-async)?$/.test(path)) {
        if (unavailable === "raced-head") setHead(LATER);
        if (unavailable === "raced-queue")
          return Response.json(
            { message: "Pull request must be added to the merge queue" },
            { status: 405 },
          );
      }
      if (path === REPO && init?.method === "GET") {
        onSettings?.();
        if (unavailable === "settings") return Response.json({ default_branch: "main" });
      }
      if (
        unavailable === "story-retargeted" &&
        path === `${REPO}/pulls` &&
        init?.method === "GET"
      ) {
        const response = await fetch(input, init);
        const pulls = (await response.json()) as { base: { ref: string } }[];
        return Response.json(
          pulls.map((pull) => {
            storyBases.push(pull.base.ref);
            return { ...pull, base: { ref: "maintenance" } };
          }),
        );
      }
      if (path.startsWith(`${REPO}/rules/branches/`)) rulesBases.push(path.split("/").at(-1) ?? "");
      if (path === PR && retargeted && init?.method === "GET") {
        const original = await fetch(input, init);
        return Response.json({ ...(await original.json()), base: { ref: "maintenance" } });
      }
      if (path === `${REPO}/rules/branches/main`) {
        if (unavailable === "retargeted") retargeted = true;
        if (unavailable === "malformed-methods")
          return Response.json([
            { type: "pull_request", parameters: { allowed_merge_methods: "squash" } },
          ]);
        if (unavailable === "rules")
          return Response.json({ message: "Resource not accessible" }, { status: 403 });
        if (unavailable === "malformed-rules") return Response.json([{}]);
        if (unavailable === "story-retargeted")
          return Response.json([{ type: "required_linear_history" }]);
      }
      return fetch(input, init);
    };
    const forgeFor = (name = "meterlab") =>
      new GitHubForge(
        { kind: "github", host: "github.com", owner: "octo", name, dir: "/r" },
        { token: async () => "gho_e2e_sign_in", apiBaseUrl: stub.url, fetch: fetcher },
      );
    const forge = forgeFor();
    const { service, tasks, repos } = setup({ forgeFor: () => forge as unknown as FakeForge });
    await insertDirectPrTask(tasks, repos);
    const task = tasks.get(taskId);
    if (!task?.repoId) throw new Error("the task was not seeded");
    repos.configure(task.repoId, { origin: "https://github.com/octo/meterlab.git" });
    const check = (head = HEAD) => {
      const input = { pull: PULL, mergeCommit: head };
      return service.checkTool.checkForCrew(taskId, input);
    };
    const selected = () => {
      const review = tasks.get(taskId)?.delivery?.checkTarget;
      if (!review) throw new Error("the existing batch was not selected");
      return review.id;
    };
    const click = (
      guard: MergeGuard = {
        head: HEAD,
        prNumber: PULL,
        unattended: false,
        beforeDispatch: () => undefined,
      },
    ) => service.reviews.mergeReview(taskId, selected(), guard);
    return {
      check,
      click,
      forge,
      forgeFor,
      tasks,
      selected,
      sent,
      stub,
      service,
      setHead,
      storyBases,
      rulesBases,
      onSettings: (read: () => void) => {
        onSettings = read;
      },
      setUnavailable: (what: typeof unavailable) => (unavailable = what),
    };
  }

  it("sends the merge commit at the checked head, even when a squash and rebase are available", async ({
    annotate,
  }) => {
    const batch = await onBatch();
    expect(await batch.check()).toContain("Offer only a merge commit at this checked head");
    await batch.service.checkTool.checkForCrew(taskId, { pull: PULL });
    expect(batch.sent).toEqual([]);
    expect(await batch.service.reviews.reviewGate(taskId, batch.selected())).toBeUndefined();
    expect(
      (
        await batch.click({
          head: HEAD,
          prNumber: PULL,
          unattended: false,
          beforeDispatch: () => undefined,
        })
      ).ok,
    ).toBe(true);
    expect(batch.sent).toEqual([
      {
        method: "PUT",
        path: `${PR}/merge`,
        body: { sha: HEAD, merge_method: "merge", commit_title: TITLE, commit_message: "" },
      },
    ]);
    expect(batch.stub.merges()).toMatchObject([{ number: PULL, sha: HEAD, method: "merge" }]);
    await annotate(`Outbound GitHub requests: ${JSON.stringify(batch.sent)}`);
  });

  async function onCard(batch: Awaited<ReturnType<typeof onBatch>>, otherProject = false) {
    const model = fakeCrewmate();
    let service: ChangeDelivery;
    const crew = setupCrew(model, {
      mergePullRequest: (...args) => service.merges.merge(...args),
      mergeReview: (...args) => service.reviews.mergeReview(...args),
      reviewGate: (...args) => service.reviews.reviewGate(...args),
      checkCi: (...args) => service.checks.readForOffer(...args),
      completionPresentation: (...args) => service.publication.completionPresentation(...args),
      readPull: (...args) => service.merges.pullState(...args),
    });
    const { repo } = await crew.repos.setup({ kind: "init", name: "MeterLab" });
    crew.repos.configure(repo.id, {
      delivery: "direct-pr",
      origin: "https://github.com/octo/meterlab.git",
    });
    const other = otherProject
      ? (await crew.repos.setup({ kind: "init", name: "MeterLab-docs" })).repo
      : undefined;
    if (other)
      crew.repos.configure(other.id, {
        delivery: "direct-pr",
        origin: "https://github.com/octo/meterlab-docs.git",
      });
    const otherForge = other && batch.forgeFor("meterlab-docs");
    service = createChangeDelivery({
      tasks: crew.tasks,
      repos: crew.repos,
      forgeFor: (project) =>
        otherForge && project?.origin?.endsWith("/meterlab-docs.git") ? otherForge : batch.forge,
      presentations: new ChangePresentations({
        tasks: crew.tasks,
        mediaDir: () => crew.paths.crewmatesDir,
        head: async () => HEAD,
      }),
      validateRange: async () => {},
    });
    const { taskId: id } = await crew.supervisor.intake.commission({
      title: "Release the next meter build",
      repoId: repo.id,
      intent: intentOf("Merge the checked release batch with a merge commit"),
      shape: { rigor_ask: "quick" },
    });
    await vi.waitFor(() => expect(crew.specs[0]).toBeDefined());
    const check = (input: Parameters<typeof service.checkTool.checkForCrew>[1]) =>
      other && input?.pull !== undefined
        ? service.reviews.prepareReview(
            id,
            input.pull,
            undefined,
            { repoId: other.id },
            input.mergeCommit,
          )
        : service.checkTool.checkForCrew(id, input);
    const shown = () => crew.cards().find((entry) => entry.id === `card-${id}-release-batch`);
    const emit = async (route: "named" | "story" | "current", asksFirst = true) => {
      const review = crew.tasks.get(id)?.delivery?.checkTarget;
      if (!review) throw new Error("The batch was not checked");
      const offer = `<p>Merge batch 12${review.mergeCommit ? " with a merge commit" : ""} at <code>${HEAD}</code>.</p>`;
      if (route === "story") {
        const story: ChangePresentation = {
          version: 1,
          taskId: id,
          revision: 1,
          title: TITLE,
          destination: await batch.forge.storyDestination(),
          base: HEAD,
          head: HEAD,
          why: ["Publish the checked release batch."],
          whatChanged: ["Prepare the meter fixes for release."],
          before: ["The fixes are not published."],
          after: [`Merge with a merge commit at ${HEAD}.`],
          verification: ["The batch checks passed."],
          noPicture: "This is a release operation.",
          views: [],
          risk: METER_RISK,
          requiredActions: [],
          unfinished: [],
          projectText: "",
          assets: [],
          pictures: [],
          squash: { subject: TITLE, body: "" },
        };
        const region = presentationMarkdown(story, new Map(), "passed");
        batch.setHead(HEAD, region);
        const publication = {
          revision: 1,
          head: HEAD,
          number: PULL,
          region,
          state: "confirmed" as const,
          regionHash: createHash("sha256").update(region).digest("hex"),
          contentHash: presentationContentHash(story),
        };
        crew.tasks.delivery.updateChangePresentation(id, () => ({
          revisions: [story],
          receipts: [],
          publication,
          published: publication,
        }));
      }
      await crew.specs[0]?.onCard?.({
        id: "release-batch",
        ...(route === "story"
          ? { presentationRevision: 1, title: TITLE, body: "" }
          : {
              title: "Merge release batch 12",
              requiredActions: [],
              body: completionBody(offer),
            }),
        actions: [
          {
            id: "merge",
            label: "Merge",
            default: true,
            effect: {
              kind: "merge",
              after: "continue",
              ...(asksFirst ? { asksFirst: "Approve this release batch" } : {}),
              ...(route === "named" ? { review: review.id } : {}),
            },
          },
        ],
      });
      await vi.waitFor(() =>
        expect(shown()?.actions.some((action) => action.id === "merge")).toBe(true),
      );
    };
    const card = async (route: "named" | "story" | "current", asksFirst = true) => {
      await emit(route, asksFirst);
      return readyCard();
    };
    const readyCard = async () => {
      model.finishPrompt();
      await vi.waitFor(() => expect(shown()?.status).toBe("ready"));
      return () => crew.supervisor.cardActions.act(`card-${id}-release-batch`, "merge");
    };
    return {
      card,
      check,
      emit,
      shown,
      readyCard,
      record: () => crew.tasks.get(id),
      openWork(type: "waits-on" | "children-open") {
        const part = (partId: string, title: string) =>
          seedTask(crew.tasks, {
            id: partId,
            title,
            repoId: repo.id,
            status: "queued",
            startPolicy: "on-request",
            ...(type === "children-open" ? { parentId: id } : {}),
          });
        const calibration = part("meter-29", "Approve the meter calibration");
        if (type === "children-open")
          return [calibration.key, part("meter-30", "Finish the meter field test").key];
        crew.tasks.graph.link(calibration.id, id, "blocks", "firstmate");
        return [calibration.key];
      },
      activityRows(language?: string) {
        const records = new TaskProtocol({
          tasks: crew.tasks,
          repos: crew.repos,
          cards: { listOpen: crew.cards, snapshot: crew.cards },
          broadcastEvent: () => {},
          emit: () => {},
          timeline: new TaskTimeline({ tasks: crew.tasks }),
        });
        try {
          const detail = records.detail(id);
          const reading = language ? inLanguage(language, () => wordedActivity(detail)) : detail;
          return reading.activityLog.filter((row) => row.kind === "note");
        } finally {
          records.dispose();
        }
      },
      activity() {
        return this.activityRows().map((row) => row.text);
      },
      supervisor: crew.supervisor,
      setAutonomy(autonomy: boolean) {
        const before = crew.tasks.policiesOf(crew.tasks.get(id));
        crew.tasks.updateFields(id, { policies: { autonomy } }, "firstmate");
        return crew.supervisor.policiesChanged(id, { autonomy }, before);
      },
    };
  }

  it.for(["named", "story"] as const)(
    "the %s merge card sends one guarded PUT with merge and the checked SHA",
    async (route, { annotate }) => {
      const batch = await onBatch();
      const crew = await onCard(batch);
      expect(await crew.check({ pull: PULL, mergeCommit: HEAD })).toContain(
        "Offer only a merge commit",
      );
      const click = await crew.card(route);
      click();
      await vi.waitFor(() => expect(batch.stub.merges()).toHaveLength(1));
      expect(batch.sent).toEqual([
        {
          method: "PUT",
          path: `${PR}/merge`,
          body: {
            sha: HEAD,
            merge_method: "merge",
            commit_title: TITLE,
            commit_message: "",
          },
        },
      ]);
      await annotate(`${route} merge card outgoing request: ${JSON.stringify(batch.sent)}`);
    },
  );

  it("asks for a fresh check and card when a kept approval's head moves", async ({ annotate }) => {
    const batch = await onBatch();
    const crew = await onCard(batch);
    await crew.check({ pull: PULL, mergeCommit: HEAD });
    const click = await crew.card("named");
    const requestMerge = vi.spyOn(crew.supervisor.settling.kept, "requestMerge");
    batch.setHead(LATER);
    click();
    await vi.waitFor(() =>
      expect(crew.record()?.delivery?.mergeAuthorization?.waiting?.on).toBe("repair"),
    );
    const outcome = (await requestMerge.mock.results[0]?.value)?.text;
    expect(outcome).toContain("Check the new version and offer it again");
    expect(outcome).not.toContain("conflictRepair");
    expect(outcome).not.toContain("do not ask the captain to merge again");
    const activity = crew.activity().join("\n");
    expect(activity).toContain(
      "Cannot merge yet: it changed after the version you approved. This approval covers only the checked version. Check and offer any new version for approval.",
    );
    expect(activity).not.toContain(
      "runs once its crewmate shows the work is still what you approved",
    );
    const repair = await crew.check({
      conflictRepair: {
        fromHead: HEAD,
        toHead: LATER,
        newBase: HEAD,
        impact: "none",
        changedPaths: [],
        evidence: "The release batch was updated for the protected branch",
        validation: "Checked the rebuilt batch locally",
      },
    });
    expect(repair).toContain("cannot carry a merge decision to a new commit");
    expect(crew.record()?.delivery?.mergeAuthorization).toMatchObject({
      approvedHead: HEAD,
      lineage: [],
    });
    expect(batch.sent).toEqual([]);
    await annotate(`${outcome} Repair answer: ${repair}; requests: ${JSON.stringify(batch.sent)}`);
  });

  it.each([false, true])(
    "does not send from an older ordinary card (another managed project: %s)",
    async (otherProject) => {
      const batch = await onBatch();
      const crew = await onCard(batch, otherProject);
      expect(await crew.check({ pull: PULL })).toContain("Merge review mr");
      const click = await crew.card("current");
      expect(await crew.check({ pull: PULL, mergeCommit: HEAD })).toContain(
        "Offer only a merge commit",
      );
      const settle = vi.spyOn(crew.supervisor.settling.settle, "reportCardSettle");
      expect(click).toThrow("required merge commit");
      expect(batch.sent).toEqual([]);
      expect(settle).not.toHaveBeenCalled();
    },
  );

  it.each(["captain", "automatic"] as const)(
    "does not fall through to a different ready request from a stale %s batch card",
    async (actor) => {
      const batch = await onBatch();
      const crew = await onCard(batch);
      crew.setAutonomy(false);
      await crew.check({ pull: PULL });
      const click = await crew.card("current", false);
      await crew.check({ pull: PULL, mergeCommit: HEAD });
      const other = PULL + 1;
      batch.stub.serveNumbered({
        number: other,
        branch: "maintenance/meter-export",
        title: "Repair the meter export",
        headSha: LATER,
      });
      expect(await crew.check({ pull: other })).toContain("Merge review mr");
      expect(crew.record()?.delivery?.checkTarget?.number).toBe(other);
      expect(crew.record()?.delivery?.ci).toBe("green");
      const settle = vi.spyOn(crew.supervisor.settling.settle, "reportCardSettle");
      let refused: unknown;
      try {
        if (actor === "captain") click();
        else crew.setAutonomy(true);
      } catch (error) {
        refused = error;
      }
      await settle.mock.results[0]?.value;
      expect(batch.sent).toEqual([]);
      expect(settle).not.toHaveBeenCalled();
      expect(crew.shown()?.actions.some((action) => action.id === "merge")).toBe(true);
      if (actor === "captain")
        expect(refused).toMatchObject({
          message: expect.stringContaining("required merge commit"),
        });
      else expect(refused).toBeUndefined();
    },
  );

  it.for([
    { actor: "captain", hold: "waits-on", when: "before the click" },
    { actor: "automatic", hold: "children-open", when: "before the click" },
    { actor: "captain", hold: "waits-on", when: "during the settings read" },
  ] as const)(
    "holds the $actor saved-story card when $hold appears $when",
    async ({ actor, hold, when }, { annotate }) => {
      const batch = await onBatch();
      const crew = await onCard(batch);
      crew.setAutonomy(false);
      await crew.check({ pull: PULL, mergeCommit: HEAD });
      const click = await crew.card("story", actor === "captain");
      const request = vi.spyOn(crew.supervisor.settling.kept, "requestMerge");
      let keys: string[] = [];
      if (when === "during the settings read") {
        batch.onSettings(() => {
          if (!keys.length) keys = crew.openWork(hold);
        });
      } else {
        keys = crew.openWork(hold);
      }
      expect(crew.record()?.delivery?.ci).toBe("green");
      if (actor === "captain") click();
      else crew.setAutonomy(true);
      await vi.waitFor(() => expect(request).toHaveBeenCalled());
      const outcome = await request.mock.results[0]?.value;
      expect(batch.sent).toEqual([]);
      expect(outcome?.refusal).toMatchObject({ refused: hold });
      expect(crew.record()?.delivery?.mergeAuthorization).toMatchObject({
        status: "standing",
        approvedHead: HEAD,
        waiting: { on: "open-work" },
      });
      const reason =
        hold === "waits-on"
          ? `elle attend d’abord la fin de ${keys.join(", ")}`
          : `ses parties ${keys.join(", ")} sont encore ouvertes`;
      expect(crew.activityRows("fr").at(-1)?.text).toBe(
        `Impossible de fusionner pour le moment : ${reason}. Cette approbation couvre uniquement la version vérifiée. Vérifiez toute nouvelle version et proposez-la à nouveau pour approbation.`,
      );
      const raw = crew.activityRows().at(-1);
      await annotate(
        `Held Activity row: ${JSON.stringify(raw)}; writes: ${JSON.stringify(batch.sent)}`,
      );
    },
  );

  it("keeps ordinary moved-approval guidance in Activity", async () => {
    const batch = await onBatch();
    const crew = await onCard(batch);
    await crew.check({ pull: PULL });
    const click = await crew.card("named");
    const requestMerge = vi.spyOn(crew.supervisor.settling.kept, "requestMerge");
    batch.setHead(LATER);
    click();
    await requestMerge.mock.results[0]?.value;
    expect(crew.activity().join("\n")).toContain(
      "Your merge is kept and runs once its crewmate shows the work is still what you approved",
    );
    expect(batch.sent).toEqual([]);
  });

  it("keeps the review originally offered when showing the same saved story again", async () => {
    const batch = await onBatch();
    const crew = await onCard(batch);
    await crew.check({ pull: PULL, mergeCommit: HEAD });
    await crew.emit("story");
    const reviewId = crew.record()?.delivery?.checkTarget?.id;
    expect(reviewId).toBeTruthy();
    const offerId = crew.shown()?.offerId;
    expect(offerId).toBeTruthy();
    await crew.check({ pull: PULL, mergeCommit: HEAD });
    expect(crew.record()?.delivery?.checkTarget?.id).not.toBe(reviewId);
    await crew.emit("story");
    expect(crew.shown()?.offerId).toBe(offerId);
    const click = await crew.readyCard();
    const requested = vi.spyOn(crew.supervisor.settling.kept, "requestMerge");
    click();
    await requested.mock.results[0]?.value;
    expect(requested).toHaveBeenCalledWith(expect.any(String), reviewId, false, "continue");
    expect(batch.stub.merges()).toMatchObject([{ number: PULL, sha: HEAD, method: "merge" }]);
  });

  it("checks the reviewed base's rules even if the story read briefly reports another base", async ({
    annotate,
  }) => {
    const batch = await onBatch();
    const crew = await onCard(batch);
    await crew.check({ pull: PULL, mergeCommit: HEAD });
    const click = await crew.card("story");
    batch.storyBases.length = 0;
    batch.rulesBases.length = 0;
    batch.setUnavailable("story-retargeted");
    const requested = vi.spyOn(crew.supervisor.settling.kept, "requestMerge");
    click();
    const outcome = await requested.mock.results[0]?.value;
    expect(batch.storyBases).toContain("main");
    expect(batch.rulesBases).toEqual(["main"]);
    expect(outcome).toMatchObject({ ok: false });
    expect(batch.sent).toEqual([]);
    await annotate(
      `Story read returned maintenance; rules read: ${batch.rulesBases.join(", ")}; requests: ${JSON.stringify(batch.sent)}`,
    );
  });

  it("preserves the required method when unrelated reviews evict the pin", async () => {
    const batch = await onBatch();
    await batch.check();
    const original = batch.selected();
    for (let number = PULL + 1; number <= PULL + 8; number++) {
      batch.stub.serveNumbered({
        number,
        branch: `maintenance/update-${number}`,
        title: "Update maintenance release",
        headSha: LATER,
      });
      await batch.service.checkTool.checkForCrew(taskId, { pull: number });
    }
    expect(
      batch.tasks.get(taskId)?.delivery?.mergeReviews?.some((item) => item.id === original),
    ).toBe(false);
    expect
      .soft(
        await batch.service.checkTool.checkForCrew(taskId, {
          pull: PULL,
          skipRules: { headSha: HEAD, method: "squash" },
        }),
      )
      .toContain("requires a merge commit");
    expect(await batch.service.checkTool.checkForCrew(taskId, { pull: PULL })).toContain(
      "Offer only a merge commit",
    );
    expect(batch.sent).toEqual([]);
  });

  it.each(["", HEAD.slice(0, 12), LATER])(
    "refuses to select a batch at an unchecked head (%s)",
    async (head) => {
      const batch = await onBatch();
      expect(await batch.check(head)).toMatch(/Merge review refused:.*(?:full|checked) head/);
      expect(batch.sent).toEqual([]);
    },
  );

  it.each(["", LATER])("refuses a head missing or moved after selection (%s)", async (head) => {
    const batch = await onBatch();
    await batch.check();
    batch.setHead(head);
    expect((await batch.click()).ok).toBe(false);
    expect(batch.sent).toEqual([]);
  });

  it.each(["settings", "rules", "malformed-rules", "malformed-methods", "retargeted"] as const)(
    "sends nothing when GitHub does not report the %s",
    async (what) => {
      const batch = await onBatch();
      await batch.check();
      batch.setUnavailable(what);
      expect((await batch.click()).ok).toBe(false);
      expect(batch.sent).toEqual([]);
    },
  );

  it("does not settle for squash or rebase when the merge button is turned off", async () => {
    const batch = await onBatch();
    await batch.check();
    batch.stub.setMergeButtons({ merge: false, squash: true, rebase: true });
    expect((await batch.click()).ok).toBe(false);
    expect(batch.sent).toEqual([]);
  });

  it("does not send when the base rule requires linear history", async () => {
    const batch = await onBatch();
    await batch.check();
    batch.stub.setRulesets([
      {
        id: 12,
        name: "Linear history",
        bypass: "never",
        rules: [{ type: "required_linear_history" }],
      },
    ]);
    expect((await batch.click()).ok).toBe(false);
    expect(batch.sent).toEqual([]);
  });

  it("does not enter a host queue, even when its method is merge", async () => {
    const batch = await onBatch();
    await batch.check();
    batch.stub.setRulesets([
      {
        id: 12,
        name: "Release queue",
        bypass: "never",
        rules: [{ type: "merge_queue", parameters: { merge_method: "MERGE" } }],
      },
    ]);
    expect((await batch.click()).ok).toBe(false);
    expect(batch.sent).toEqual([]);
  });

  it.for(["raced-queue", "raced-head"] as const)(
    "sends no alternate request on a late refusal (%s)",
    async (what, { annotate }) => {
      const batch = await onBatch();
      await batch.check();
      batch.setUnavailable(what);
      const outcome = await batch.click();
      expect(outcome.ok).toBe(false);
      expect(batch.sent).toEqual([
        {
          method: "PUT",
          path: `${PR}/merge`,
          body: { sha: HEAD, merge_method: "merge", commit_title: TITLE, commit_message: "" },
        },
      ]);
      await annotate(
        `GitHub refusal: ${outcome.text}; outbound requests: ${JSON.stringify(batch.sent)}`,
      );
    },
  );

  it("does not send after the captain withdraws the kept approval during the merge settings read", async ({
    annotate,
  }) => {
    const batch = await onBatch();
    const crew = await onCard(batch);
    await crew.check({ pull: PULL, mergeCommit: HEAD });
    const click = await crew.card("named");
    const kept = crew.supervisor.settling.kept;
    const requested = vi.spyOn(kept, "requestMerge");
    let revoked = false;
    batch.onSettings(() => {
      const record = crew.record();
      if (record?.delivery?.mergeAuthorization?.status === "standing")
        revoked = crew.supervisor.settling.approvals.revokeMergeAuthorization(
          record.id,
          "The captain withdrew the merge approval",
        );
    });
    click();
    const outcome = await requested.mock.results[0]?.value;
    expect(revoked).toBe(true);
    expect(crew.record()?.delivery?.mergeAuthorization?.status).toBe("revoked");
    expect(outcome).toMatchObject({ ok: false, stop: "withdrawn" });
    expect(batch.sent).toEqual([]);
    await annotate(
      `Approval outcome: ${outcome?.text}; outbound requests: ${JSON.stringify(batch.sent)}`,
    );
  });

  it("does not carry approval from the checked head to a repaired head", async () => {
    const batch = await onBatch();
    await batch.check();
    batch.setHead(LATER);
    const outcome = await batch.click({
      head: LATER,
      prNumber: PULL,
      unattended: false,
      beforeDispatch: () => undefined,
    });
    expect(outcome).toMatchObject({ ok: false, stop: "moved" });
    expect(batch.sent).toEqual([]);
  });

  it("does not use an older ordinary review once the batch requires a merge commit", async () => {
    const batch = await onBatch();
    await batch.service.checkTool.checkForCrew(taskId, { pull: PULL });
    const ordinary = batch.selected();
    await batch.check();
    expect(await batch.service.reviews.reviewGate(taskId, ordinary)).toMatch(
      /pinned merge-commit review/,
    );
    expect(await batch.service.reviews.mergeReview(taskId, ordinary)).toMatchObject({ ok: false });
    expect(batch.sent).toEqual([]);
  });

  it("does not send if required checks no longer pass", async () => {
    const batch = await onBatch();
    await batch.check();
    batch.stub.setChecks([{ name: "linux-checks", status: "completed", conclusion: "failure" }]);
    expect((await batch.click()).ok).toBe(false);
    expect(batch.sent).toEqual([]);
  });
});

it("does not let an older home silently turn a pinned batch into an ordinary merge review", async () => {
  const tasks = new PlacedTasks(scratchDir("pinned-merge-commit-"));
  const folders = tasks.ensure(taskId);
  let homeChanges: string[] = [];
  const received: unknown[] = [];
  const asks: TaskAsks = {
    task: taskId,
    call: async (channel, fields) => {
      expect(channel).toBe("inf:work:check-change");
      const [request] = WORK_TOOL_REQUESTS["inf:work:check-change"].request.parse([
        { task: taskId, ...fields },
      ]);
      received.push(request.input);
      return { text: "Merge review prepared." };
    },
    withDeadline: (_channel, run, signal) => run(signal ?? new AbortController().signal),
    log: () => {},
  };
  const { onCheckChange } = toolCallbacks(asks, folders, { tasks, homeChanges: () => homeChanges });
  if (!onCheckChange) throw new Error("no check command was bound");

  expect(await onCheckChange({ pull: PULL, mergeCommit: HEAD })).toMatch(
    /No merge review was prepared/,
  );
  expect(received).toEqual([]);
  homeChanges = ["pinned-merge-commit"];
  await onCheckChange({ pull: PULL, mergeCommit: HEAD });
  expect(received).toEqual([{ pull: PULL, mergeCommit: HEAD }]);
});
