/**
 * The phone's settings script runs in an engine with no page (JavaScriptCore
 * on iPhone, a bare sandbox on Android), which has no `URL`. Without one every
 * shared rule that reads an address answers "not an address", so a sign-in
 * step would lose the site it waits for and a Copilot Enterprise host, and a
 * Slack or X connection would pass for any other server. This reads what
 * those rules ask of a link, its parts as a browser's `URL` gives them for a
 * host made of plain letters, digits, dots and hyphens, and writes a query's
 * values, as the links to a service's own page do.
 * `phoneUrl.test.ts` holds it to the real one.
 */
export class PhoneUrl {
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly hostname: string;
  readonly host: string;
  readonly pathname: string;
  readonly hash: string;
  readonly searchParams: {
    get(name: string): string | null;
    set(name: string, value: string): void;
    values(): string[];
  };
  private query: string;

  constructor(input: string) {
    const parts =
      /^(https?:)\/\/(?:([^/?#@:]*)(?::([^/?#@]*))?@)?([a-z0-9_-]+(?:\.[a-z0-9_-]+)*)(?::(\d{0,5}))?(\/[^?#]*)?(?:\?([^#]*))?(?:#(.*))?$/is.exec(
        input.trim(),
      );
    const port = Number(parts?.[5] || 0);
    if (!parts || port > 65_535) throw new TypeError("Invalid URL");
    this.protocol = (parts[1] ?? "").toLowerCase();
    this.username = parts[2] ?? "";
    this.password = parts[3] ?? "";
    this.hostname = (parts[4] ?? "").toLowerCase();
    const named = parts[5] && port !== (this.protocol === "https:" ? 443 : 80);
    this.host = named ? `${this.hostname}:${port}` : this.hostname;
    this.pathname = parts[6] || "/";
    this.query = parts[7] ?? "";
    this.hash = parts[8] ? `#${parts[8]}` : "";
    let pairs = this.query
      .split("&")
      .filter(Boolean)
      .map((pair) => {
        const at = pair.indexOf("=");
        return at < 0
          ? { name: plain(pair), value: "" }
          : { name: plain(pair.slice(0, at)), value: plain(pair.slice(at + 1)) };
      });
    this.searchParams = {
      get: (name) => pairs.find((pair) => pair.name === name)?.value ?? null,
      set: (name, value) => {
        const at = pairs.findIndex((pair) => pair.name === name);
        pairs = pairs.filter((pair, index) => pair.name !== name || index === at);
        if (at < 0) pairs.push({ name, value });
        else pairs[at] = { name, value };
        this.query = pairs.map((pair) => `${written(pair.name)}=${written(pair.value)}`).join("&");
      },
      values: () => pairs.map((pair) => pair.value),
    };
  }

  get search(): string {
    return this.query ? `?${this.query}` : "";
  }

  get href(): string {
    const password = this.password && `:${this.password}`;
    const person = this.username || password ? `${this.username}${password}@` : "";
    return `${this.protocol}//${person}${this.host}${this.pathname}${this.search}${this.hash}`;
  }

  static canParse(input: string): boolean {
    try {
      new PhoneUrl(input);
      return true;
    } catch {
      return false;
    }
  }
}

/** A query's text as it was before it was written into the link; one written wrongly stays as it reads. */
function plain(text: string): string {
  const spaced = text.replaceAll("+", " ");
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
}

/** A text as a browser writes it into a query. */
function written(text: string): string {
  return encodeURIComponent(text)
    .replace(/[!'()~]/g, (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`)
    .replaceAll("%20", "+");
}

if (typeof URL === "undefined") Object.assign(globalThis, { URL: PhoneUrl });
