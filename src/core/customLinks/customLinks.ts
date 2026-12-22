import type { CustomApiView } from "@shared/customApi";
import {
  type CustomLink,
  type CustomLinkCandidate,
  type CustomLinkMirror,
  type CustomLinkSaveResult,
  type CustomLinkView,
  customLinkMirror,
  linkedModelHome,
  linkedModelThere,
} from "@shared/customLink";
import { englishOf, said } from "@shared/i18n/said";
import type { ComputerSignIns } from "@shared/signIns";
import { normalizeCustomApiBase } from "../pi/customApiPolicy";

/** One of a computer's custom connections with its provider id. */
export type CustomConnection = {
  providerId: string;
  accountId?: string;
  view: CustomApiView;
};

/**
 * What `CustomLinks` reads and sends through the work computers: what one
 * last said of its sign-ins, whether it takes the link order, and how to
 * send its inverse link.
 */
export type CustomLinkDevices = {
  said: (deviceId: string) => ComputerSignIns | null;
  nameOf: (deviceId: string) => string;
  takes: (deviceId: string) => boolean;
  /** Whether the computer is still paired; true while the list of them cannot be read. */
  known: (deviceId: string) => boolean;
  inReach: (deviceId: string) => boolean;
  send: (
    deviceId: string,
    remoteProviderId: string,
    mirror: CustomLinkMirror | null,
  ) => Promise<{ ok: true }>;
};

export type CustomLinksOptions = {
  getLinks: () => CustomLink[];
  setLinks: (links: CustomLink[]) => void;
  /** This computer's own custom connections, each with its provider id. */
  home: () => CustomConnection[];
  devices: CustomLinkDevices;
};

/** The paired model on the destination of a move, when a link covers the task's model. */
export type LinkedMove = {
  provider: string;
  id: string;
  link: CustomLink;
  /** Each connection's name where it is saved, for the Move's words. */
  homeLabel: string;
  remoteLabel: string;
};

/**
 * Links between this computer's custom API connections and a work
 * computer's own (docs/custom-api.md, "Linked connections"): each computer
 * keeps its own random provider id, and the link pairs this computer's
 * models with the other computer's. This computer keeps the links in its
 * settings and mirrors the inverse on the work computer. A link is removed
 * when its computer is no longer paired, a connection is gone, or their
 * canonical addresses or protocols differ.
 */
export class CustomLinks {
  /** The last order queued for each computer's connection; orders for one run in turn. */
  private readonly orders = new Map<string, Promise<unknown>>();

  constructor(private readonly options: CustomLinksOptions) {}

  /** The links as they stand, pruning each dead one and clearing its mirror. */
  links(): CustomLink[] {
    const stored = this.options.getLinks();
    const live = stored.filter((link) => this.live(link));
    if (live.length !== stored.length) {
      this.options.setLinks(live);
      for (const link of stored)
        if (!live.includes(link)) void this.sync(link.deviceId, link.remoteProviderId);
    }
    return live;
  }

  private live(link: CustomLink): boolean {
    const home = this.options.home().find((entry) => entry.providerId === link.homeProviderId);
    if (!home || !this.options.devices.known(link.deviceId)) return false;
    // A computer that has not listed its connections since this start says nothing about them.
    if (!this.options.devices.said(link.deviceId)?.custom) return true;
    const remote = this.remote(link.deviceId, link.remoteProviderId);
    return Boolean(remote && this.matches(home.view, remote.view));
  }

  private remote(deviceId: string, remoteProviderId: string): CustomConnection | undefined {
    const said = this.options.devices.said(deviceId);
    if (!said) return undefined;
    for (const view of said.custom ?? []) {
      const account = said.accounts.find((row) => row.id === view.accountId);
      if (!account || account.providerId !== remoteProviderId) continue;
      return {
        providerId: account.providerId,
        ...(view.accountId ? { accountId: view.accountId } : {}),
        view,
      };
    }
    return undefined;
  }

  private canonical(view: CustomApiView): { baseUrl: string; protocol: string } {
    let baseUrl = view.baseUrl;
    try {
      baseUrl = normalizeCustomApiBase(view.baseUrl, view.mode).baseUrl;
    } catch {
      /* A saved address is canonical already; keep it as it is. */
    }
    return { baseUrl, protocol: view.protocol };
  }

  private matches(home: CustomApiView, remote: CustomApiView): boolean {
    const a = this.canonical(home);
    const b = this.canonical(remote);
    return a.baseUrl === b.baseUrl && a.protocol === b.protocol;
  }

