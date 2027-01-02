import { diffTaskBoards, type TaskBoard } from "@shared/tasks";
import { expect, test } from "vitest";
import { commands } from "vitest/browser";

/**
 * A phone's card that reads live is handed the computer's updates as one list in the order they came (docs/ios.md,
 * "Cards on the phone"), by the iPhone's `CardWebHost` and Android's `CardBody` alike. The page runs as the phone's web
 * view holds it, beside a stand-in for the phone's native code and computer.
 */

/** The phone's answer to the page's ask for its scripts' hashes, as CardBody.kt and CardWebView.swift give it. */
async function scriptHash(script: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script));
  return `sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`;
}

const drawn = () =>
  commands.evaluateInFrame(
    { title: "Card body" },
    (() => document.querySelector("[data-board]")?.textContent).toString(),
  );

test("a phone's live card draws every update of a list handed to it, in order, with no new ask", async () => {
  const board = (seq: number): TaskBoard => ({ seq, at: seq, projects: [], tasks: [], links: [] });
  const asked: string[] = [];
  window.webkit = {
    messageHandlers: {
      cardHost: {
        postMessage: async (message) => {
          const ask = message as { type: string; scripts?: string[]; channel?: string };
          if (ask.type === "hash") return Promise.all((ask.scripts ?? []).map(scriptHash));
          if (ask.type !== "ask" || !ask.channel) return null;
          asked.push(ask.channel);
          return { json: JSON.stringify(ask.channel === "inf:tasks:board" ? board(1) : []) };
        },
      },
    },
  };
  await import("../../ios/Infinitary/CardRuntime/cardHost");
  void window.phoneCard.mount({
    body: `<p data-board>waiting</p><script>inf.subscribe("tasks.board", {}, function (board) {
      document.querySelector("[data-board]").textContent = "board " + board.seq;
    });</script>`,
    reads: ["tasks.board"],
    theme: "dark",
    fill: [],
    readOnly: false,
    actions: [],
    width: "wide",
    privateSites: [],
  });
  await expect.poll(drawn).toBe("board 1");

  // The last follows from the one before it, so a page that heard them in another order would ask for the board again.
  const before = asked.length;
  window.phoneCard.pushes([
    { channel: "inf:tasks", payload: board(2) },
    { channel: "inf:tasks:delta", payload: diffTaskBoards(board(2), board(3)) },
  ]);
  await expect.poll(drawn).toBe("board 3");
  expect(asked.slice(before)).toEqual([]);
});
