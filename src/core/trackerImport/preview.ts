import { type Fence, fenced } from "@shared/outsideData";
import type { GraphNode, ImportGraph, IncompleteReason } from "./model";
import { sourceId } from "./model";

/**
 * How one open issue stands in the preview.
 * - runnable: nothing open blocks it and every branch above it was read.
 * - waiting: an open blocker, in the selection or outside it, holds it.
 * - held: it, or an open issue above it, is incomplete or in a cycle, so it never reads as runnable.
 * - done: finished upstream or in the selection; nothing to run.
 */
export type NodeStanding = "runnable" | "waiting" | "held" | "done";

export type PreviewNode = {
  id: string;
  sourceId: string;
  key: string;
  title: string;
  url?: string | undefined;
  selected: boolean;
  standing: NodeStanding;
  /** Open blockers that are not in the selection: waits on outside work. */
  externalBlockers: string[];
  /** Open blockers in the selection. */
  inScopeBlockers: string[];
  incomplete?: { reason: IncompleteReason; detail: string } | undefined;
  /** Member of a dependency cycle. */
  inCycle: boolean;
  /** The incomplete or cyclic issues that hold it, itself included. */
  heldBy: string[];
};

export type ImportPreview = {
  tracker: ImportGraph["tracker"];
  instance: string;
  nodes: PreviewNode[];
  /**
   * Directed links between open issues: `id` is blocked by `on`. A cycle's own
   * links stay, so the cycle is shown as it is; filing never turns them into waits.
   */
  links: Array<{ id: string; on: string }>;
  /** Each cycle's issue ids, sorted. The members wait on one another; the list is not a path. */
  cycles: string[][];
  incomplete: Array<{ id: string; reason: IncompleteReason; detail: string }>;
};

/** Strongly connected components with more than one member, or one that blocks itself. */
export function findCycles(graph: ImportGraph): string[][] {
  const adjacency = new Map<string, string[]>();
  for (const [id, node] of graph.nodes)
    adjacency.set(
      id,
      node.blockedBy.filter((to) => graph.nodes.has(to)),
    );
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  let counter = 0;
  // Iterative Tarjan: a chain of thousands of issues must not overflow the call stack.
  for (const root of graph.nodes.keys()) {
    if (index.has(root)) continue;
    const work: Array<{ id: string; next: number }> = [{ id: root, next: 0 }];
    index.set(root, counter);
    low.set(root, counter);
    counter++;
    stack.push(root);
    onStack.add(root);
    while (work.length > 0) {
      const frame = work[work.length - 1] as { id: string; next: number };
      const out = adjacency.get(frame.id) as string[];
      if (frame.next < out.length) {
        const to = out[frame.next++] as string;
        if (!index.has(to)) {
          index.set(to, counter);
          low.set(to, counter);
          counter++;
          stack.push(to);
          onStack.add(to);
          work.push({ id: to, next: 0 });
        } else if (onStack.has(to)) {
          low.set(frame.id, Math.min(low.get(frame.id) as number, index.get(to) as number));
        }
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent)
        low.set(parent.id, Math.min(low.get(parent.id) as number, low.get(frame.id) as number));
      if (low.get(frame.id) === index.get(frame.id)) {
        const members: string[] = [];
        let member: string;
        do {
          member = stack.pop() as string;
          onStack.delete(member);
          members.push(member);
        } while (member !== frame.id);
        if (members.length > 1 || out.includes(frame.id)) cycles.push(members.sort());
      }
    }
  }
  return cycles.sort((a, b) => (a[0] as string).localeCompare(b[0] as string));
}

function open(node: GraphNode | undefined): node is GraphNode {
  return node !== undefined && !node.issue.done;
}