  /** One work computer's connection as Settings draws it: its link, or the home connections it may link to. */
  view(deviceId: string, remoteProviderId: string): CustomLinkView {
    const links = this.links();
    const link = links.find(
      (entry) => entry.deviceId === deviceId && entry.remoteProviderId === remoteProviderId,
    );
    if (!link)
      return {
        deviceId,
        remoteProviderId,
        link: null,
        candidates: this.candidates(deviceId, remoteProviderId, links),
      };
    const home = this.options.home().find((entry) => entry.providerId === link.homeProviderId);
    const remote = this.remote(deviceId, remoteProviderId);
    return {
      deviceId,
      remoteProviderId,
      link,
      candidates: [],
      homeLabel: home?.view.label ?? link.homeProviderId,
      ...(remote ? { remoteLabel: remote.view.label } : {}),
    };
  }

  private candidates(
    deviceId: string,
    remoteProviderId: string,
    links: readonly CustomLink[],
  ): CustomLinkCandidate[] {
    const remote = this.remote(deviceId, remoteProviderId);
    if (!remote) return [];
    const linkedHome = new Set(links.map((link) => link.homeProviderId));
    return this.options
      .home()
      .filter((entry) => !linkedHome.has(entry.providerId) && this.matches(entry.view, remote.view))
      .map((entry) => ({
        homeProviderId: entry.providerId,
        label: entry.view.label,
        baseUrl: this.canonical(entry.view).baseUrl,
        protocol: entry.view.protocol,
        models: entry.view.models.map((model) => ({ id: model.id, checked: model.checked })),
      }));
  }

  /**
   * Saves a link and its inverse on the work computer, or refuses in words a
   * person reads: a connection gone or unread, an address or protocol that
   * does not match, a connection already in another link, or a model paired
   * twice or not listed.
   */
  async save(input: CustomLink): Promise<CustomLinkSaveResult> {
    const { devices } = this.options;
    const name = devices.nameOf(input.deviceId);
    if (!devices.takes(input.deviceId))
      return {
        ok: false,
        text: englishOf(said("accountsCustomLinkUpdateThere", { computer: name })),
      };
    if (!devices.inReach(input.deviceId))
      return {
        ok: false,
        text: englishOf(said("accountsCustomLinkOutOfReach", { computer: name })),
      };
    const home = this.options.home().find((entry) => entry.providerId === input.homeProviderId);
    if (!home) return { ok: false, text: englishOf(said("accountsCustomLinkGoneHere")) };
    const remote = this.remote(input.deviceId, input.remoteProviderId);
    if (!remote)
      return {
        ok: false,
        text: englishOf(said("accountsCustomLinkGoneThere", { computer: name })),
      };
    if (!this.matches(home.view, remote.view))
      return {
        ok: false,
        text: englishOf(said("accountsCustomLinkMismatch", { home: home.view.label })),
      };
    const stored = this.links();
    const clash = stored.find(
      (link) =>
        !(
          link.deviceId === input.deviceId &&
          link.remoteProviderId === input.remoteProviderId &&
          link.homeProviderId === input.homeProviderId
        ) &&
        (link.homeProviderId === input.homeProviderId ||
          (link.deviceId === input.deviceId && link.remoteProviderId === input.remoteProviderId)),
    );
    if (clash)
      return {
        ok: false,
        text: englishOf(said("accountsCustomLinkAlreadyLinked")),
      };
    const homeModels = new Set(home.view.models.map((model) => model.id));
    const remoteModels = new Set(remote.view.models.map((model) => model.id));
    const pairedHome = new Set<string>();
    const pairedRemote = new Set<string>();
    for (const pair of input.models) {
      if (!homeModels.has(pair.homeModelId))
        return {
          ok: false,
          text: englishOf(
            said("accountsCustomLinkHomeModelGone", {
              home: home.view.label,
              model: pair.homeModelId,
            }),
          ),
        };
      if (!remoteModels.has(pair.remoteModelId))
        return {
          ok: false,
          text: englishOf(
            said("accountsCustomLinkRemoteModelGone", {
              computer: name,
              connection: remote.view.label,
              model: pair.remoteModelId,
            }),
          ),
        };
      if (pairedHome.has(pair.homeModelId) || pairedRemote.has(pair.remoteModelId))
        return { ok: false, text: englishOf(said("accountsCustomLinkModelOnce")) };
      pairedHome.add(pair.homeModelId);
      pairedRemote.add(pair.remoteModelId);
    }
    const link: CustomLink = {
      deviceId: input.deviceId,
      remoteProviderId: input.remoteProviderId,
      homeProviderId: input.homeProviderId,
      models: input.models.map((pair) => ({ ...pair })),
    };
    try {
      await this.inTurn(link.deviceId, link.remoteProviderId, async () => {
        await devices.send(link.deviceId, link.remoteProviderId, customLinkMirror(link));
        const others = this.options
          .getLinks()
          .filter(
            (entry) =>
              !(
                entry.deviceId === link.deviceId && entry.remoteProviderId === link.remoteProviderId
              ),
          );
        this.options.setLinks([...others, link]);
      });
    } catch (error) {
      return { ok: false, text: error instanceof Error ? error.message : String(error) };
    }
    return { ok: true };
  }

