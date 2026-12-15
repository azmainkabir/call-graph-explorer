// SPDX-License-Identifier: Apache-2.0

import { GraphEngine, generateSyntheticIndex } from './graphEngine';
import { explore, findEntryChain, hottest, searchFunctions } from './explore';

const rows = [
  // task, round, caller, callee, calls, ms
  ['capture', '1', 'main', 'capture', 1, 900],
  ['capture', '1', 'capture', 'isp.denoise', 2, 300],
  ['capture', '1', 'capture', 'isp.denoise', 3, 200],
  ['capture', '1', 'capture', 'codec.encode', 1, 250],
  ['capture', '1', 'isp.denoise', 'isp.denoise', 4, 50],
  ['capture', '2', 'main', 'capture', 1, 800],
  ['gallery', '1', 'main', 'gallery.open', 1, 120],
];
const col = (i: number) => rows.map((r) => r[i]);

function engine() {
  const e = new GraphEngine();
  e.load({ levels: [col(0), col(1)], source: col(2), target: col(3), count: col(4), duration: col(5) });
  return e;
}

describe('GraphEngine', () => {
  it('lists drill-down values and the leaf count', () => {
    const e = engine();
    expect(e.children([]).values).toEqual([
      { value: 'capture', rows: 6 },
      { value: 'gallery', rows: 1 },
    ]);
    expect(e.children(['capture']).values.map((v) => v.value)).toEqual(['1', '2']);
    const leaf = e.children(['capture', '1']);
    expect(leaf.leaf).toBe(true);
    expect(leaf.rows).toBe(5);
    expect(leaf.uniqueFunctions).toBe(4);
  });

  it('merges duplicate calls and sums counts and durations', () => {
    const ix = engine().build(['capture', '1']);
    expect(ix.names).toEqual(['main', 'capture', 'isp.denoise', 'codec.encode']);
    expect(ix.edgeFrom.length).toBe(4);
    const capture = ix.names.indexOf('capture');
    const denoise = ix.names.indexOf('isp.denoise');
    // Most-called child comes first.
    const first = ix.outEdges[ix.outOffsets[capture]];
    expect(ix.edgeTo[first]).toBe(denoise);
    expect(ix.edgeCalls[first]).toBe(5);
    expect(ix.edgeDuration[first]).toBe(500);
    // Recursion does not stop isp.denoise from being reachable, and main is the only entry point.
    expect(Array.from(ix.roots)).toEqual([ix.names.indexOf('main')]);
  });

  it('builds the whole data set when there are no levels', () => {
    const e = new GraphEngine();
    e.load({ levels: [], source: col(2), target: col(3) });
    const ix = e.build([]);
    expect(ix.names.length).toBe(5);
    expect(ix.edgeCalls[0]).toBe(2); // main → capture, two rows
  });
});

describe('explore', () => {
  it('shows top K children and a +N more node', () => {
    const ix = engine().build(['capture', '1']);
    const r = explore(ix, {
      roots: [],
      direction: 'callees',
      depth: 5,
      topK: 1,
      maxNodes: 100,
      expanded: new Map(),
      collapsed: new Set(),
    });
    expect(r.functions.map((f) => ix.names[f.id])).toEqual(['main', 'capture', 'isp.denoise']);
    expect(r.more).toEqual([expect.objectContaining({ remaining: 1 })]);
    // The self call is drawn as a back edge.
    expect(r.edges.some((e) => e.back && e.from === e.to)).toBe(true);
  });

  it('finds the call chain from an entry point', () => {
    const ix = engine().build(['capture', '1']);
    const chain = findEntryChain(ix, ix.names.indexOf('codec.encode'));
    expect(chain.map((i) => ix.names[i])).toEqual(['main', 'capture', 'codec.encode']);
  });

  it('starts bottom-up views at the most-called functions', () => {
    const ix = engine().build(['capture', '1']);
    expect(hottest(ix, 2).map((i) => ix.names[i])).toEqual(['isp.denoise', 'capture']);
    const r = explore(ix, {
      roots: [],
      direction: 'callers',
      depth: 1,
      topK: 1,
      maxNodes: 100,
      expanded: new Map(),
      collapsed: new Set(),
    });
    expect(ix.names[r.functions[0].id]).toBe('isp.denoise');
  });

  it('searches with prefix matches first', () => {
    const ix = engine().build(['capture', '1']);
    expect(searchFunctions(ix, 'cap').map((h) => h.name)).toEqual(['capture']);
    expect(searchFunctions(ix, 'en').map((h) => h.name)).toEqual(['isp.denoise', 'codec.encode']);
  });
});

