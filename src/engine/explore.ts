// SPDX-License-Identifier: Apache-2.0
//
// Chooses the small, visible part of a (possibly huge) call graph. Work is
// bounded by the number of nodes shown, never by the size of the graph.

import type { GraphIndex } from './graphEngine';

export type Direction = 'callees' | 'callers';

/** Parent id used for the "+N more entry points" node. */
export const ROOTS_PARENT = -1;

export interface ExploreParams {
  /** Functions at level 0. When empty, the index's entry points are used. */
  roots: number[];
  direction: Direction;
  /** Levels expanded automatically below the roots. */
  depth: number;
  /** Children shown per node before a "+N more" node. */
  topK: number;
  /** Hard cap on visible functions. */
  maxNodes: number;
  /**
   * Automatic (depth based) expansion stops once this many functions are shown,
   * so the first view stays readable. Explicit expansions go up to maxNodes.
   */
  autoBudget?: number;
  /** Explicitly expanded nodes and how many children each shows. */
  expanded: Map<number, number>;
  /** Explicitly collapsed nodes. */
  collapsed: Set<number>;
  /** Call chain entry → … → focus, drawn above the focus (callees mode). */
  chain?: number[];
}

export type NodeState = 'expanded' | 'collapsed' | 'leaf' | 'chain';

export interface VisibleFunction {
  id: number;
  level: number;
  state: NodeState;
  isRoot: boolean;
  /** Neighbours in the current direction. */
  degree: number;
  /** The function this one was reached from (-1 for level 0). */
  parent: number;
}

export interface MoreNode {
  id: string;
  parent: number;
  remaining: number;
  level: number;
}

export interface VisibleEdge {
  id: string;
  edge: number;
  from: number | string;
  to: number | string;
  /** Edge to a function already shown at the same or a higher level (recursion, shared callee). */
  back: boolean;
}

export interface ExploreResult {
  functions: VisibleFunction[];
  more: MoreNode[];
  edges: VisibleEdge[];
  truncated: boolean;
  /** Deepest level reached by automatic (depth based) expansion. */
  autoDepth: number;
  /** Some function stayed collapsed only because of the depth: more depth shows more. */
  depthLimited: boolean;
  /** Some function stayed collapsed only because of the auto expansion budget. */
  budgetLimited: boolean;
}

export const moreId = (parent: number) => `more:${parent}`;

export function neighbours(
  index: GraphIndex,
  node: number,
  direction: Direction
): { list: Int32Array; start: number; end: number } {
  return direction === 'callees'
    ? { list: index.outEdges, start: index.outOffsets[node], end: index.outOffsets[node + 1] }
    : { list: index.inEdges, start: index.inOffsets[node], end: index.inOffsets[node + 1] };
}

export function explore(index: GraphIndex, p: ExploreParams): ExploreResult {
  const levels = new Map<number, number>();
  const functions: VisibleFunction[] = [];
  const byId = new Map<number, VisibleFunction>();
  const more: MoreNode[] = [];
  const edges: VisibleEdge[] = [];
  const edgeSeen = new Set<number>();
  let truncated = false;
  let autoDepth = 0;
  let depthLimited = false;
  let budgetLimited = false;

  const degreeOf = (n: number) =>
    p.direction === 'callees'
      ? index.outOffsets[n + 1] - index.outOffsets[n]
      : index.inOffsets[n + 1] - index.inOffsets[n];

  const addFunction = (id: number, level: number, isRoot: boolean, parent: number, state?: NodeState) => {
    levels.set(id, level);
    const f: VisibleFunction = { id, level, isRoot, parent, state: state ?? 'leaf', degree: degreeOf(id) };
    functions.push(f);
    byId.set(id, f);
    return f;
  };

  const addEdge = (e: number, back: boolean) => {
    if (edgeSeen.has(e)) {
      return;
    }
    edgeSeen.add(e);
    edges.push({ id: `e${e}`, edge: e, from: index.edgeFrom[e], to: index.edgeTo[e], back });
  };

  // Call chain above the focus.
  const chain = p.direction === 'callees' && p.chain && p.chain.length > 1 ? p.chain : undefined;
  if (chain) {
    for (let i = 0; i < chain.length - 1; i++) {
      addFunction(chain[i], i - (chain.length - 1), i === 0, i === 0 ? -1 : chain[i - 1], 'chain');
    }
    for (let i = 0; i < chain.length - 1; i++) {
      const e = findEdge(index, chain[i], chain[i + 1]);
      if (e >= 0) {
        addEdge(e, false);
      }
    }
  }

  // Level 0.
  const queue: number[] = [];
  if (p.roots.length) {
    for (const r of p.roots) {
      if (!byId.has(r)) {
        addFunction(r, 0, true, chain ? chain[chain.length - 2] : -1);
        queue.push(r);
      }
    }
  } else {
    // Top-down starts at the entry points; bottom-up starts at the most-called
    // functions (the hot spots), since entry points have no callers.
    const limit = Math.min(p.expanded.get(ROOTS_PARENT) ?? p.topK, p.maxNodes);
    const available = p.direction === 'callees' ? index.roots.length : index.names.length;
    const start = p.direction === 'callees' ? Array.from(index.roots.subarray(0, limit)) : hottest(index, limit);
    for (const r of start) {
      addFunction(r, 0, true, -1);
      queue.push(r);
    }
    if (available > start.length) {
      more.push({ id: moreId(ROOTS_PARENT), parent: ROOTS_PARENT, remaining: available - start.length, level: 0 });
    }
  }

  // Breadth-first expansion, bounded by maxNodes.
  for (let head = 0; head < queue.length; head++) {
    const n = queue[head];
    const f = byId.get(n)!;
    const level = f.level;
    const { list, start, end } = neighbours(index, n, p.direction);
    if (end === start) {
      f.state = 'leaf';
      continue;
    }
    const explicit = p.expanded.has(n);
    const fitsBudget =
      functions.length + Math.min(p.expanded.get(n) ?? p.topK, end - start) <= (p.autoBudget ?? p.maxNodes);
    const userCollapsed = p.collapsed.has(n);
    const wanted = !userCollapsed && (explicit || (level < p.depth && fitsBudget));
    if (!wanted) {
      f.state = 'collapsed';
      if (!userCollapsed && !explicit) {
        // BFS order: the first function held back by depth tells exactly
        // whether one more level would show anything within the budget.
        if (!fitsBudget) {
          budgetLimited = true;
        } else if (level >= p.depth && !depthLimited) {
          // Only counts if it would show a function that is not on screen yet.
          const limit = p.expanded.get(n) ?? p.topK;
          for (let k = start; k < end && k < start + limit; k++) {
            const e = list[k];
            if (!levels.has(p.direction === 'callees' ? index.edgeTo[e] : index.edgeFrom[e])) {
              depthLimited = true;
              break;
            }
          }
        }
      }
      continue;
    }
    f.state = 'expanded';
    if (!explicit) {
      autoDepth = Math.max(autoDepth, level + 1);
    }
    const limit = p.expanded.get(n) ?? p.topK;
    let shown = 0;
    for (let k = start; k < end && shown < limit; k++) {
      const e = list[k];
      const m = p.direction === 'callees' ? index.edgeTo[e] : index.edgeFrom[e];
      const known = levels.get(m);
      if (known === undefined) {
        if (functions.length >= p.maxNodes) {
          truncated = true;
          break;
        }
        addFunction(m, level + 1, false, n);
        queue.push(m);
        addEdge(e, false);
      } else {
        addEdge(e, known <= level);
      }
      shown++;
    }
    const remaining = end - start - shown;
    if (remaining > 0) {
      more.push({ id: moreId(n), parent: n, remaining, level: level + 1 });
      edges.push({ id: `m${n}`, edge: -1, from: n, to: moreId(n), back: false });
    }
  }

  // vis-network wants every edge of a "callers" view to still point caller → callee;
  // the "+N more" edge is the only one that has to be flipped.
  if (p.direction === 'callers') {
    for (const e of edges) {
      if (e.edge < 0) {
        const t = e.from;
        e.from = e.to;
        e.to = t;
      }
    }
  }

  return { functions, more, edges, truncated, autoDepth, depthLimited, budgetLimited };
}

