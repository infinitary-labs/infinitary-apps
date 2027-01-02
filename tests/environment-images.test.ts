import { readdirSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keep, registryOf } from "../scripts/environment-images";
import { Images } from "../worker-environments/drivers/windows/registry";
import { scratchDir } from "./helpers/scratchDirs";

// A batch's kit on Podman failed because Docker Hub answered one check's create with 502 Bad Gateway. The kit's images
// now reach the runner before its checks, and so do the two files the Windows drivers' first create downloaded from
// GitHub releases and cloud.debian.org (docs/worker-environments.md, "The checks' images").

const made = await vi.hoisted(async () => {
  const { createHash } = await import("node:crypto");
  const files = new Map<string, string>();
  const put = (content: unknown) => {
    const text = typeof content === "string" ? content : JSON.stringify(content);
    const digest = `sha256:${createHash("sha256").update(text).digest("hex")}`;
    files.set(digest, text);
    return { digest, size: text.length };
  };
  /** An image as a registry holds it: an index, one system's manifest, its settings and a layer, each by its digest. */
  const image = (name: string, user: string) => {
    const layer = {
      ...put(`${user}'s files`),
      mediaType: "application/vnd.oci.image.layer.v1.tar",
    };
    const config = put({ os: "linux", architecture: "amd64", config: { User: user, Env: [] } });
    const mediaType = "application/vnd.oci.image.manifest.v1+json";
    const manifest = put({ mediaType, config: { ...config, mediaType: "" }, layers: [layer] });
    const platform = { os: "linux", architecture: "amd64" };
    // An index need not name its own type, and this one does not.
    return `docker.io/${name}@${put({ manifests: [{ ...manifest, mediaType, platform }] }).digest}`;
  };
  return {
    files,
    image: image("alpine/git", "git"),
    ownUser: image("library/memcached", "memcache"),
    outer: image("library/debian", "debian"),
    slirp: { url: "https://github.com/slirp4netns", digest: put("slirp4netns's program").digest },
    disk: {
      name: "debian",
      url: "https://cloud.debian.org/debian.qcow2",
      digest: put("Debian's disk").digest,
    },
  };
});

vi.mock("../worker-environments/kit/images.ts", () => ({
  IMAGE: made.image,
  OWN_USER_IMAGE: made.ownUser,
}));
vi.mock("../worker-environments/drivers/windows/wsl.ts", () => ({
  OUTER: made.outer,
  NETWORK: { amd64: made.slirp },
}));
vi.mock("../worker-environments/drivers/windows/hyperv.ts", () => ({
  systemImage: () => made.disk,
}));

/** A working registry's answer to an address that ends in a digest. */
function registryAnswer(url: string): Response {
  const text = made.files.get(url.slice(url.lastIndexOf("/") + 1));
  const type = text?.includes('"manifests"') ? "index" : "manifest";
  return new Response(text, {
    status: text === undefined ? 404 : 200,
    headers: { "content-type": `application/vnd.oci.image.${type}.v1+json` },
  });
}

beforeEach(() => {
  // GitHub reads a printed warning line as the job's own.
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps the kit's images from another registry while Docker Hub fails, and serves an engine the same ones", async () => {
  const folder = scratchDir("infinitary-environment-images-");
  const asked: string[] = [];
  const direct = fetch;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === made.slirp.url) return new Response(made.files.get(made.slirp.digest));
    const { host } = new URL(url);
    asked.push(host);
    return host === "registry-1.docker.io"
      ? new Response("", { status: 502 })
      : registryAnswer(url);
  });
  await keep("images", folder, { all: 0, each: 4000, pause: 0 });
  expect([...new Set(asked)]).toEqual(["registry-1.docker.io", "mirror.gcr.io", "public.ecr.aws"]);

  vi.stubGlobal("fetch", direct);
  const registry = registryOf(folder);
  await new Promise<void>((resolve) => registry.listen(0, "127.0.0.1", resolve));
  try {
    const address = `127.0.0.1:${(registry.address() as AddressInfo).port}`;
    const engine = new Images(join(folder, "engine"));
    const pulled = (image: string) => engine.get(image.replace("docker.io", address), "amd64");
    expect((await pulled(made.image)).settings.user).toBe("git");
    expect((await pulled(made.ownUser)).settings.user).toBe("memcache");
    expect((await pulled(made.outer)).settings.user).toBe("debian");
    // No image names the program kept beside them.
    const beside = ["engine", made.slirp.digest.replace(":", "-")];
    expect(readdirSync(join(folder, "engine")).sort()).toEqual(
      readdirSync(folder)
        .filter((name) => !beside.includes(name))
        .sort(),
    );
    const nobodys = made.image.replace(/@.*/, `@sha256:${"0".repeat(64)}`);
    await expect(pulled(nobodys)).rejects.toThrow("has no such image");
  } finally {
    registry.closeAllConnections();
    registry.close();
  }
});

it.each([
  ["images", made.slirp],
  ["disk", made.disk],
] as const)(
  "keeps the Windows driver's file with the %s once its server answers again with the pinned one",
  async (what, { url, digest }) => {
    const folder = scratchDir("infinitary-environment-files-");
    const answers = [
      () => new Response("", { status: 503 }),
      () => new Response("another file"),
      () => new Response(made.files.get(digest)),
    ];
    vi.stubGlobal("fetch", async (asked: string) => {
      return asked === url ? answers.shift()?.() : registryAnswer(asked);
    });
    await keep(what, folder, { all: 4000, each: 4000, pause: 0 });
    expect(answers).toEqual([]);

    vi.stubGlobal("fetch", () => Promise.reject(new Error("the server is away")));
    const file = await new Images(folder).file(url, digest);
    expect(readFileSync(file, "utf8")).toBe(made.files.get(digest));
  },
);
