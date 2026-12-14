/**
 * Commands a step may carry, for the terminal step's property checks: real
 * administrator commands cut together with the characters shell quoting gets
 * wrong, from a fixed seed so every run tries the same ones.
 */

/** mulberry32: a fixed seed gives the same commands on every run. */
export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Pieces real administrator commands hold, and the ones shell quoting gets wrong.
// i18n-exempt: shell commands, never shown as words
const PIECES = [
  "sudo darwin-rebuild switch --flake .#my-mac",
  "sudo nix store delete /nix/store/abc-def",
  "echo",
  " ",
  "  ",
  "\t",
  "\n",
  "'",
  "'\\''",
  '"',
  "`",
  "$",
  "$HOME",
  "$(id -u)",
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell's own expansion, as a command holds it
  "${PATH}",
  "\\",
  "\\n",
  "%s",
  "%%",
  "-n",
  "--",
  ";",
  "&&",
  "||",
  "|",
  "&",
  "*",
  "?",
  "[a-z]",
  "~",
  "#",
  "!",
  "<<EOF",
  "EOF",
  ">",
  "é",
  "中文",
  "🙂",
  "Ω≈ç√",
  "x",
  "infinitary_step",
  "exit 0",
];

export function command(next: () => number): string {
  const parts = 1 + Math.floor(next() * 12);
  let text = "";
  for (let index = 0; index < parts; index++) text += PIECES[Math.floor(next() * PIECES.length)];
  return text.trim() === "" ? `x${text}` : text;
}
