import { validateToolArguments } from "@earendil-works/pi-ai";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { bashQuote } from "../../../tests/helpers/generatedCalls";
import { TASK_AXI_COMMAND } from "../axi/appToolRegistry";
import { seatCommandTool } from "../axi/seatCommands";
import { claudeToolsOf } from "../claude/claudeTaskTools";
import { type CrewDelegate, createCrewTools } from "./crewTools";
import { piToolsOf } from "./toolSpec";

// The approved closing-note plan requires malformed references not to block any runtime's close:
// a typed tool on Pi or Claude, or the first mate's command line.
it("passes omitted, valid and malformed pairs through the real tool adapters and command line", async () => {
  const url = "https://github.com/infinitary-labs/infinitary-apps/issues/491";
  for (const links of [
    undefined,
    null,
    { label: "#491", url },
    [{ label: "#491", url }],
    [null, { label: "#491", url: 491 }],
  ]) {
    for (const runtime of ["pi", "claude", "command"] as const) {
      const closeDone = vi.fn(
        async (_id: string, _input: Parameters<CrewDelegate["closeDone"]>[1]) => ({
          text: "Closed.",
        }),
      );
      const tools = createCrewTools({ closeDone } as unknown as CrewDelegate);
      const input = {
        task_id: "SCR-1",
        mode: "done",
        why: "finished",
        evidence: "Published",
        closing_sentence: "Published #491.",
        ...(links !== undefined ? { closing_links: links } : {}),
      };
      if (runtime === "pi") {
        const tool = piToolsOf(tools).find((item) => item.name === "settle_task");
        if (!tool) throw new Error("Missing Pi settle tool");
        const args = validateToolArguments(
          tool as never,
          { type: "toolCall", id: "close", name: "settle_task", arguments: input } as never,
        );
        await tool.execute("close", args, undefined, undefined, {} as never);
      } else if (runtime === "command") {
        const line = [
          `${TASK_AXI_COMMAND} settle --task-id SCR-1 --mode done --why finished`,
          `--evidence Published --closing-sentence ${bashQuote(input.closing_sentence)}`,
          ...(links !== undefined
            ? [`--closing-links-json ${bashQuote(JSON.stringify(links))}`]
            : []),
        ].join(" ");
        await seatCommandTool(tools).run({ command: line });
      } else {
        const tool = claudeToolsOf(tools).find((item) => item.name === "settle_task");
        if (!tool) throw new Error("Missing Claude settle tool");
        const args = z.object(tool.inputSchema as Record<string, z.ZodType>).parse(input);
        await tool.handler(args as never, {});
      }
      expect(closeDone).toHaveBeenCalledOnce();
      expect(closeDone).toHaveBeenCalledWith(
        "SCR-1",
        expect.objectContaining({
          why: "finished",
          evidence: "Published",
          closingSentence: "Published #491.",
          ...(!Array.isArray(links)
            ? {}
            : {
                closingLinks:
                  links[0] === null ? [{ label: "#491", url: "" }] : [{ label: "#491", url }],
              }),
        }),
      );
      if (!Array.isArray(links))
        expect(closeDone.mock.calls[0]?.[1]).not.toHaveProperty("closingLinks");
    }
  }
});
