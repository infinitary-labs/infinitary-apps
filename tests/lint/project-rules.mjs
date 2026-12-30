import { matchesGlob } from "node:path";

const E2E = /(?:^|\/)tests\/e2e\//;
const SPEC = /(?:^|\/)tests\/e2e\/[^/]*\.spec\.ts$/;
const name = (c) => (c.filename ?? c.getFilename()).replaceAll("\\", "/");
const text = (c, n) => (c.sourceCode ?? c.getSourceCode()).getText(n);
const all = (re) => new RegExp(`^(?:${re.source})$`, re.flags);
const isString = (n) => n?.type === "Literal" && typeof n.value === "string";
const isRegex = (n) => n?.type === "Literal" && n.regex !== undefined;
const isTemplate = (n) => n?.type === "TemplateLiteral" || n?.type === "TaggedTemplateExpression";
const method = (n) =>
  n.callee.type === "MemberExpression" &&
  !n.callee.computed &&
  n.callee.property.type === "Identifier"
    ? n.callee.property.name
    : undefined;
const rule = (message, on, create) => ({
  meta: { type: "problem", schema: [] },
  create: (c) =>
    on(name(c)) ? create(c, (node, detail = message) => c.report({ node, message: detail })) : {},
});
/** Visits strings, templates and, when asked, regular expressions, as Biome's literal nodes. */
const literals = (seen, regex) => ({
  Literal(n) {
    if (isString(n) || (regex && isRegex(n))) {
      const p = n.parent;
      if (
        p?.type === "ImportDeclaration" ||
        p?.type === "ExportNamedDeclaration" ||
        p?.type === "ExportAllDeclaration"
      )
        return;
      if (p?.type === "JSXAttribute" || p?.type === "TSLiteralType") return;
      seen(n);
    }
  },
  TemplateLiteral(n) {
    seen(n);
  },
});
const source = (seen) => ({
  ImportDeclaration: (n) => seen(n.source, n),
  ExportNamedDeclaration: (n) => n.source && seen(n.source, n),
  ExportAllDeclaration: (n) => seen(n.source, n),
  ImportExpression: (n) => seen(n.source, n),
});

const BOX =
  /(?:width|height|\bleft\b|\bright\b|\btop\b|\bbottom\b|\.x\b|\.y\b|rect|box|figure|stage|rail|frame|size|offset|client|scroll|gap)/i;
const EQUAL = new Set(["toEqual", "toStrictEqual", "toMatchObject"]);
const MEASURES = new Set([
  "toBe",
  "toEqual",
  "toStrictEqual",
  "toBeCloseTo",
  "toBeLessThan",
  "toBeLessThanOrEqual",
  "toBeGreaterThan",
  "toBeGreaterThanOrEqual",
]);
const NUMBER = /^(?:-?(?:\d{2,}|\d{1,3}(?:_\d{3})+)(?:\.\d+)?)$/;
const LIST = /^(?:\[\s*-?\d{2,}(?:\.\d+)?(?:\s*,\s*-?\d+(?:\.\d+)?)*\s*,?\s*\])$/;
const SUM = /^[\s\S]*(?:\+|-)\s*\d{2,}(?:\.\d+)?$/;
const CONSTANT = /^[A-Z][A-Z_]+(?:\.[a-zA-Z0-9_]+)*$/;
const SELECTORS = new Set([
  "locator",
  "querySelector",
  "querySelectorAll",
  "closest",
  "matches",
  "waitForSelector",
]);

