/**
 * The email addresses a confirmed direction may send to
 * (docs/integrations.md, "A direction as the yes"), read the same way from
 * the direction's words, a call's input and the email it answers. Whatever
 * does not read as exactly one plain address is no address, so a call that
 * holds it asks the person.
 */

const ONE =
  /^[a-z0-9._%+&='-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** One address in lower case, alone or after a name (Ada Park <ada@example.com>); undefined for anything else. */
export function oneAddress(written: string): string | undefined {
  const inside = /^[^<>]*<([^<>]*)>\s*$/.exec(written)?.[1] ?? written;
  const address = inside.trim().toLowerCase();
  return ONE.test(address) ? address : undefined;
}

/**
 * What ends an address in a sentence: spaces, brackets, quotes, commas and
 * colons. An apostrophe, a slash or another letter does not, so part of a
 * longer address is never read as one.
 */
const BREAKS = /[\s<>()[\]{},;:"“”„«»`]+/u;
/** The scripts written with no spaces, which end an address in the person's own sentence too. */
const UNSPACED =
  /[、。，；：！？（）「」『』【】\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;

/** Each word holding an @ with something on both sides, without the marks that end a sentence. */
function atWords(text: string): string[] {
  return text
    .split(BREAKS)
    .map((word) => word.replace(/^['‘](.*)['’]$/u, "$1").replace(/[.!?…'’]+$/u, ""))
    .filter((word) => /[^@]@[^@]/.test(word));
}

/** Every address written whole in the person's own words. */
export function addressesIn(words: string): Set<string> {
  return new Set(
    atWords(words.normalize("NFKC").replace(UNSPACED, " ")).flatMap(
      (word) => oneAddress(word) ?? [],
    ),
  );
}

/** What is left beside the plain addresses and may still be one: a quoted name's, one in a web address's letters. */
const MAYBE_ADDRESS = /[^\s@]@[^\s@]+\.[^\s@]|\S%40\S/i;

/**
 * The addresses anywhere in a call whose action says nothing of email, and
 * whether something there may be one and is not plain. A name such as `@ada`
 * is none.
 */
export function addressesOfInput(input: unknown): { to: string[]; unclear: boolean } {
  const found = new Set<string>();
  let unclear = false;
  const read = (text: string) => {
    let rest = text.normalize("NFKC");
    // Letters a place may read as others are no plain address.
    if (rest !== text && MAYBE_ADDRESS.test(rest)) unclear = true;
    for (const word of atWords(text)) {
      const address = oneAddress(word);
      if (!address) continue;
      found.add(address);
      rest = rest.replace(word, " ");
    }
    if (MAYBE_ADDRESS.test(rest)) unclear = true;
  };
  const walk = (value: unknown): void => {
    if (typeof value === "string") read(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object")
      for (const [key, inner] of Object.entries(value)) {
        read(key);
        walk(inner);
      }
  };
  walk(input);
  return { to: [...found], unclear };
}

/** The names before the @ that programs send from and lists are written to by. */
const AUTOMATIC =
  /^(?:(?:do[._-]?not|no|never)[._-]?reply|mailer[._-]?daemon|postmaster|bounces?|notifications?|notify|alerts?|auto(?:mated|matic|[._-]?(?:reply|responder|confirm))?|newsletters?|news|digest|updates?|marketing|promo(?:tion)?s?|lists?|listserv|majordomo|unsubscribe|subscribe|announce(?:ments?)?)(?:$|[._+=-])|[._+=-](?:no[._-]?reply|bounces?|unsubscribe|subscribe|request|owner|announce)$/;

/** An automatic sender's or a mailing list's address, by its own name. */
export function automaticAddress(address: string): boolean {
  const [local = "", domain = ""] = address.toLowerCase().split("@");
  return AUTOMATIC.test(local) || /^(?:lists?|bounces?|googlegroups|groups)\./.test(domain);
}
