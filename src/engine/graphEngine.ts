// SPDX-License-Identifier: Apache-2.0
//
// Call graph engine. Pure TypeScript with no DOM or Grafana dependencies, so it
// runs the same way inside the Web Worker (graph.worker.ts) and, as a fallback,
// on the main thread.
//
// The raw data can be millions of caller → callee rows. The engine:
//   1. interns every function name and drill-down value to an integer once,
//   2. merges duplicate caller → callee rows into one edge with a call count,
//   3. stores the result as CSR adjacency lists (typed arrays), sorted so the
//      most-called children come first.
// The UI then only ever walks the small part of the graph the user explores.

export interface EngineColumns {
  /** Caller function per row. */
  source: unknown[];
  /** Callee function per row. */
  target: unknown[];
  /** One value array per drill-down level (for example task_id, round). */
  levels: unknown[][];
  /** Optional number of calls a row represents (defaults to 1). */
  count?: unknown[];
  /** Optional time spent in the callee for this row. */
  duration?: unknown[];
}

export interface LevelValue {
  value: string;
  rows: number;
}

export interface ChildrenResult {
  /** The drill-down level the values belong to (equals path length). */
  level: number;
  /** Next-level values under the path; empty at the deepest level. */
  values: LevelValue[];
  /** True when the path already selects a value for every level. */
  leaf: boolean;
  /** Rows matching the path. */
  rows: number;
  /** Unique functions (callers and callees) in the matching rows; only filled at the leaf. */
  uniqueFunctions: number;
}

export interface GraphIndex {
  names: string[];
  /** First data-frame row a function appears in, or -1 (synthetic data). */
  firstRow: Int32Array;
  outOffsets: Int32Array;
  /** Edge indexes grouped by caller, most calls first. */
  outEdges: Int32Array;
  inOffsets: Int32Array;
  /** Edge indexes grouped by callee, most calls first. */
  inEdges: Int32Array;
  edgeFrom: Int32Array;
  edgeTo: Int32Array;
  edgeCalls: Float64Array;
  edgeDuration: Float64Array;
  /** Total calls into / out of each function. */
  callsIn: Float64Array;
  callsOut: Float64Array;
  /** Total time spent in each function (sum of incoming edge durations). */
  durationIn: Float64Array;
  /** Entry points (no callers other than itself), most outgoing calls first. */
  roots: Int32Array;
  rows: number;
  hasDuration: boolean;
  maxEdgeCalls: number;
}

/** Edge keys are src * 2^26 + dst, which stays exact for up to 67M functions. */
const KEY_SHIFT = 67108864;

const toName = (v: unknown): string | undefined => {
  if (v === null || v === undefined) {
    return undefined;
  }
  const s = typeof v === 'string' ? v : String(v);
  return s.length ? s : undefined;
};