// Biome 2.5.8's JSX check accepts both base and related HTML elements. In particular,
// explicit status, image, and composite-widget roles are not instructions to change the markup.
const SEMANTIC_ELEMENTS = new Map(
  Object.entries({
    article: ["article"],
    banner: ["header"],
    blockquote: ["blockquote"],
    button: ["button"],
    caption: ["caption", "figcaption", "legend"],
    cell: ["td"],
    checkbox: ["input"],
    code: ["code"],
    columnheader: ["th"],
    complementary: ["aside"],
    contentinfo: ["footer"],
    deletion: ["del", "s"],
    emphasis: ["em"],
    figure: ["figure"],
    form: ["form"],
    grid: ["table"],
    gridcell: ["td"],
    group: ["fieldset"],
    heading: ["h1", "h2", "h3", "h4", "h5", "h6"],
    insertion: ["ins"],
    link: ["a", "link"],
    list: ["ol", "ul"],
    listitem: ["li"],
    main: ["main"],
    meter: ["meter"],
    navigation: ["nav"],
    paragraph: ["p"],
    radio: ["input"],
    region: ["section"],
    row: ["tr"],
    rowgroup: ["tbody", "tfoot", "thead"],
    rowheader: ["th"],
    search: ["search"],
    searchbox: ["input"],
    separator: ["hr"],
    strong: ["strong"],
    subscript: ["sub", "sup"],
    superscript: ["sub", "sup"],
    table: ["table"],
    term: ["dfn"],
    textbox: ["input", "textarea"],
    time: ["time"],
  }),
);
const SEMANTIC_ATTRIBUTES = new Map([
  ["checkbox", ["input", "type", "checkbox"]],
  ["columnheader", ["th", "scope", "col"]],
  ["radio", ["input", "type", "radio"]],
  ["rowheader", ["th", "scope", "row"]],
  ["searchbox", ["input", "type", "search"]],
  ["textbox", ["input", "type", "text"]],
]);
const ROLES_WITHOUT_NATIVE_REQUIREMENT = new Set([
  "alert",
  "alertdialog",
  "application",
  "combobox",
  "definition",
  "dialog",
  "directory",
  "document",
  "feed",
  "generic",
  "img",
  "listbox",
  "log",
  "marquee",
  "math",
  "menu",
  "menubar",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "none",
  "note",
  "option",
  "presentation",
  "progressbar",
  "radiogroup",
  "scrollbar",
  "slider",
  "spinbutton",
  "status",
  "switch",
  "tab",
  "tablist",
  "tabpanel",
  "timer",
  "toolbar",
  "tooltip",
  "tree",
  "treegrid",
  "treeitem",
]);

function jsxAttribute(node, name) {
  const attr = node.attributes.find((a) => a.type === "JSXAttribute" && a.name.name === name);
  const value =
    attr?.value?.type === "JSXExpressionContainer" ? attr.value.expression : attr?.value;
  if (isString(value)) return value.value;
  if (value?.type === "TemplateLiteral" && value.expressions.length === 0)
    return value.quasis[0].value.cooked;
  return undefined;
}

