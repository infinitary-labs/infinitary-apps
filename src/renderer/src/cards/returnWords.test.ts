import { CARD_REPLY_MAX_CHARS } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../app/store";
import { card, DECIDE, picture, resetShell, settle } from "../app/storeTestKit";
import { offerDictationField } from "../voice/dictationFields";
import { voiceController } from "../voice/voiceController";
import { returnWordsOf } from "./returnWords";

/**
 * What Return control carries from the docked request's field. The captain's
 * choice on INF-4587's review: "Both: the plain limit line and pictures
 * sent as a reply".
 */
describe("returnWordsOf", () => {
  const state = () => useShellStore.getState();
  const ask = card({
    id: "ask",
    status: "ready",
    actions: DECIDE,
    author: "crewmate",
    taskId: "t1",
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetShell();
  });

  it("carries the field's words alone when it holds nothing else", async () => {
    state().applyCards([ask]);
    state().setReplyDraft("ask", "  Signed in.  ");
    expect(await returnWordsOf("ask")).toEqual({ words: "Signed in." });
  });

  // #2389's review: the field shows a recording's words before the last of them are in.
  it("waits for the last dictated words, and holds the return when they cannot be transcribed", async () => {
    state().applyCards([ask]);
    const element = {} as HTMLElement;
    const micAccess = async () => ({ access: "granted" });
    vi.stubGlobal("window", { infinitary: { voice: { micAccess } } });
    vi.stubGlobal("document", { activeElement: element });
    const withdraw = offerDictationField({
      draft: "ask",
      element: () => element,
      read: () => ({ text: state().replyDrafts.ask ?? "", caret: null }),
      write: (text) => state().setReplyDraft("ask", text),
      focus: () => {},
    });
    const start = vi.spyOn(voiceController, "start").mockResolvedValue();
    const finish = vi.spyOn(voiceController, "finish");
    useShellStore.setState({
      view: "home",
      dictation: { enabled: true, key: "AltRight" },
      voiceSupported: true,
      voiceModelReady: true,
    });
    const dictating = async () => {
      state().setReplyDraft("ask", "");
      state().startRecording();
      await settle();
      start.mock.lastCall?.[0].onWords(0, "Signed");
    };
    await dictating();
    finish.mockImplementationOnce(async () => start.mock.lastCall?.[0].onWords(1, "in."));
    expect(await returnWordsOf("ask")).toEqual({ words: "Signed in." });
    await dictating();
    finish.mockRejectedValueOnce(new Error("whisper failed"));
    expect(await returnWordsOf("ask")).toEqual({ held: true });
    withdraw();
  });

  it("holds the return with a plain line when the words are past a reply's limit", async () => {
    const reply = vi.fn();
    vi.stubGlobal("window", { infinitary: { cards: { reply } } });
    state().applyCards([ask]);
    state().setReplyDraft("ask", "a".repeat(CARD_REPLY_MAX_CHARS + 1));
    state().attachReplyImages("ask", [picture("page")]);
    expect(await returnWordsOf("ask")).toEqual({ refusal: m.cardBrowserReturnWordsTooLong() });
    expect(reply).not.toHaveBeenCalled();
  });

  it("sends a picture with its words as an ordinary reply first, so the return carries none", async () => {
    const reply = vi.fn(async (cardId: string, _payload: unknown) => ({ cardId, messages: [] }));
    vi.stubGlobal("window", { infinitary: { cards: { reply } } });
    state().applyCards([ask]);
    state().setReplyDraft("ask", "This is the form I see.");
    state().attachReplyImages("ask", [picture("page")]);
    expect(await returnWordsOf("ask")).toEqual({ words: "" });
    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply.mock.calls[0]?.[1]).toMatchObject({
      text: "This is the form I see.",
      images: [{ mimeType: "image/png", data: "page" }],
    });
  });

  it("keeps the browser when the reply is refused, the field as it was", async () => {
    const reply = vi.fn(async () => {
      throw new Error("Card is closed");
    });
    vi.stubGlobal("window", { infinitary: { cards: { reply } } });
    state().applyCards([ask]);
    state().setReplyDraft("ask", "Look at this.");
    state().attachReplyImages("ask", [picture("page")]);
    expect(await returnWordsOf("ask")).toEqual({ held: true });
    expect(state().replyDrafts.ask).toBe("Look at this.");
  });
});
