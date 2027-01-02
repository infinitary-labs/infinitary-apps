import type { CaptainInputPlace } from "../devices/captainPlaces";
import type { MessageFile } from "../overflow";
import type { ProjectFilter } from "./projectFilter";
import type { TagSuggestionFacts } from "./tagSuggestionNote";

/** What one of the person's turns carries into `FirstmateAgent.converse`. */
export type TurnPayload =
  | string
  | {
      text?: string;
      /** Readable receipt when the model needs a more detailed card projection. */
      receipt?: string;
      /** Set only at the trusted new-input boundary, before decoration. */
      captainText?: string | undefined;
      messageFiles?: MessageFile[];
      images?: Array<{ mimeType: string; data: string; name?: string }>;
      visibleCardId?: string;
      /** The sender shows that card in front of the person. */
      cardInFront?: boolean | undefined;
      /** The task the open record card points at (P4); a hint like the card. */
      taskId?: string;
      /**
       * A captain reply on the Firstmate's own card (cards-as-threads
       * phase 2): this card IS the topic, not a maybe-hint.
       */
      aboutCardId?: string;
      /** The number of the line that reply was saved as in the card's thread (INF-6115 piece 3). */
      aboutLine?: number;
      /**
       * A past card shown on the stage (FI3-579): a closed card the captain is
       * reading as history. Context like the visible card, never the topic.
       */
      pastCardId?: string;
      /** The message this one sends again: Ask again on the answer-delivery notice. */
      retryOf?: string;
      /** The newest message, which this one replaces and takes back (docs/task-capture.md). */
      replaces?: string;
      /** The message's project filter; null says none, absent keeps the last (docs/project-focus.md). */
      projectFilter?: ProjectFilter | null;
      /** Set only by the home's Suggest tags press (docs/task-tags.md, "Suggesting tags"). */
      tagSuggestion?: TagSuggestionFacts;
      /** Where the captain wrote from (docs/devices.md, "Where the captain is"); absent with one computer. */
      captainPlace?: CaptainInputPlace;
      /** Spoken on a call (docs/live-voice.md); set only by the call's bridge. */
      spoken?: true;
      /** The call's turn it was spoken in (docs/live-voice.md, "Turns"); set only by the call. */
      callTurn?: string;
      /** Hears the message's id once it is saved, before anything else runs. */
      onAsk?: (askId: string) => void;
    };