/** The `limit` most-called functions, most calls first (one pass, no full sort). */
export function hottest(index: GraphIndex, limit: number): number[] {
  const top: number[] = [];
  const calls = index.callsIn;
  for (let i = 0; i < calls.length; i++) {
    if (top.length === limit && calls[i] <= calls[top[top.length - 1]]) {
      continue;
    }
    let j = top.length === limit ? top.length - 1 : top.length;
    while (j > 0 && calls[top[j - 1]] < calls[i]) {
      top[j] = top[j - 1];
      j--;
    }
    top[j] = i;
  }
  return top.slice(0, limit);
}

export function findEdge(index: GraphIndex, from: number, to: number): number {
  for (let k = index.outOffsets[from]; k < index.outOffsets[from + 1]; k++) {
    const e = index.outEdges[k];
    if (index.edgeTo[e] === to) {
      return e;
    }
  }
  return -1;
}

/**
 * Shortest call chain from an entry point to `target`, found by walking callers
 * breadth-first. Returns [entry, …, target], or [target] if it is an entry point
 * or no entry point is reached within `maxVisit` functions.
 */
export function findEntryChain(index: GraphIndex, target: number, maxVisit = 2_000_000): number[] {
  const n = index.names.length;
  const parent = new Int32Array(n).fill(-2);
  parent[target] = -1;
  const queue = new Int32Array(Math.min(n, maxVisit));
  let tail = 0;
  queue[tail++] = target;
  const isEntry = (x: number) => {
    for (let k = index.inOffsets[x]; k < index.inOffsets[x + 1]; k++) {
      if (index.edgeFrom[index.inEdges[k]] !== x) {
        return false;
      }
    }
    return true;
  };
  for (let head = 0; head < tail; head++) {
    const x = queue[head];
    if (isEntry(x)) {
      const chain: number[] = [];
      for (let c = x; c !== -1; c = parent[c]) {
        chain.push(c);
      }
      return chain;
    }
    for (let k = index.inOffsets[x]; k < index.inOffsets[x + 1]; k++) {
      const caller = index.edgeFrom[index.inEdges[k]];
      if (parent[caller] === -2 && tail < queue.length) {
        parent[caller] = x;
        queue[tail++] = caller;
      }
    }
  }
  return [target];
}

export interface SearchHit {
  id: number;
  name: string;
}

/** Case-insensitive substring search; prefix matches and busy functions rank first. */
export function searchFunctions(index: GraphIndex, query: string, limit = 20): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return [];
  }
  const hits: Array<{ id: number; rank: number; weight: number }> = [];
  const { names } = index;
  const cap = limit * 25;
  for (let i = 0; i < names.length && hits.length < cap; i++) {
    const pos = names[i].toLowerCase().indexOf(q);
    if (pos >= 0) {
      hits.push({
        id: i,
        rank: names[i].length === q.length ? 0 : pos === 0 ? 1 : 2,
        weight: index.callsIn[i] + index.callsOut[i],
      });
    }
  }
  hits.sort((a, b) => a.rank - b.rank || b.weight - a.weight || (names[a.id] < names[b.id] ? -1 : 1));
  return hits.slice(0, limit).map((h) => ({ id: h.id, name: names[h.id] }));
}
