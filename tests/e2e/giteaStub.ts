/**
 * Fixture ownership follows the product reader.
 * @journey-area src/core/forge/providers/gitea/
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** Local stand-in for Gitea 28.4.0 `/api/v1` reached via `INFINITARY_GITEA_API_URL` in unpackaged runs. */
export const GITEA_STUB_KEY = "5b7bda7201152fa6b6d08dc6b6b900121cc1c86f";
export const GITEA_STUB_NEW_KEY = "a1f2e3d4c5b6a7980716253443526170899aabbc";
export const GITEA_STUB_LOGIN = "synth-owner";
export const GITEA_STUB_HOST = "gitea.example.com";
export const GITEA_STUB_PROJECT = "synth-owner/field-notes";

const REPOS = [
  { id: 1, full_name: GITEA_STUB_PROJECT, updated_at: "2026-12-01T22:19:21Z", private: false },
  { id: 3, full_name: "synth-org/org-repo", updated_at: "2026-12-01T22:19:26Z", private: false },
  {
    id: 2,
    full_name: "synth-owner/secret-notes",
    updated_at: "2026-12-01T22:19:24Z",
    private: true,
  },
];
const repoRow = (row: (typeof REPOS)[number]) => ({
  ...row,
  clone_url: `https://${GITEA_STUB_HOST}/${row.full_name}.git`,
  html_url: `https://${GITEA_STUB_HOST}/${row.full_name}`,
});

export async function startGiteaStub(options: { version?: string; pageSize?: number } = {}) {
  const version = options.version ?? "28.4.0";
  // Gitea caps a page below the limit asked; the journey proves a short page is not the last.
  const pageSize = options.pageSize ?? 2;
  const requests: string[] = [];
  let acceptedKey = GITEA_STUB_KEY;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://stand-in");
    requests.push(`${req.method} ${url.pathname}`);
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    const path = url.pathname.replace(/^\/api\/v1/, "");
    if (path === "/version") return send(200, { version });
    if (req.headers.authorization !== `token ${acceptedKey}`)
      return send(401, { message: "token is required" });
    if (path === "/user") return send(200, { id: 1, login: GITEA_STUB_LOGIN, type: "User" });
    if (path === "/user/repos") {
      const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
      const rows = REPOS.slice((page - 1) * pageSize, page * pageSize).map(repoRow);
      return send(200, rows, { "x-total-count": String(REPOS.length) });
    }
    const one = /^\/repos\/([^/]+)\/([^/]+)$/.exec(path);
    const found = REPOS.find((row) => row.full_name === `${one?.[1]}/${one?.[2]}`);
    return found ? send(200, repoRow(found)) : send(404, { message: "not found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  return {
    env: { INFINITARY_GITEA_API_URL: base },
    requests: () => [...requests],
    revokeFirstKey: () => {
      acceptedKey = GITEA_STUB_NEW_KEY;
    },
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