describe('scale', () => {
  it('indexes one million calls and explores them quickly', () => {
    const t0 = performance.now();
    const ix = generateSyntheticIndex(1_000_000);
    const buildMs = performance.now() - t0;
    expect(ix.edgeFrom.length).toBe(1_000_000);

    const t1 = performance.now();
    const r = explore(ix, {
      roots: [],
      direction: 'callees',
      depth: 6,
      topK: 10,
      maxNodes: 500,
      expanded: new Map(),
      collapsed: new Set(),
    });
    const deep = ix.names.length - 1;
    const chain = findEntryChain(ix, deep);
    const hits = searchFunctions(ix, 'renderTile');
    const exploreMs = performance.now() - t1;

    expect(r.functions.length).toBeGreaterThan(400);
    expect(r.functions.length).toBeLessThanOrEqual(500);
    const small = explore(ix, {
      roots: [],
      direction: 'callees',
      depth: 6,
      topK: 10,
      maxNodes: 500,
      autoBudget: 100,
      expanded: new Map(),
      collapsed: new Set(),
    });
    expect(small.functions.length).toBeLessThanOrEqual(100);
    expect(small.functions.some((f) => f.state === 'collapsed')).toBe(true);
    expect(chain[chain.length - 1]).toBe(deep);
    expect(chain.length).toBeGreaterThan(2);
    expect(hits.length).toBeGreaterThan(0);
    // Generous bounds so slow CI machines pass; locally this is far lower.
    expect(buildMs).toBeLessThan(20000);
    expect(exploreMs).toBeLessThan(2000);
    console.warn(`1M calls: index ${Math.round(buildMs)} ms, explore+chain+search ${Math.round(exploreMs)} ms`);
  });

  it('indexes one million raw rows through the engine', () => {
    const n = 1_000_000;
    const source: string[] = new Array(n);
    const target: string[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const a = i % 50000;
      source[i] = `fn_${a}`;
      target[i] = `fn_${a + 1 + (i % 7)}`;
    }
    const t0 = performance.now();
    const e = new GraphEngine();
    e.load({ levels: [], source, target });
    const ix = e.build([]);
    const ms = performance.now() - t0;
    expect(ix.names.length).toBe(50007);
    expect(ix.edgeFrom.length).toBe(350000);
    console.warn(`1M raw rows: load+build ${Math.round(ms)} ms`);
  });
});

describe('explore depth', () => {
  const base = {
    roots: [],
    direction: 'callees' as const,
    topK: 8,
    maxNodes: 100,
    expanded: new Map(),
    collapsed: new Set<number>(),
  };

  it('reports when more depth would show more', () => {
    // main → capture → {isp.denoise, codec.encode}: three levels in all.
    const ix = engine().build(['capture', '1']);
    const d1 = explore(ix, { ...base, depth: 1 });
    expect(d1.autoDepth).toBe(1);
    expect(d1.depthLimited).toBe(true);
    const d2 = explore(ix, { ...base, depth: 2 });
    expect(d2.autoDepth).toBe(2);
    // isp.denoise only calls itself, which is already shown: nothing deeper to see.
    expect(d2.depthLimited).toBe(false);
    // Past the deepest call, more depth changes nothing and says so.
    const d5 = explore(ix, { ...base, depth: 5 });
    const d9 = explore(ix, { ...base, depth: 9 });
    expect(d5.depthLimited).toBe(false);
    expect(d9.functions.length).toBe(d5.functions.length);
    expect(d5.autoDepth).toBe(3);
    expect(d2.functions.length).toBe(d5.functions.length);
  });

  it('tells the budget apart from the depth', () => {
    const ix = generateSyntheticIndex(20000, 7);
    const r = explore(ix, { ...base, depth: 30, maxNodes: 5000, autoBudget: 50 });
    expect(r.budgetLimited).toBe(true);
    expect(r.depthLimited).toBe(false);
    expect(r.functions.length).toBeLessThanOrEqual(50);
  });
});