  /** Removes the link covering one connection and its inverse on the work computer. */
  async remove(deviceId: string, remoteProviderId: string): Promise<{ ok: true }> {
    const stored = this.options.getLinks();
    const gone = stored.find(
      (entry) => entry.deviceId === deviceId && entry.remoteProviderId === remoteProviderId,
    );
    this.options.setLinks(
      stored.filter(
        (entry) => !(entry.deviceId === deviceId && entry.remoteProviderId === remoteProviderId),
      ),
    );
    if (gone) await this.sync(deviceId, remoteProviderId);
    return { ok: true };
  }

  /**
   * Removes the link of one of this computer's connections whose edit saved
   * a separate connection or changed address or protocol, clearing its
   * mirror on the work computer.
   */
  dropHome(homeProviderId: string): void {
    const stored = this.options.getLinks();
    const gone = stored.filter((link) => link.homeProviderId === homeProviderId);
    if (gone.length === 0) return;
    this.options.setLinks(stored.filter((link) => link.homeProviderId !== homeProviderId));
    for (const link of gone) void this.sync(link.deviceId, link.remoteProviderId);
  }

  /** Removes a link whose home connection went or changed address or protocol, and its mirror there. */
  reconcileHome(): void {
    this.links();
  }

  /**
   * Puts one work computer's report and this computer's links in step: a
   * dead link is removed on both sides, and each connection whose mirror
   * there differs from the link here is sent it again.
   */
  reconcileDevice(deviceId: string): void {
    const report = this.options.devices.said(deviceId);
    if (!report) return;
    const mine = this.links().filter((link) => link.deviceId === deviceId);
    const mirrors = report.customLinks ?? [];
    const connections = new Set([...mirrors, ...mine].map((entry) => entry.remoteProviderId));
    for (const remoteProviderId of connections) {
      const link = mine.find((entry) => entry.remoteProviderId === remoteProviderId);
      const mirror = mirrors.find((entry) => entry.remoteProviderId === remoteProviderId);
      if (!link || !mirror || !sameMirror(link, mirror)) void this.sync(deviceId, remoteProviderId);
    }
  }

  /** The pair on the destination of a move, when a link covers the task's model there. */
  linkedMove(
    fromDevice: string | null,
    toDevice: string | null,
    model: { provider: string; id: string },
  ): LinkedMove | undefined {
    for (const link of this.links()) {
      const home = this.options.home().find((entry) => entry.providerId === link.homeProviderId);
      const remote = this.remote(link.deviceId, link.remoteProviderId);
      const labels = {
        homeLabel: home?.view.label ?? link.homeProviderId,
        remoteLabel: remote?.view.label ?? link.remoteProviderId,
      };
      if (toDevice !== null && link.deviceId === toDevice) {
        const there = linkedModelThere(link, model);
        if (there) return { ...there, link, ...labels };
      }
      if (toDevice === null && fromDevice !== null && link.deviceId === fromDevice) {
        const target = linkedModelHome(link, model);
        if (target) return { ...target, link, ...labels };
      }
    }
    return undefined;
  }

  /** Whether a home custom connection's models are paired with one of that computer's connections. */
  linkedTo(deviceId: string, homeProviderId: string): boolean {
    return this.links().some(
      (link) => link.deviceId === deviceId && link.homeProviderId === homeProviderId,
    );
  }

  /**
   * Sends a computer the mirror of the link this computer keeps when the
   * order's turn comes, or none, so a late order never carries a stale one.
   */
  private async sync(deviceId: string, remoteProviderId: string): Promise<void> {
    const { devices } = this.options;
    try {
      await this.inTurn(deviceId, remoteProviderId, async () => {
        if (!devices.takes(deviceId) || !devices.inReach(deviceId)) return;
        const link = this.options
          .getLinks()
          .find(
            (entry) => entry.deviceId === deviceId && entry.remoteProviderId === remoteProviderId,
          );
        await devices.send(deviceId, remoteProviderId, link ? customLinkMirror(link) : null);
      });
    } catch {
      /* Its next report asks again. */
    }
  }

  private inTurn(
    deviceId: string,
    remoteProviderId: string,
    order: () => Promise<void>,
  ): Promise<void> {
    const key = `${deviceId}\u0000${remoteProviderId}`;
    const run = (this.orders.get(key) ?? Promise.resolve()).then(order);
    this.orders.set(
      key,
      run.catch(() => {}),
    );
    return run;
  }
}

function sameMirror(link: CustomLink, mirror: CustomLinkMirror): boolean {
  return (
    link.remoteProviderId === mirror.remoteProviderId &&
    link.homeProviderId === mirror.homeProviderId &&
    link.models.length === mirror.models.length &&
    link.models.every(
      (pair, at) =>
        pair.homeModelId === mirror.models[at]?.homeModelId &&
        pair.remoteModelId === mirror.models[at]?.remoteModelId,
    )
  );
}
