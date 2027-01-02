import { parseFrontmatter } from "@earendil-works/pi-coding-agent";

/**
 * What a SKILL.md's front matter says, parsed as a crew session parses it:
 * the `name` it gives, and whether `disable-model-invocation` keeps it from
 * its model unasked. Front matter that does not parse says neither and is
 * marked `unparsed`.
 */
export function skillFront(text: string): { name?: string; userOnly: boolean; unparsed?: true } {
  try {
    const front = parseFrontmatter(text).frontmatter;
    const name = typeof front.name === "string" ? front.name.trim() : "";
    const off = front["disable-model-invocation"];
    return { ...(name ? { name } : {}), userOnly: off === true || off === "true" };
  } catch {
    return { userOnly: false, unparsed: true };
  }
}

/** A SKILL.md's own line, from its front matter as a crew session reads it; undefined when it gives none. */
export function skillLine(text: string): string | undefined {
  try {
    const { description } = parseFrontmatter(text).frontmatter;
    return typeof description === "string"
      ? description.replace(/\s+/g, " ").trim() || undefined
      : undefined;
  } catch {
    return undefined;
  }
}
