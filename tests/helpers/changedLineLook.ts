/** What the change reader drew, and what the app's own tokens make of each part of it. */
export type ChangeLook = {
  drawn: Record<string, string>;
  own: Record<string, string>;
  /** The least contrast of any word in a changed line with the ground painted under it. */
  least: number;
  /** How many changed lines, and words marked as changed in them, that least was read over. */
  read: { lines: number; words: number };
};

/**
 * Reads the open reader's look in the page: type, text colors, and grounds as the screen paints
 * them, every see-through layer under a word included. The app's own side is mixed by the browser
 * from the window's tokens at the shares the design skill names, never through Diffs' settings, so
 * a share Diffs changes or a light theme drawn on a dark one's shares shows as a difference.
 * Closes over nothing, so a journey can send it to its window.
 */
export function readChangeLook(tint: { line: number; words: number }): ChangeLook {
  const root = document.querySelector("[data-change-lines] diffs-container")?.shadowRoot;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const pen = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  /** The color these layers leave on the screen, the lowest first. */
  const painted = (...layers: string[]): number[] => {
    pen.clearRect(0, 0, 1, 1);
    for (const layer of layers) {
      pen.fillStyle = layer;
      pen.fillRect(0, 0, 1, 1);
    }
    return [...pen.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const under = (element: Element | null): string[] => {
    const layers: string[] = [];
    let at = element;
    while (at) {
      layers.unshift(getComputedStyle(at).backgroundColor);
      const within: Node = at.getRootNode();
      at = at.parentElement ?? (within instanceof ShadowRoot ? within.host : null);
    }
    return layers;
  };
  const light = (rgb: number[]) => {
    const [r, g, b] = rgb.map((byte) => {
      const v = byte / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
  };
  const contrast = (a: number[], b: number[]) =>
    Math.max(light(a), light(b)) / Math.min(light(a), light(b));

  const probe = document.createElement("span");
  document.body.append(probe);
  const token = (value: string, property = "color") => {
    probe.style.setProperty(property, value);
    const read = getComputedStyle(probe).getPropertyValue(property);
    probe.style.removeProperty(property);
    return read;
  };
  const rgb = (layers: string[]) => painted(...layers).join(" ");
  const ownGround = (state: string, share: number) =>
    token(`color-mix(in lab, var(${state}) ${share * 100}%, var(--bg-1))`);

  const lines = [...(root?.querySelectorAll<HTMLElement>("[data-line]") ?? [])];
  const kinds = {
    added: { type: "change-addition", state: "--ok" },
    deleted: { type: "change-deletion", state: "--danger" },
  };
  const plain = lines.find((line) => line.dataset.lineType === "context");
  const drawn: Record<string, string> = {
    font: plain ? getComputedStyle(plain).fontFamily : "",
    size: plain ? getComputedStyle(plain).fontSize : "",
    spacing: plain
      ? `${Number.parseFloat(getComputedStyle(plain).lineHeight) / Number.parseFloat(getComputedStyle(plain).fontSize)}`
      : "",
    text: plain ? rgb([getComputedStyle(plain).color]) : "",
    ground: rgb(under(plain ?? null)),
  };
  const own: Record<string, string> = {
    font: token("var(--font-mono)", "font-family"),
    size: token("var(--text-xs)", "font-size"),
    spacing: "1.6",
    text: rgb([token("var(--fg-1)")]),
    ground: rgb([token("var(--bg-1)")]),
  };
  let least = Number.POSITIVE_INFINITY;
  const read = { lines: 0, words: 0 };
  for (const [kind, { type, state }] of Object.entries(kinds)) {
    const changed = lines.filter((line) => line.dataset.lineType === type);
    const number = root?.querySelector(`[data-column-number][data-line-type="${type}"]`) ?? null;
    const word = changed.map((line) => line.querySelector("[data-diff-span]")).find(Boolean);
    const line = ownGround(state, tint.line);
    drawn[`${kind} line`] = rgb(under(changed[0] ?? null));
    own[`${kind} line`] = rgb([line]);
    drawn[`${kind} number`] = number ? rgb([getComputedStyle(number).color]) : "";
    drawn[`${kind} sign`] = changed[0] ? rgb([getComputedStyle(changed[0], "::before").color]) : "";
    own[`${kind} number`] = own[`${kind} sign`] = rgb([token(`var(${state})`)]);
    if (word) {
      drawn[`${kind} word`] = rgb(under(word));
      own[`${kind} word`] = rgb([
        line,
        token(`color-mix(in srgb, var(${state}) ${tint.words * 100}%, transparent)`),
      ]);
    }
    read.lines += changed.length;
    for (const each of changed) {
      read.words += each.querySelectorAll("[data-diff-span]").length;
      const walker = document.createTreeWalker(each, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const holder = text.parentElement;
        if (!holder || !text.textContent?.trim()) continue;
        const ground = painted(...under(holder));
        least = Math.min(least, contrast(painted(getComputedStyle(holder).color), ground));
      }
    }
  }
  probe.remove();
  return { drawn, own, least, read };
}
