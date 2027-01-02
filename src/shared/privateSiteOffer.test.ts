import { expect, it } from "vitest";
import { ACTIONS } from "./actions";
import { inLanguage } from "./i18n/current";
import { wordSaid } from "./i18n/said";

// The Private sites decision (docs/task-browser.md): a proxy can choose a
// local destination even when the address the guard checked was not local.
it.each(["example.com", ".corp.example.com"])(
  "explains the proxy's choice of destination before offering to allow %s",
  (site) => {
    const allow = ACTIONS["private-site-allow"];
    const offer = allow.offer?.({ site }, { available: true, sites: [] }, { platform: "darwin" });
    const body = offer?.paragraphs.join(" ");
    expect(body).toContain(site);
    expect(body).toContain("stand-in address");
    expect(body).toContain("computer running the task");
    expect(allow.line).toContain("proxy app");
    expect(allow.line).toContain("stand-in address");
    const translated = inLanguage("zh-Hans", () => offer?.said?.paragraphs.map(wordSaid).join(" "));
    expect(translated).toContain(site);
    expect(translated).toContain("替代地址");
    expect(translated).toContain("运行任务的电脑");
    expect(translated).toContain("私有网站");
  },
);