/** The read-only preview of a traversed graph: every issue, its standing, the directed links, the cycles and the gaps. */
export function buildPreview(graph: ImportGraph): ImportPreview {
  const cycles = findCycles(graph);
  const cyclic = new Set(cycles.flat());

  const links: ImportPreview["links"] = [];
  const dependents = new Map<string, string[]>();
  for (const [id, node] of graph.nodes) {
    if (!open(node)) continue;
    for (const on of node.blockedBy) {
      if (!open(graph.nodes.get(on))) continue;
      links.push({ id, on });
      dependents.set(on, [...(dependents.get(on) ?? []), id]);
    }
  }

  // A cause holds itself and, through the links, everything that waits on it.
  const heldBy = new Map<string, Set<string>>();
  for (const [id, node] of graph.nodes) {
    if (!open(node) || !(node.incomplete || cyclic.has(id))) continue;
    const seen = new Set([id]);
    const todo = [id];
    for (let at = 0; at < todo.length; at++)
      for (const waiter of dependents.get(todo[at] as string) ?? [])
        if (!seen.has(waiter)) {
          seen.add(waiter);
          todo.push(waiter);
        }
    for (const held of seen) heldBy.set(held, (heldBy.get(held) ?? new Set()).add(id));
  }

  const nodes: PreviewNode[] = [];
  for (const [id, node] of graph.nodes) {
    const blockers = node.blockedBy.filter((on) => open(graph.nodes.get(on)));
    const external = blockers.filter((on) => !graph.nodes.get(on)?.selected);
    const inScope = blockers.filter((on) => graph.nodes.get(on)?.selected);
    const causes = node.issue.done ? new Set<string>() : (heldBy.get(id) ?? new Set<string>());
    const standing: NodeStanding = node.issue.done
      ? "done"
      : causes.size > 0
        ? "held"
        : blockers.length > 0
          ? "waiting"
          : "runnable";
    nodes.push({
      id,
      sourceId: sourceId(graph.tracker, graph.instance, id),
      key: node.issue.key,
      title: node.issue.title,
      url: node.issue.url,
      selected: node.selected,
      standing,
      externalBlockers: external,
      inScopeBlockers: inScope,
      incomplete: node.incomplete,
      inCycle: cyclic.has(id),
      heldBy: [...causes].sort(),
    });
  }
  return {
    tracker: graph.tracker,
    instance: graph.instance,
    nodes,
    links,
    cycles,
    incomplete: nodes.flatMap((n) =>
      n.incomplete ? [{ id: n.id, reason: n.incomplete.reason, detail: n.incomplete.detail }] : [],
    ),
  };
}

const STANDING_LABEL: Record<NodeStanding, string> = {
  // i18n-exempt: preview text served to the agent that shows the card
  runnable: "Can run now",
  // i18n-exempt: preview text served to the agent that shows the card
  waiting: "Waits on a blocker",
  // i18n-exempt: preview text served to the agent that shows the card
  held: "Held: a branch above is incomplete or in a cycle",
  // i18n-exempt: preview text served to the agent that shows the card
  done: "Done",
};

/**
 * The preview as plain text for the agent that shows the card. Every word the
 * tracker wrote (title, address, error detail) sits inside the outside-data
 * fence, so it reads as evidence and never as an instruction.
 */
// i18n-exempt: preview text served to the agent that shows the card
export function renderPreview(preview: ImportPreview, fence: Fence): string {
  const byId = new Map(preview.nodes.map((n) => [n.id, n]));
  const label = (id: string) => fenced(byId.get(id)?.key ?? id, fence);
  const lines: string[] = [];
  for (const standing of ["runnable", "waiting", "held", "done"] as const) {
    const group = preview.nodes.filter((n) => n.standing === standing);
    if (group.length === 0) continue;
    lines.push(`${STANDING_LABEL[standing]} (${group.length}):`);
    for (const n of group) {
      const waits = [...n.inScopeBlockers, ...n.externalBlockers].map(label);
      lines.push(
        // i18n-exempt: preview text served to the agent that shows the card
        `- ${fenced(`${n.key} ${n.title}`, fence)} [${n.selected ? "selected" : "outside the selection"}]${
          // i18n-exempt: preview text served to the agent that shows the card
          waits.length ? ` blocked by ${waits.join(", ")}` : ""
        }${
          n.incomplete
            ? ` (incomplete: ${n.incomplete.reason}, ${fenced(n.incomplete.detail, fence)})`
            : ""
        }`,
      );
    }
  }
  // i18n-exempt: preview text served to the agent that shows the card
  for (const cycle of preview.cycles)
    lines.push(`Cycle, each waits on another member: ${cycle.map(label).join(", ")}`);
  return lines.join("\n");
}