export default {
  meta: { name: "project" },
  rules: {
    "semantic-elements": rule(
      "Use the semantic element for this explicit role.",
      () => true,
      (_context, report) => ({
        JSXOpeningElement(node) {
          if (node.name.type !== "JSXIdentifier" || !/^[a-z][a-z0-9]*$/.test(node.name.name))
            return;
          const role = jsxAttribute(node, "role")
            ?.trim()
            .split(/\s+/)
            .find(
              (name) => SEMANTIC_ELEMENTS.has(name) || ROLES_WITHOUT_NATIVE_REQUIREMENT.has(name),
            );
          const elements = SEMANTIC_ELEMENTS.get(role);
          if (!elements) return;
          const element = node.name.name;
          const required = SEMANTIC_ATTRIBUTES.get(role);
          if (
            elements.includes(element) &&
            (required?.[0] !== element || jsxAttribute(node, required[1]) === required[2])
          )
            return;
          const choices = elements.map((tag) =>
            tag === required?.[0] ? `<${tag} ${required[1]}="${required[2]}">` : `<${tag}>`,
          );
          report(node.name, `Use ${choices.join(" or ")} for role="${role}".`);
        },
      }),
    ),
    "restricted-imports": {
      meta: {
        type: "problem",
        schema: [
          {
            type: "object",
            properties: {
              patterns: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    group: { type: "array", items: { type: "string" } },
                    message: { type: "string" },
                  },
                  required: ["group", "message"],
                },
              },
            },
            required: ["patterns"],
          },
        ],
      },
      create(c) {
        const [{ patterns }] = c.options;
        return source((node) => {
          if (!isString(node)) return;
          const broken = patterns.find(({ group }) =>
            group.some((glob) => matchesGlob(node.value, glob)),
          );
          if (broken) c.report({ node, message: broken.message });
        });
      },
    },
    "e2e-bare-focus": rule(
      "A bare focus() returns before focus has landed, and the key pressed next goes where focus still is. Use focusOn(target), or pressKey(target, key) to press on it, from tests/e2e/windowKeys.ts: they wait until the target holds the window's focus (docs/e2e-contracts.md, Input waits for focus).",
      (f) => SPEC.test(f),
      (c, report) => ({
        AwaitExpression(n) {
          if (n.argument.type === "CallExpression" && method(n.argument) === "focus")
            report(n.argument.callee.object);
        },
      }),
    ),
    "e2e-feed-line-prose": rule(
      "A feed line's composed words are its writer's to change and its unit tests' to pin. Find a task's line by its hooks - reportLine(page, key) and its siblings in tests/e2e/rails.ts - and a line no task wrote by its writer's own words, imported: feedLineOf(page, event), an action's done words or the composer called with this spec's data (docs/testing.md, the e2e assertion contract).",
      (f) => E2E.test(f),
      (c, report) => ({
        CallExpression(n) {
          if (
            n.callee.type !== "Identifier" ||
            n.callee.name !== "feedLine" ||
            n.arguments.length !== 2
          )
            return;
          const t = n.arguments[1];
          const built =
            t.type === "NewExpression" &&
            t.callee.name === "RegExp" &&
            (isString(t.arguments[0]) || isTemplate(t.arguments[0]));
          if (isString(t) || isTemplate(t) || isRegex(t) || built) report(t);
        },
      }),
    ),
    "e2e-firstmate-pose": rule(
      "The first mate's pose reads idle before a turn has started as well as after it ended. Wait for its answer with askFirstmate(page, text) (tests/e2e/lastTurn.ts), or for its turn to end with waitForFirstmateIdle(page) (tests/e2e/crew.ts) (docs/testing.md, the e2e assertion contract).",
      (f) => E2E.test(f) && !/tests\/e2e\/(?:crew\.ts|phase1-shell\.spec\.ts)$/.test(f),
      (c, report) =>
        literals((n) => {
          const t = text(c, n);
          if (/(?:First mate|Firstmate) - (?:[a-z]|\$\{)/.test(t)) report(n);
        }, true),
    ),
    "e2e-frame-door": rule(
      "A frame is read through the door in tests/e2e/frames.ts (cardBody, panelBody, bodyIn, shownCardFrame, recordFrame, ...), which selects it only once its page has drawn; a spec that names frameLocator or contentFrame reads the empty first document (docs/e2e-contracts.md, Frames are read through the door).",
      (f) => SPEC.test(f),
      (c, report) => ({
        ...literals((n) => {
          if (/\biframe\b/.test(text(c, n))) report(n);
        }, false),
        CallExpression(n) {
          const m = method(n);
          if (m === "frameLocator" || m === "contentFrame") report(n.callee.property);
        },
      }),
    ),
    "e2e-layout-state": rule(
      "A layout-state hook repeats a rendering decision, not a user result. Exercise the control or check containment and overlap through tests/e2e/layout.ts; exact layout belongs in focused tests (docs/testing.md, the e2e assertion contract).",
      (f) => E2E.test(f),
      (c, report) =>
        literals((n) => {
          if (
            /data-rails-folded|data-card-width|data-stage-rate|data-side-panel-size/.test(
              text(c, n),
            )
          )
            report(n);
        }, true),
    ),
    "e2e-measured-box": rule(
      "A measured length repeats layout pixels.",
      (f) => E2E.test(f),
      (c, report) => ({
        CallExpression(n) {
          const m = method(n);
          if (m === undefined || n.arguments.length === 0) return;
          const first = n.arguments[0];
          if (
            EQUAL.has(m) &&
            first.type === "ObjectExpression" &&
            first.properties.some(
              (p) =>
                p.type === "Property" &&
                /^(?:x|y|left|right|top|bottom|width|height)$/.test(text(c, p.key)) &&
                /^-?[1-9]\d+(?:\.\d+)?$/.test(text(c, p.value)),
            )
          ) {
            report(
              first,
              "A box equal to a hard-coded rect restates one window's measurements. Assert containment, no overflow or no overlap through tests/e2e/layout.ts; exact geometry belongs in focused tests.",
            );
            return;
          }
          if (MEASURES.has(m)) {
            const t = text(c, first);
            if (
              (/\d/.test(t) && (NUMBER.test(t) || LIST.test(t) || SUM.test(t))) ||
              CONSTANT.test(t)
            ) {
              const call = text(c, n.callee.object);
              if (
                BOX.test(call) &&
                !/new Set\(/.test(call) &&
                !/\.natural(?:Width|Height)/.test(call)
              )
                report(
                  first,
                  "A measured length or tolerance repeats layout pixels, even when imported from the product. Assert containment, no overflow or no overlap through tests/e2e/layout.ts; exact geometry belongs in focused tests.",
                );
            }
            return;
          }
          if (m === "abs" && n.callee.object.name === "Math" && n.arguments.length === 1) {
            if (BOX.test(text(c, first)))
              report(
                first,
                "A measured gap reconstructed with Math.abs repeats layout arithmetic. Assert containment, no overflow or no overlap through tests/e2e/layout.ts; exact geometry belongs in focused tests.",
              );
            return;
          }
          if (
            m === "toHaveCSS" &&
            n.arguments.length >= 2 &&
            /[0-9]px/.test(text(c, n.arguments[1]))
          )
            report(
              n.arguments[1],
              "A pixel toHaveCSS expectation repeats a stylesheet size. Exercise the control or check containment and overlap through tests/e2e/layout.ts; exact styling belongs in focused tests.",
            );
        },
      }),
    ),
    "e2e-model-id-literal": rule(
      "A model id typed into a spec breaks the day a provider ships a model. Read it from the product's table - STARTER_SLOTS or CLAUDE_MODELS - so the catalog moves in one place (docs/testing.md, the e2e assertion contract).",
      (f) =>
        E2E.test(f) &&
        !/tests\/e2e\/(?:model-lists|decision-models|phase5-model-catalog)\.spec\.ts$/.test(f),
      (c, report) =>
        literals((n) => {
          if (
            /\b(?:claude-(?:fable|opus|sonnet|haiku)-\d|gpt-\d|grok-\d|gemini-\d|kimi-k\d)/i.test(
              text(c, n),
            )
          )
            report(n);
        }, true),
    ),
    "e2e-no-ms-budgets": rule(
      "A duration budget in an end-to-end spec measures the host, not the app. Assert an order or the work on the page's own clock, or report the number through tests/e2e/perf.ts (graded only on a perf run).",
      (f) => E2E.test(f) && !/tests\/e2e\/perf\.ts$/.test(f),
      (c, report) => ({
        CallExpression(n) {
          const m = method(n);
          if (
            (m === "toBeLessThan" || m === "toBeLessThanOrEqual") &&
            n.arguments.length === 1 &&
            /^[A-Z0-9_]*_MS$/.test(text(c, n.arguments[0]))
          )
            report(n.arguments[0]);
        },
      }),
    ),
    "e2e-run-evidence-path": rule(
      "A fixed path in test-results/ is shared by every run of the working copy, so a second run overwrites this one's evidence. Save it with test.info().outputPath(name), in the run's own directory (docs/testing.md, \"Per-run e2e evidence\").",
      (f) => E2E.test(f) && !/tests\/e2e\/runEvidence\.ts$/.test(f),
      (c, report) =>
        literals((n) => {
          if (all(/["'`](?:\.\/)?test-results(?:["'`]|\/[\s\S]*)/).test(text(c, n))) report(n);
        }, false),
    ),
    "e2e-scenario-imports": rule(
      "A scenario file is imported only by a journey that names it or by another scenario: a shared helper that imports one puts it under every journey, so an edit to it runs them all. Import it in the spec and pass it to launchApp({ scenarios }) or startMockProvider({ scenarios }) (docs/testing.md, A journey's own scenarios).",
      (f) => E2E.test(f) && !/\.spec\.ts$/.test(f) && !/tests\/e2e\/scenarios\//.test(f),
      (c, report) =>
        source((s) => {
          if (all(/["'`](?:\.\/|(?:\.\.\/)+)(?:e2e\/)?scenarios\/[^"'`]*["'`]/).test(text(c, s)))
            report(s);
        }),
    ),
    "e2e-structural-selectors": rule(
      "Find it by a data-* hook, a name or a role.",
      (f) => E2E.test(f),
      (c, report) => ({
        CallExpression(n) {
          const m = method(n);
          if (!SELECTORS.has(m) || n.arguments.length === 0) return;
          const t = text(c, n.arguments[0]);
          // The Grit bare-tag pattern matched only a plain, untyped member call.
          const bare =
            (m === "querySelector" || m === "querySelectorAll") &&
            !n.optional &&
            !n.callee.optional &&
            !n.typeArguments &&
            n.arguments.length === 1 &&
            /^["'`][a-z][a-z0-9-]*(?:\s*[ >+~,]\s*[a-z][a-z0-9-]*)*["'`]$/.test(t);
          if (bare)
            report(
              n.arguments[0],
              "A bare-tag query takes whichever element of that tag comes first, so it silently moves when the page grows another. Find it by a data-* hook, a name or a role (docs/testing.md, the e2e assertion contract).",
            );
          else if (
            t.includes(".") &&
            /^["'`](?:[^["'`.]|\[[^\]]*\])*\.[A-Za-z_-][\s\S]*["'`]$/.test(t)
          )
            report(
              n.arguments[0],
              "A class names a look, not a fact, and a restyle renames it. Find the element by a data-* hook or a role (docs/testing.md, the e2e assertion contract).",
            );
        },
      }),
    ),
    "e2e-text-lookup": rule(
      "Find by place, not by words.",
      (f) => E2E.test(f),
      (c, report) => ({
        CallExpression(n) {
          const m = method(n);
          if (n.arguments.length === 0) return;
          const on = n.callee.object;
          const page =
            on &&
            ((on.type === "Identifier" && on.name === "page") ||
              (on.type === "MemberExpression" && !on.computed && on.property.name === "page"));
          const a = n.arguments[0];
          if (
            m === "getByText" &&
            page &&
            (isString(a) || isTemplate(a) || isRegex(a) || /title/i.test(text(c, a)))
          )
            report(
              a,
              "A page-wide lookup by typed words or a card's title also matches the last turn's reply, a record's card line or a drawing the stage holds. Find a card with shownCard(page, title), the pager with pager/pagerAt, a feed line with reportLine and its siblings, and other words imported from their owner inside the region that shows them (docs/e2e-contracts.md, Find by place, not by words).",
            );
          if (
            m === "getByRole" &&
            SPEC.test(name(c)) &&
            /^["']region["']$/.test(text(c, a)) &&
            (page || /^shownEntry\([^)]*\)$|\.locator\(SHOWN_ENTRY\)$/.test(text(c, on)))
          )
            report(
              a,
              "A region found by its name across the page or the stage matches every drawing that carries the name. Find a card with shownCard(page, title) in tests/e2e/stack.ts, and another region through the helper that owns it (docs/e2e-contracts.md, Find by place, not by words).",
            );
        },
      }),
    ),
    "e2e-typed-keys": rule(
      "Keys typed before focus has landed go to whatever held it. Type into a field through typeInto(field, text) in tests/e2e/windowKeys.ts, which waits until the field holds focus, or fill it with fill or pressSequentially (docs/testing.md, the e2e assertion contract).",
      (f) => E2E.test(f) && !/tests\/e2e\/windowKeys\.ts$/.test(f),
      (c, report) => ({
        CallExpression(n) {
          const m = method(n);
          if (
            (m === "type" || m === "insertText") &&
            /^(?:[\s\S]*\.)?keyboard$/.test(text(c, n.callee.object))
          )
            report(n.callee.property);
        },
      }),
    ),
    "folder-watch": rule(
      "Watch a folder through watchFolder (src/core/folderWatch.ts): fs.watch can hold a Mac's main thread while its file change service restarts.",
      (f) =>
        /(?:^|\/)src\//.test(f) && !/src\/core\/folderWatch\.ts$/.test(f) && !/\.test\.ts$/.test(f),
      (c, report) => ({
        ImportDeclaration(n) {
          if (/[{,]\s*(?:type\s+)?watch\s*[,}][\s\S]*from\s+"(?:node:)?fs"/.test(text(c, n)))
            report(n);
        },
      }),
    ),
    "platform-reader": rule(
      "Read the host platform through src/core/platform.ts and the shared platform profile.",
      (f) =>
        /(?:^|\/)src\//.test(f) && !/src\/core\/platform\.ts$/.test(f) && !/\.test\.ts$/.test(f),
      (c, report) => ({
        MemberExpression(n) {
          if (
            !n.computed &&
            n.object.type === "Identifier" &&
            n.object.name === "process" &&
            n.property.name === "platform"
          )
            report(n);
        },
      }),
    ),
    "unit-cohort": rule(
      "A unit test runs in memory: it may not start a child process, drive real git or sleep on a real clock. Fake the dependency or inject a clock, or make the file an integration test - add it to the exclusions of the oxlint configuration's unit-cohort override and give it a budget sized to its measured work (docs/test-cohorts.md).",
      () => true,
      (c, report) => {
        const banned = [
          /["'][^"']*\/helpers\/mergeReviewsHarness(?:\.ts)?["']/,
          /["'](?:node:)?(?:child_process|timers\/promises)["']/,
          /["'](?:\.{1,2}\/|@core\/)(?:[^"']*\/)?(?:git|programThread|forkChildProcess|customApiToken|ssh|sshConnections|relay|dnsSd)(?:\.ts)?["']/,
          /["'][^"']*\/(?:helpers|e2e)\/(?:crewHarnessGit|localMergeTask|computerMoveHome|placedWorld|phoneScene|homeMoveHarness|workTakeoverWorld|handedOverCopy|combineHost|sshServer|remoteLoginHome|projectSeed|knowledgeSeed|usage|savePoints|statusProject)(?:\.ts)?["']/,
        ].map(all);
        const look = (s, whole) => {
          if (whole.importKind === "type" || whole.exportKind === "type") return;
          const t = text(c, s);
          if (
            whole.type === "ImportDeclaration" &&
            /\/affected-phone(?:\.ts)?$/.test(s.value) &&
            whole.specifiers.some(
              (part) =>
                part.type === "ImportSpecifier" &&
                part.importKind !== "type" &&
                ["recordedBatchVersions", "recordedDeletedPractice"].includes(part.imported.name),
            )
          ) {
            report(
              whole,
              "A unit test runs in memory: recordedBatchVersions and recordedDeletedPractice start python3. Hand batchBase a stand-in reader, or make the file an integration test - add it to the exclusions of the oxlint configuration's unit-cohort override and give it a budget sized to its measured work (docs/test-cohorts.md).",
            );
          } else if (banned.some((b) => b.test(t))) report(s);
        };
        return {
          ...source(look),
          CallExpression(n) {
            const required = n.callee.type === "Identifier" && n.callee.name === "require";
            const actual = method(n) === "importActual" && n.callee.object.name === "vi";
            if ((required || actual) && n.arguments.length === 1) look(n.arguments[0], n);
          },
        };
      },
    ),
  },
};
