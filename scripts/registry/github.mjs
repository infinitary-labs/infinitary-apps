/**
 * GitHub's REST API as the registry's scripts use it (docs/public-ci.md, "The registry"). A 404 is
 * an answer the scripts act on, never an error to guess from a message.
 */

const API = "https://api.github.com";

export class GitHubError extends Error {
  constructor(method, path, status) {
    super(`GitHub answered ${status} to ${method} ${path.split("?")[0]}`);
    this.status = status;
  }
}

/** A client bound to one repository and token. `fetchImpl` stands in for `fetch` in tests. */
export function gitHub({ repository, token, fetchImpl = fetch }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? "")) throw new Error(`Not a repository: ${repository}`);
  const call = async (method, path, body) => {
    const url = path.startsWith("https://") ? path : `${API}${path.replace("{repo}", `repos/${repository}`)}`;
    if (!url.startsWith(`${API}/`)) throw new Error(`Refusing a call outside GitHub's API: ${url}`);
    const response = await fetchImpl(url, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new GitHubError(method, new URL(url).pathname, response.status);
    const text = await response.text();
    return { body: text ? JSON.parse(text) : null, link: response.headers.get("link") ?? "" };
  };
  return {
    repository,
    async get(path) {
      return (await call("GET", path)).body;
    },
    /** Null where GitHub has nothing at `path`. */
    async find(path) {
      try {
        return (await call("GET", path)).body;
      } catch (error) {
        if (error.status === 404) return null;
        throw error;
      }
    },
    /** Every page of a list. */
    async all(path) {
      const rows = [];
      for (let next = path; next; ) {
        const { body, link } = await call("GET", next);
        rows.push(...body);
        next = link.match(/<([^>]+)>;\s*rel="next"/)?.[1] ?? null;
      }
      return rows;
    },
    async send(method, path, body) {
      return (await call(method, path, body)).body;
    },
  };
}

/** The text of one file at `ref`, with its blob's id, or null where the version holds no such file. */
export async function fileAt(gh, path, ref) {
  const file = await gh.find(`/{repo}/contents/${path}?ref=${encodeURIComponent(ref)}`);
  return file && { sha: file.sha, text: Buffer.from(file.content, "base64").toString("utf8") };
}