const toNumber = (v: unknown, fallback: number): number => {
  const n = typeof v === 'number' ? v : v === null || v === undefined || v === '' ? NaN : Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export class GraphEngine {
  private columns: EngineColumns = { source: [], target: [], levels: [] };
  private levelIds: Int32Array[] = [];
  private levelDicts: Array<Map<string, number>> = [];
  private levelNames: string[][] = [];
  private synthetic?: GraphIndex;

  get rowCount(): number {
    return this.synthetic ? this.synthetic.rows : this.columns.source.length;
  }

  get levelCount(): number {
    return this.synthetic ? 0 : this.levelIds.length;
  }

  load(columns: EngineColumns): { rows: number } {
    this.synthetic = undefined;
    this.columns = columns;
    const rows = columns.source.length;
    this.levelIds = [];
    this.levelDicts = [];
    this.levelNames = [];
    for (const values of columns.levels) {
      const dict = new Map<string, number>();
      const names: string[] = [];
      const ids = new Int32Array(rows);
      for (let r = 0; r < rows; r++) {
        const name = toName(values[r]) ?? '(empty)';
        let id = dict.get(name);
        if (id === undefined) {
          id = names.length;
          dict.set(name, id);
          names.push(name);
        }
        ids[r] = id;
      }
      this.levelIds.push(ids);
      this.levelDicts.push(dict);
      this.levelNames.push(names);
    }
    return { rows };
  }

  /** Replaces the data with a generated call graph of about `edges` unique calls. */
  loadSynthetic(edges: number, seed = 42): { rows: number } {
    this.columns = { source: [], target: [], levels: [] };
    this.levelIds = [];
    this.levelDicts = [];
    this.levelNames = [];
    this.synthetic = generateSyntheticIndex(edges, seed);
    return { rows: this.synthetic.rows };
  }

  private pathIds(path: string[]): number[] | undefined {
    const ids: number[] = [];
    for (let i = 0; i < path.length && i < this.levelDicts.length; i++) {
      const id = this.levelDicts[i].get(path[i]);
      if (id === undefined) {
        return undefined;
      }
      ids.push(id);
    }
    return ids;
  }

  private rowMatches(r: number, ids: number[]): boolean {
    for (let i = 0; i < ids.length; i++) {
      if (this.levelIds[i][r] !== ids[i]) {
        return false;
      }
    }
    return true;
  }

  children(path: string[]): ChildrenResult {
    const level = Math.min(path.length, this.levelCount);
    const leaf = level >= this.levelCount;
    const ids = this.pathIds(path.slice(0, level));
    if (!ids) {
      return { level, values: [], leaf, rows: 0, uniqueFunctions: 0 };
    }
    if (this.synthetic) {
      return {
        level: 0,
        values: [],
        leaf: true,
        rows: this.synthetic.rows,
        uniqueFunctions: this.synthetic.names.length,
      };
    }

    const rows = this.columns.source.length;
    let matched = 0;
    if (!leaf) {
      const counts = new Int32Array(this.levelNames[level].length);
      const next = this.levelIds[level];
      for (let r = 0; r < rows; r++) {
        if (this.rowMatches(r, ids)) {
          matched++;
          counts[next[r]]++;
        }
      }
      const values: LevelValue[] = [];
      counts.forEach((n, id) => {
        if (n > 0) {
          values.push({ value: this.levelNames[level][id], rows: n });
        }
      });
      values.sort((a, b) => collator.compare(a.value, b.value));
      return { level, values, leaf, rows: matched, uniqueFunctions: 0 };
    }

    const unique = new Set<string>();
    const { source, target } = this.columns;
    for (let r = 0; r < rows; r++) {
      if (this.rowMatches(r, ids)) {
        matched++;
        const s = toName(source[r]);
        const t = toName(target[r]);
        if (s !== undefined) {
          unique.add(s);
        }
        if (t !== undefined) {
          unique.add(t);
        }
      }
    }
    return { level, values: [], leaf, rows: matched, uniqueFunctions: unique.size };
  }

  /** Builds the call graph index for the rows under `path`. */
  build(path: string[]): GraphIndex {
    if (this.synthetic) {
      return this.synthetic;
    }
    const ids = this.pathIds(path.slice(0, this.levelCount)) ?? [];
    const { source, target, count, duration } = this.columns;
    const rows = source.length;

    const dict = new Map<string, number>();
    const names: string[] = [];
    const firstRow: number[] = [];
    const intern = (name: string, row: number) => {
      let id = dict.get(name);
      if (id === undefined) {
        id = names.length;
        dict.set(name, id);
        names.push(name);
        firstRow.push(row);
      }
      return id;
    };

    const edgeByKey = new Map<number, number>();
    const from: number[] = [];
    const to: number[] = [];
    const calls: number[] = [];
    const dur: number[] = [];
    let matched = 0;

    for (let r = 0; r < rows; r++) {
      if (ids.length && !this.rowMatches(r, ids)) {
        continue;
      }
      const s = toName(source[r]);
      const t = toName(target[r]);
      if (s === undefined && t === undefined) {
        continue;
      }
      matched++;
      if (s === undefined || t === undefined) {
        // A row with only one side still registers the function (for example an entry point).
        intern((s ?? t) as string, r);
        continue;
      }
      const a = intern(s, r);
      const b = intern(t, r);
      const key = a * KEY_SHIFT + b;
      const c = count ? toNumber(count[r], 1) : 1;
      const d = duration ? toNumber(duration[r], 0) : 0;
      const e = edgeByKey.get(key);
      if (e === undefined) {
        edgeByKey.set(key, from.length);
        from.push(a);
        to.push(b);
        calls.push(c);
        dur.push(d);
      } else {
        calls[e] += c;
        dur[e] += d;
      }
    }

    return buildIndex(
      names,
      Int32Array.from(firstRow),
      Int32Array.from(from),
      Int32Array.from(to),
      Float64Array.from(calls),
      Float64Array.from(dur),
      matched,
      Boolean(duration)
    );
  }
}

/** Turns merged edges into CSR adjacency lists, totals and entry points. */
export function buildIndex(
  names: string[],
  firstRow: Int32Array,
  edgeFrom: Int32Array,
  edgeTo: Int32Array,
  edgeCalls: Float64Array,
  edgeDuration: Float64Array,
  rows: number,
  hasDuration: boolean
): GraphIndex {
  const n = names.length;
  const m = edgeFrom.length;
  const outOffsets = new Int32Array(n + 1);
  const inOffsets = new Int32Array(n + 1);
  const callsIn = new Float64Array(n);
  const callsOut = new Float64Array(n);
  const durationIn = new Float64Array(n);
  const inDegreeNoSelf = new Int32Array(n);
  let maxEdgeCalls = 0;

  for (let e = 0; e < m; e++) {
    const a = edgeFrom[e];
    const b = edgeTo[e];
    outOffsets[a + 1]++;
    inOffsets[b + 1]++;
    callsOut[a] += edgeCalls[e];
    callsIn[b] += edgeCalls[e];
    durationIn[b] += edgeDuration[e];
    if (a !== b) {
      inDegreeNoSelf[b]++;
    }
    if (edgeCalls[e] > maxEdgeCalls) {
      maxEdgeCalls = edgeCalls[e];
    }
  }
  for (let i = 0; i < n; i++) {
    outOffsets[i + 1] += outOffsets[i];
    inOffsets[i + 1] += inOffsets[i];
  }

  const outEdges = new Int32Array(m);
  const inEdges = new Int32Array(m);
  const outFill = outOffsets.slice(0, n);
  const inFill = inOffsets.slice(0, n);
  for (let e = 0; e < m; e++) {
    outEdges[outFill[edgeFrom[e]]++] = e;
    inEdges[inFill[edgeTo[e]]++] = e;
  }

  // Most-called children / callers first, so "top K" is simply the segment head.
  const byCalls = (x: number, y: number) => edgeCalls[y] - edgeCalls[x] || x - y;
  const sortSegments = (offsets: Int32Array, list: Int32Array) => {
    for (let i = 0; i < n; i++) {
      const start = offsets[i];
      const end = offsets[i + 1];
      if (end - start > 1) {
        list.subarray(start, end).sort(byCalls);
      }
    }
  };
  sortSegments(outOffsets, outEdges);
  sortSegments(inOffsets, inEdges);

  const rootList: number[] = [];
  for (let i = 0; i < n; i++) {
    if (inDegreeNoSelf[i] === 0) {
      rootList.push(i);
    }
  }
  if (rootList.length === 0 && n > 0) {
    // Every function is part of a cycle: fall back to the busiest callers.
    const all = Array.from({ length: n }, (_, i) => i);
    all.sort((x, y) => callsOut[y] - callsOut[x]);
    rootList.push(...all.slice(0, Math.min(50, n)));
  }
  rootList.sort((x, y) => callsOut[y] - callsOut[x] || x - y);

  return {
    names,
    firstRow,
    outOffsets,
    outEdges,
    inOffsets,
    inEdges,
    edgeFrom,
    edgeTo,
    edgeCalls,
    edgeDuration,
    callsIn,
    callsOut,
    durationIn,
    roots: Int32Array.from(rootList),
    rows,
    hasDuration,
    maxEdgeCalls,
  };
}

/** The typed-array buffers of an index, for zero-copy postMessage transfer. */
export function indexTransferables(index: GraphIndex): ArrayBuffer[] {
  return [
    index.firstRow,
    index.outOffsets,
    index.outEdges,
    index.inOffsets,
    index.inEdges,
    index.edgeFrom,
    index.edgeTo,
    index.edgeCalls,
    index.edgeDuration,
    index.callsIn,
    index.callsOut,
    index.durationIn,
    index.roots,
  ].map((a) => a.buffer as ArrayBuffer);
}

// ---------------------------------------------------------------------------
// Synthetic data, used by the "stress test" option to try millions of calls
// without needing a data source that can deliver them.

const MODULES = [
  'app',
  'camera',
  'sensor',
  'isp',
  'codec',
  'storage',
  'ui',
  'net',
  'ml',
  'gpu',
  'audio',
  'metadata',
  'thumbnail',
  'gallery',
  'sync',
  'auth',
  'cache',
  'log',
  'db',
  'io',
];
const VERBS = [
  'init',
  'load',
  'parse',
  'process',
  'update',
  'render',
  'encode',
  'decode',
  'read',
  'write',
  'flush',
  'compute',
  'merge',
  'apply',
  'build',
  'resolve',
];
const NOUNS = [
  'Frame',
  'Buffer',
  'Config',
  'Session',
  'Tile',
  'Pixel',
  'Stream',
  'Header',
  'Index',
  'Layer',
  'Queue',
  'Task',
  'Block',
  'Kernel',
  'Node',
  'Chunk',
];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateSyntheticIndex(targetEdges: number, seed = 42): GraphIndex {
  const edges = Math.max(10, Math.floor(targetEdges));
  const fnCount = Math.max(20, Math.floor(edges / 4));
  const rand = mulberry32(seed);
  const names: string[] = new Array(fnCount);
  for (let i = 0; i < fnCount; i++) {
    const mod = MODULES[i % MODULES.length];
    const verb = VERBS[Math.floor(i / MODULES.length) % VERBS.length];
    const noun = NOUNS[Math.floor(i / (MODULES.length * VERBS.length)) % NOUNS.length];
    names[i] = `${mod}.${verb}${noun}_${i}`;
  }
  names[0] = 'main';

  // Callees always have a higher id than callers (plus rare recursion), so ids
  // below `rootCount` are entry points and depth grows with the id.
  const rootCount = Math.min(8, fnCount);
  const seen = new Set<number>();
  const from = new Int32Array(edges);
  const to = new Int32Array(edges);
  const calls = new Float64Array(edges);
  const dur = new Float64Array(edges);
  let m = 0;
  // Make sure every non-root function has at least one caller.
  for (let b = rootCount; b < fnCount && m < edges; b++) {
    const a = Math.floor(rand() * Math.min(b, Math.max(rootCount, b * 0.8)));
    seen.add(a * KEY_SHIFT + b);
    from[m] = a;
    to[m] = b;
    m++;
  }
  let guard = 0;
  while (m < edges && guard++ < edges * 4) {
    const a = Math.floor(Math.pow(rand(), 1.4) * (fnCount - 1));
    const span = Math.min(fnCount - a - 1, 5000);
    const recursion = rand() < 0.002;
    const b = recursion ? a : a + 1 + Math.floor(Math.pow(rand(), 2) * span);
    if (b >= fnCount) {
      continue;
    }
    const key = a * KEY_SHIFT + b;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    from[m] = a;
    to[m] = b;
    m++;
  }
  for (let e = 0; e < m; e++) {
    calls[e] = 1 + Math.floor(Math.pow(rand(), 6) * 5000);
    dur[e] = Math.round(calls[e] * (0.05 + rand() * 2) * 100) / 100;
  }
  return buildIndex(
    names,
    new Int32Array(fnCount).fill(-1),
    from.slice(0, m),
    to.slice(0, m),
    calls.slice(0, m),
    dur.slice(0, m),
    m,
    true
  );
}
