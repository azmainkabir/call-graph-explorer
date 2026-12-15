// SPDX-License-Identifier: Apache-2.0
//
// Drill-down levels → call graph explorer.
//
// 1. Levels view: as in the original panel, the drill-down fields are shown as
//    a breadcrumb of nodes; clicking a value goes one level deeper, and at the
//    deepest level a "(N functions)" node opens the call graph.
// 2. Graph view: starts at the entry points and expands a few levels. Each
//    function shows its most-called children first and a "+N more" node for
//    the rest. Double-click expands or collapses, search jumps to any function
//    and shows the call chain that leads to it.

import React, { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { css, cx } from '@emotion/css';
import { DataFrame, GrafanaTheme2 } from '@grafana/data';
import {
  Badge,
  Button,
  IconButton,
  Input,
  LoadingPlaceholder,
  RadioButtonGroup,
  useStyles2,
  useTheme2,
  Tooltip,
} from '@grafana/ui';
import type { Edge, IdType, Node, Options } from 'vis-network/standalone';
import { createEngineClient, EngineClient } from '../engine/client';
import { ChildrenResult, EngineColumns, GraphIndex } from '../engine/graphEngine';
import {
  Direction,
  explore,
  ExploreResult,
  findEntryChain,
  hottest,
  ROOTS_PARENT,
  searchFunctions,
} from '../engine/explore';
import { PanelOptions } from '../types';
import { colorFromName, formatCount, formatDuration, middleEllipsis, mixColors, moduleOf } from '../utils';
import { CanvasNode, NetworkCanvas } from './NetworkCanvas';
import { EdgeTip, FunctionTip, TipCard } from './Tooltips';
import { leafCount, LayoutId, LayoutItem, LayoutOptions, treeLayout } from '../engine/layout';

export type EngineInput =
  { kind: 'frame'; rows: number; columns: EngineColumns } | { kind: 'synthetic'; rows: number; edges: number };

interface Props {
  input: EngineInput;
  frame?: DataFrame;
  levelNames: string[];
  options: PanelOptions;
  width: number;
  height: number;
}

interface Nav {
  index: GraphIndex;
  roots: number[];
  chain?: number[];
  expanded: Map<number, number>;
  collapsed: Set<number>;
  direction: Direction;
  depth: number;
  fit: number;
  focus?: number;
  /** Node that keeps its place on screen while its branch opens or closes. */
  pin?: number;
  /** Layout kept while expanding, so the picture grows instead of being rebuilt. */
  lockedLayout?: LayoutOptions['direction'];
}

const TOOLBAR_HEIGHT = 40;
const LEVEL_PAGE = 60;
/** Functions shown by automatic depth expansion before the user expands more. */
const AUTO_BUDGET = 1500;
/** In 'auto' layout, trees wider than this many leaves are drawn radially. */
const AUTO_RADIAL_LEAVES = 40;

interface VisData {
  nodes: Node[];
  edges: Edge[];
  direction: LayoutOptions['direction'];
}
const pathKey = (path: string[]) => JSON.stringify(path);

export const CallGraphExplorer = ({ input, frame, levelNames, options, width, height }: Props) => {
  const theme = useTheme2();
  const styles = useStyles2(getStyles);
  const levelCount = input.kind === 'synthetic' ? 0 : levelNames.length;

  // --- Engine lifecycle (results are tagged with the input/path they belong to) ---
  const [loaded, setLoaded] = useState<
    { input: EngineInput; client: EngineClient } | { input: EngineInput; error: string }
  >();
  const [children, setChildren] = useState<{ client: EngineClient; key: string; result: ChildrenResult }>();
  const [built, setBuilt] = useState<{ client: EngineClient; key: string; index: GraphIndex }>();
  const [path, setPath] = useState<string[]>([]);
  const [view, setView] = useState<'levels' | 'graph'>('levels');
  const [levelLimit, setLevelLimit] = useState(LEVEL_PAGE);
  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeHit, setActiveHit] = useState(0);
  const [selected, setSelected] = useState<number>();
  const [nav, setNav] = useState<Nav>();

  const useWorker = input.kind === 'synthetic' || input.rows >= options.workerThreshold;

  useEffect(() => {
    const client = createEngineClient(useWorker);
    let alive = true;
    const req =
      input.kind === 'synthetic'
        ? ({ type: 'synthetic', edges: input.edges } as const)
        : ({ type: 'load', columns: input.columns } as const);
    client.load(req).then(
      () => alive && setLoaded({ input, client }),
      (e: Error) => alive && setLoaded({ input, error: e.message })
    );
    return () => {
      alive = false;
      client.dispose();
    };
  }, [input, useWorker]);

  const client = loaded && loaded.input === input && 'client' in loaded ? loaded.client : undefined;
  const loadError = loaded && loaded.input === input && 'error' in loaded ? loaded.error : undefined;
  const effectivePath = useMemo(() => path.slice(0, levelCount), [path, levelCount]);
  const key = pathKey(effectivePath);
  const atLeaf = effectivePath.length >= levelCount;
  const showGraph = levelCount === 0 || (view === 'graph' && atLeaf);

  useEffect(() => {
    if (!client || showGraph) {
      return;
    }
    let alive = true;
    client.children(effectivePath).then((result) => alive && setChildren({ client, key, result }));
    return () => {
      alive = false;
    };
  }, [client, effectivePath, key, showGraph]);

  useEffect(() => {
    if (!client || !showGraph) {
      return;
    }
    let alive = true;
    client.build(effectivePath).then((index) => alive && setBuilt({ client, key, index }));
    return () => {
      alive = false;
    };
  }, [client, effectivePath, key, showGraph]);

  const levelResult = children && children.client === client && children.key === key ? children.result : undefined;
  const index = built && built.client === client && built.key === key ? built.index : undefined;

  // --- Navigation state for the current index (reset whenever the index changes) ---
  const current: Nav | undefined = useMemo(() => {
    if (!index) {
      return undefined;
    }
    if (nav && nav.index === index) {
      return nav;
    }
    return {
      index,
      roots: [],
      expanded: new Map(),
      collapsed: new Set(),
      direction: options.direction,
      depth: options.initialDepth,
      fit: 0,
    };
  }, [index, nav, options.direction, options.initialDepth]);

  const update = useCallback(
    (fn: (n: Nav) => Partial<Nav>) => {
      if (current) {
        const patch = fn(current);
        // A new view (it re-fits) starts with a free layout and nothing pinned.
        const reset = 'fit' in patch ? { pin: undefined, lockedLayout: undefined } : {};
        setNav({ ...current, ...reset, ...patch });
      }
    },
    [current]
  );

  const result: ExploreResult | undefined = useMemo(() => {
    if (!current) {
      return undefined;
    }
    return explore(current.index, {
      roots: current.roots,
      chain: current.chain,
      direction: current.direction,
      depth: current.depth,
      topK: options.topK,
      maxNodes: Math.max(20, options.maxVisibleNodes),
      autoBudget: Math.min(Math.max(20, options.maxVisibleNodes), AUTO_BUDGET),
      expanded: current.expanded,
      collapsed: current.collapsed,
    });
  }, [current, options.topK, options.maxVisibleNodes]);

  // --- Actions ---
  const focusFunction = useCallback(
    (id: number, direction?: Direction) =>
      update((n) => {
        const dir = direction ?? n.direction;
        return {
          roots: [id],
          chain: dir === 'callees' ? findEntryChain(n.index, id) : undefined,
          direction: dir,
          expanded: new Map(),
          collapsed: new Set(),
          fit: n.fit + 1,
          focus: undefined,
        };
      }),
    [update]
  );

  const toggleExpand = useCallback(
    (id: number, layout?: LayoutOptions['direction']) =>
      update((n) => {
        const fn = result?.functions.find((f) => f.id === id);
        const expanded = new Map(n.expanded);
        const collapsed = new Set(n.collapsed);
        if (fn?.state === 'expanded') {
          expanded.delete(id);
          collapsed.add(id);
        } else {
          collapsed.delete(id);
          expanded.set(id, expanded.get(id) ?? options.topK);
        }
        return { expanded, collapsed, pin: id, lockedLayout: layout ?? n.lockedLayout };
      }),
    [update, result, options.topK]
  );

  const showMore = useCallback(
    (parent: number, layout?: LayoutOptions['direction']) =>
      update((n) => {
        const expanded = new Map(n.expanded);
        expanded.set(parent, (expanded.get(parent) ?? options.topK) + options.topK * 2);
        return {
          expanded,
          pin: parent === ROOTS_PARENT ? undefined : parent,
          lockedLayout: layout ?? n.lockedLayout,
        };
      }),
    [update, options.topK]
  );

  const goToLevel = (depth: number) => {
    setPath(effectivePath.slice(0, depth));
    setView('levels');
    setLevelLimit(LEVEL_PAGE);
    setSearch('');
  };

  const onBack = () => {
    if (showGraph && current && (current.roots.length || current.chain)) {
      update((n) => ({ roots: [], chain: undefined, expanded: new Map(), collapsed: new Set(), fit: n.fit + 1 }));
      setSelected(undefined);
    } else if (showGraph && levelCount > 0) {
      setView('levels');
      setSelected(undefined);
    } else if (effectivePath.length > 0) {
      goToLevel(effectivePath.length - 1);
    }
  };

  const onNodeClick = (id: IdType | undefined) => {
    if (id === undefined) {
      setSelected(undefined);
      return;
    }
    if (typeof id === 'number') {
      setSelected(id);
      return;
    }
    const s = String(id);
    if (s.startsWith('more:')) {
      showMore(Number(s.slice(5)), data.direction);
    } else if (s === 'level:more') {
      setLevelLimit((l) => l + LEVEL_PAGE * 2);
    } else if (s.startsWith('crumb:')) {
      goToLevel(Number(s.slice(6)));
    } else if (s.startsWith('value:')) {
      setPath([...effectivePath, s.slice(6)]);
      setLevelLimit(LEVEL_PAGE);
      setSearch('');
    } else if (s === 'count') {
      setView('graph');
      setSearch('');
    }
  };

  const onNodeDoubleClick = (id: IdType) => {
    if (typeof id === 'number') {
      toggleExpand(id, data.direction);
    }
  };

  // --- vis-network data ---
  const fontFace = theme.typography.fontFamily;
  const textColor = theme.colors.text.primary;
  const labelBg = theme.colors.background.primary;
  // Outline-only circles: the inside matches the panel, a faint tint shows on hover/selection.
  const fill = theme.colors.background.primary;
  const tint = useCallback((c: string, a = 0.22) => mixColors(fill, c, a), [fill]);
  const colorOf = useCallback(
    (name: string) => colorFromName(options.colorMode === 'module' ? moduleOf(name) : name, theme.isDark ? 62 : 42),
    [options.colorMode, theme.isDark]
  );
  const canvasW = width;
  const canvasH = Math.max(1, height - TOOLBAR_HEIGHT);
  /**
   * Positions the items. 'auto' tries top-down, left-right and (for wide trees)
   * radial, and keeps the one that fits the panel at the largest zoom, so labels
   * stay readable. Each try is a single O(n) pass.
   */
  const arrange = useCallback(
    (
      items: LayoutItem[],
      lock?: LayoutOptions['direction']
    ): { direction: LayoutOptions['direction']; pos: Map<LayoutId, { x: number; y: number }> } => {
      const presets: Record<LayoutOptions['direction'], LayoutOptions> = {
        UD: { direction: 'UD', levelSeparation: 145, nodeSpacing: 155 },
        LR: { direction: 'LR', levelSeparation: 240, nodeSpacing: 115 },
        radial: { direction: 'radial', levelSeparation: 200, nodeSpacing: 70 },
      };
      const candidates: Array<LayoutOptions['direction']> = lock
        ? [lock]
        : options.layoutDirection !== 'auto'
          ? [options.layoutDirection]
          : leafCount(items) > AUTO_RADIAL_LEAVES
            ? ['UD', 'LR', 'radial']
            : ['UD', 'LR'];
      let best: { direction: LayoutOptions['direction']; pos: Map<LayoutId, { x: number; y: number }> } | undefined;
      let bestScale = -1;
      for (const dir of candidates) {
        const pos = treeLayout(items, presets[dir]);
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        pos.forEach((p) => {
          minX = Math.min(minX, p.x);
          maxX = Math.max(maxX, p.x);
          minY = Math.min(minY, p.y);
          maxY = Math.max(maxY, p.y);
        });
        // Zooming in past 1.2 never happens, so layouts that both fit are equal.
        const fitScale = Math.min(1.2, canvasW / (maxX - minX + 240), canvasH / (maxY - minY + 140));
        // Prefer top-down unless another layout is clearly easier to read.
        const score = dir === 'UD' ? fitScale * 1.15 + 0.001 : fitScale;
        if (score > bestScale) {
          bestScale = score;
          best = { direction: dir, pos };
        }
      }
      return best!;
    },
    [options.layoutDirection, canvasW, canvasH]
  );

  const graphData = useMemo((): VisData => {
    if (!current || !result) {
      return { nodes: [], edges: [], direction: 'UD' };
    }
    const ix = current.index;
    const callWord = current.direction === 'callees' ? 'callee' : 'caller';
    const items: LayoutItem[] = result.functions.map((f) => ({
      id: f.id,
      parent: f.parent >= 0 ? f.parent : undefined,
      level: f.level,
    }));
    for (const m of result.more) {
      items.push({ id: m.id, parent: m.parent >= 0 ? m.parent : undefined, level: m.level });
    }
    const { direction, pos } = arrange(items, current.lockedLayout);
    const maxIn = Math.log1p(Math.max(1, ...result.functions.map((f) => ix.callsIn[f.id])));

    const nodes: CanvasNode[] = result.functions.map((f) => {
      const name = ix.names[f.id];
      const c = colorOf(name);
      const hidden = f.state === 'collapsed' ? f.degree : 0;
      const p = pos.get(f.id)!;
      return {
        id: f.id,
        x: p.x,
        y: p.y,
        anchor: f.parent >= 0 ? f.parent : undefined,
        label: twoLineLabel(name) + (hidden ? `\n▸ ${formatCount(hidden)} ${callWord}${hidden === 1 ? '' : 's'}` : ''),
        shape: 'dot',
        size: 9 + (13 * Math.log1p(ix.callsIn[f.id])) / maxIn,
        borderWidth: f.isRoot ? 3.5 : 2.5,
        borderWidthSelected: f.isRoot ? 4.5 : 3.5,
        shapeProperties: { borderDashes: f.state === 'chain' ? [4, 3] : false },
        color: {
          border: c,
          background: fill,
          highlight: { border: c, background: tint(c, 0.35) },
          hover: { border: c, background: tint(c) },
        },
        font: { color: textColor, face: fontFace, size: 13, strokeWidth: 0, background: labelBg, vadjust: 2 },
      };
    });
    for (const m of result.more) {
      const p = pos.get(m.id)!;
      nodes.push({
        id: m.id,
        x: p.x,
        y: p.y,
        anchor: m.parent >= 0 ? m.parent : undefined,
        label: `+${formatCount(m.remaining)} more`,
        shape: 'dot',
        size: 7,
        borderWidth: 1.5,
        shapeProperties: { borderDashes: [2, 2] },
        color: {
          border: theme.colors.text.secondary,
          background: fill,
          hover: { border: textColor, background: theme.colors.action.hover },
        },
        font: { color: theme.colors.text.secondary, face: fontFace, size: 12, background: labelBg },
      });
    }
    const maxLog = Math.log1p(ix.maxEdgeCalls || 1);
    // In big views, links to functions that are already shown elsewhere are
    // mostly noise; keep the tree edges only.
    const crowded = result.functions.length > 800;
    const edges: Edge[] = result.edges
      .filter((e) => !(crowded && e.back))
      .map((e) => {
        if (e.edge < 0) {
          return {
            id: e.id,
            from: e.from,
            to: e.to,
            dashes: [2, 4],
            arrows: { to: { enabled: false } },
            color: { color: theme.colors.border.strong },
          };
        }
        const calls = ix.edgeCalls[e.edge];
        return {
          id: e.id,
          from: e.from,
          to: e.to,
          width: 0.8 + (3.5 * Math.log1p(calls)) / maxLog,
          dashes: e.back,
          // Calls to an already shown function arc, so they don't run along a level.
          // vis-network draws labels of curved edges at the origin, so these show
          // their count in the tooltip only.
          smooth: e.back ? { enabled: true, type: 'curvedCW', roundness: 0.25 } : undefined,
          label: options.showEdgeLabels && !e.back ? `×${formatCount(calls)}` : undefined,
          color: {
            color: colorOf(ix.names[ix.edgeFrom[e.edge]]),
            opacity: 0.6,
            hover: textColor,
            highlight: textColor,
          },
        };
      });
    return { nodes, edges, direction };
  }, [current, result, colorOf, options.showEdgeLabels, theme, textColor, fontFace, labelBg, fill, tint, arrange]);

  const levelData = useMemo((): VisData => {
    if (showGraph) {
      return { nodes: [], edges: [], direction: 'UD' };
    }
    const items: LayoutItem[] = [];
    const nodes: Node[] = [];
    const edges: Edge[] = [];
    const font = { color: textColor, face: fontFace, size: 13, strokeWidth: 0, background: labelBg };
    const crumb = (id: string, level: number, label: string, colorKey: string, parent?: string) => {
      items.push({ id, level, parent });
      const c = colorFromName(colorKey);
      nodes.push({
        id,
        label,
        shape: 'dot',
        size: 16,
        borderWidth: 3.5,
        color: {
          background: fill,
          border: c,
          highlight: { background: tint(c, 0.35), border: c },
          hover: { background: tint(c), border: c },
        },
        font,
      });
    };
    crumb('crumb:0', 0, `All data\n${formatCount(input.rows)} rows`, 'all');
    effectivePath.forEach((value, i) => {
      crumb(`crumb:${i + 1}`, i + 1, `${levelNames[i]}: ${value}`, value, `crumb:${i}`);
      edges.push({ id: `ce${i}`, from: `crumb:${i}`, to: `crumb:${i + 1}` });
    });
    const parent = `crumb:${effectivePath.length}`;
    const childLevel = effectivePath.length + 1;
    if (levelResult?.leaf) {
      items.push({ id: 'count', level: childLevel, parent });
      nodes.push({
        id: 'count',
        label: `(${formatCount(levelResult.uniqueFunctions)} Nodes)\nopen call graph`,
        shape: 'dot',
        size: 22,
        borderWidth: 3.5,
        color: {
          background: tint(theme.colors.primary.main, 0.15),
          border: theme.colors.primary.main,
          hover: { background: tint(theme.colors.primary.main, 0.35), border: theme.colors.primary.main },
          highlight: { background: tint(theme.colors.primary.main, 0.35), border: theme.colors.primary.main },
        },
        font: { ...font, size: 14 },
      });
      edges.push({ id: 'ccount', from: parent, to: 'count' });
    } else if (levelResult) {
      const q = search.trim().toLowerCase();
      const values = q ? levelResult.values.filter((v) => v.value.toLowerCase().includes(q)) : levelResult.values;
      const maxRows = Math.log1p(Math.max(1, ...values.map((v) => v.rows)));
      values.slice(0, levelLimit).forEach((v) => {
        const id = `value:${v.value}`;
        const c = colorFromName(v.value);
        items.push({ id, level: childLevel, parent });
        nodes.push({
          id,
          label: `${middleEllipsis(v.value, 24)}\n${formatCount(v.rows)} rows`,
          shape: 'dot',
          size: 8 + (10 * Math.log1p(v.rows)) / maxRows,
          borderWidth: 2.5,
          color: {
            background: fill,
            border: c,
            hover: { background: tint(c), border: c },
            highlight: { background: tint(c, 0.35), border: c },
          },
          font,
        });
        edges.push({ id: `cv${id}`, from: parent, to: id });
      });
      if (values.length > levelLimit) {
        items.push({ id: 'level:more', level: childLevel, parent });
        nodes.push({
          id: 'level:more',
          label: `+${formatCount(values.length - levelLimit)} more`,
          shape: 'dot',
          size: 7,
          shapeProperties: { borderDashes: [2, 2] },
          color: { background: fill, border: theme.colors.text.secondary },
          font: { ...font, color: theme.colors.text.secondary, size: 11 },
        });
        edges.push({ id: 'cmore', from: parent, to: 'level:more', dashes: true });
      }
    }
    const { direction, pos } = arrange(items);
    for (const n of nodes) {
      Object.assign(n, pos.get(n.id as string));
    }
    return { nodes, edges, direction };
  }, [
    showGraph,
    tint,
    levelResult,
    effectivePath,
    levelNames,
    input.rows,
    search,
    levelLimit,
    theme,
    textColor,
    fontFace,
    labelBg,
    fill,
    arrange,
  ]);

  const data = showGraph ? graphData : levelData;

  // --- Hover cards ---
  const fnById = useMemo(() => new Map((result?.functions ?? []).map((f) => [f.id, f])), [result]);
  const renderTooltip = (kind: 'node' | 'edge', id: IdType): ReactNode => {
    const s = String(id);
    if (showGraph && current) {
      const ix = current.index;
      if (kind === 'edge') {
        if (!/^e\d+$/.test(s)) {
          return null;
        }
        const e = Number(s.slice(1));
        return <EdgeTip index={ix} edge={e} color={colorOf(ix.names[ix.edgeFrom[e]])} />;
      }
      if (typeof id === 'number') {
        const f = fnById.get(id);
        return (
          <FunctionTip
            index={ix}
            id={id}
            color={colorOf(ix.names[id])}
            state={f?.state}
            direction={current.direction}
            parent={f?.parent ?? -1}
          />
        );
      }
      const m = result?.more.find((x) => x.id === s);
      if (!m) {
        return null;
      }
      const what =
        m.parent === ROOTS_PARENT
          ? current.direction === 'callees'
            ? 'entry points'
            : 'hot functions'
          : current.direction;
      return (
        <TipCard
          color={theme.colors.text.secondary}
          dashed
          title={`${formatCount(m.remaining)} more ${what}`}
          subtitle={m.parent === ROOTS_PARENT ? undefined : ix.names[m.parent]}
          hint={`Click to show ${formatCount(Math.min(m.remaining, options.topK * 2))} more`}
        />
      );
    }
    if (kind !== 'node') {
      return null;
    }
    if (s.startsWith('value:') && levelResult) {
      const value = s.slice(6);
      const v = levelResult.values.find((x) => x.value === value);
      const next = levelNames[effectivePath.length + 1];
      return (
        <TipCard
          color={colorFromName(value)}
          title={value}
          subtitle={levelNames[effectivePath.length]}
          stats={[
            { label: 'Rows', value: formatCount(v?.rows ?? 0) },
            { label: 'All rows', value: formatCount(levelResult.rows) },
          ]}
          share={
            levelResult.rows
              ? { label: `of the rows at this level`, value: (v?.rows ?? 0) / levelResult.rows }
              : undefined
          }
          hint={next ? `Click to drill into ${next}` : 'Click to select'}
        />
      );
    }
    if (s === 'count' && levelResult) {
      return (
        <TipCard
          color={theme.colors.primary.main}
          title="Call graph"
          subtitle={effectivePath.map((v, i) => `${levelNames[i]}: ${v}`).join(' · ')}
          stats={[
            { label: 'Functions', value: formatCount(levelResult.uniqueFunctions) },
            { label: 'Rows', value: formatCount(levelResult.rows) },
          ]}
          hint="Click to open the call graph"
        />
      );
    }
    if (s.startsWith('crumb:')) {
      const d = Number(s.slice(6));
      return (
        <TipCard
          color={colorFromName(d === 0 ? 'all' : effectivePath[d - 1])}
          title={d === 0 ? 'All data' : effectivePath[d - 1]}
          subtitle={d === 0 ? `${formatCount(input.rows)} rows` : levelNames[d - 1]}
          hint={d === effectivePath.length ? 'Current level' : 'Click to go back to this level'}
        />
      );
    }
    if (s === 'level:more') {
      return <TipCard color={theme.colors.text.secondary} dashed title="More values" hint="Click to show more" />;
    }
    return null;
  };
  // The depth that is really in effect: a tree that ends sooner, or an
  // expansion stopped by the budget, shows fewer levels than requested.
  const shownDepth =
    current && result ? (result.depthLimited ? current.depth : Math.min(current.depth, result.autoDepth)) : 0;
  const lessDepthTip =
    shownDepth > 0
      ? `Expand ${shownDepth - 1} level${shownDepth === 2 ? '' : 's'} below the starting functions`
      : 'Only the starting functions are shown';
  const moreDepthTip = result?.depthLimited
    ? `Expand ${shownDepth + 1} levels below the starting functions`
    : result?.budgetLimited
      ? `Automatic expansion stops at ${formatCount(AUTO_BUDGET)} functions. Double-click a function to go deeper.`
      : 'Fully expanded: no function shown calls anything deeper';
  const visibleCount = data.nodes.length;
  // Above these sizes, drop the effects that cost per-frame rendering time.
  const big = visibleCount > 800;
  const huge = visibleCount > 2500;

  const networkOptions = useMemo((): Options => {
    return {
      autoResize: false,
      layout: { improvedLayout: false, hierarchical: { enabled: false } },
      // No physics and no stabilisation pass: positions are precomputed, and vis's own
      // post-stabilisation fit would fight the panel's fit.
      physics: { enabled: false, stabilization: { enabled: false, fit: false } },
      interaction: {
        hover: true,
        navigationButtons: false,
        keyboard: false,
        multiselect: false,
        tooltipDelay: 250,
        hideEdgesOnDrag: big,
        hideEdgesOnZoom: huge,
        zoomSpeed: 0.6,
      },
      nodes: {
        shape: 'dot',
        // Labels disappear while they would be too small to read, which keeps
        // zoomed-out views of thousands of functions fast and uncluttered.
        scaling: { label: { enabled: false, drawThreshold: 5 } },
      },
      edges: {
        arrows: { to: { enabled: true, scaleFactor: 0.5 } },
        smooth:
          big || data.direction === 'radial'
            ? false
            : {
                enabled: true,
                type: 'cubicBezier',
                forceDirection: data.direction === 'LR' ? 'horizontal' : 'vertical',
                roundness: 0.45,
              },
        // Upright call counts on a small backdrop read better than text
        // rotated along curved edges.
        font: {
          color: theme.colors.text.secondary,
          face: theme.typography.fontFamily,
          size: 11,
          strokeWidth: 0,
          background: theme.colors.background.primary,
          align: 'horizontal',
        },
        selectionWidth: 1.5,
        hoverWidth: 0.5,
      },
    };
  }, [big, huge, data.direction, theme]);

  // --- Search ---
  // Empty box: the most-called functions, the usual places to start digging.
  const hits = useMemo(() => {
    if (!showGraph || !index) {
      return [];
    }
    return search.trim()
      ? searchFunctions(index, search, 50)
      : hottest(index, 12).map((id) => ({ id, name: index.names[id] }));
  }, [showGraph, index, search]);
  const searchBox = useRef<HTMLDivElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [dropLeft, setDropLeft] = useState(0);
  const openSearch = () => {
    const box = searchBox.current?.getBoundingClientRect();
    const wrap = wrapperRef.current?.getBoundingClientRect();
    if (box && wrap) {
      setDropLeft(Math.max(0, Math.min(box.left - wrap.left, wrap.width - 380)));
    }
    setSearchOpen(true);
  };
  const pickHit = (id: number) => {
    focusFunction(id);
    setSelected(id);
    setSearchOpen(false);
  };
  useEffect(() => {
    document.getElementById(`call-graph-hit-${activeHit}`)?.scrollIntoView({ block: 'nearest' });
  }, [activeHit]);

  const fitKey = showGraph
    ? `g:${key}:${current?.fit ?? 0}:${current?.direction}:${data.direction}`
    : `l:${key}:${search}:${levelResult ? 'ready' : 'loading'}:${data.direction}`;
  const loading = !loadError && (!client || (showGraph ? !index : !levelResult));
  const canvasHeight = Math.max(0, height - TOOLBAR_HEIGHT);
  const selectedName =
    current && selected !== undefined && selected < current.index.names.length
      ? current.index.names[selected]
      : undefined;

  return (
    <div className={styles.wrapper} style={{ width, height }} ref={wrapperRef}>
      <div className={styles.toolbar} style={{ height: TOOLBAR_HEIGHT }}>
        <Button
          size="sm"
          variant="secondary"
          icon="arrow-left"
          onClick={onBack}
          disabled={
            !(
              effectivePath.length > 0 ||
              (showGraph && levelCount > 0) ||
              (showGraph && current && (current.roots.length > 0 || current.chain))
            )
          }
          aria-label="Back"
        >
          Back
        </Button>
        <div className={styles.crumbs} title={effectivePath.map((v, i) => `${levelNames[i]}: ${v}`).join(' › ')}>
          {effectivePath.map((v, i) => (
            <span key={i}>
              <button className={styles.crumbLink} onClick={() => goToLevel(i + 1)}>
                {v}
              </button>
              {' › '}
            </span>
          ))}
          {showGraph ? <b>call graph</b> : levelCount > 0 ? <b>{levelNames[effectivePath.length]}</b> : null}
        </div>
        <div className={styles.search} ref={searchBox}>
          <Input
            prefix={<span className={styles.searchIcon}>⌕</span>}
            placeholder={
              showGraph
                ? 'Find function…'
                : atLeaf
                  ? 'Open the call graph to search'
                  : `Filter ${levelNames[effectivePath.length]}…`
            }
            disabled={!showGraph && atLeaf}
            value={search}
            onChange={(e) => {
              setSearch(e.currentTarget.value);
              setActiveHit(0);
              openSearch();
            }}
            onFocus={openSearch}
            onClick={openSearch}
            onBlur={() => setTimeout(() => setSearchOpen(false), 150)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                if (!searchOpen) {
                  openSearch();
                } else if (hits.length) {
                  setActiveHit((i) => (i + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length);
                }
              } else if (e.key === 'Enter' && hits[activeHit]) {
                pickHit(hits[activeHit].id);
              } else if (e.key === 'Escape') {
                setSearchOpen(false);
              }
            }}
            aria-label="Search functions"
            aria-expanded={searchOpen}
          />
        </div>
        {showGraph && current && (
          <>
            <RadioButtonGroup<Direction>
              size="sm"
              value={current.direction}
              options={[
                { value: 'callees', label: 'Callees', description: 'What does this function call? (top-down)' },
                { value: 'callers', label: 'Callers', description: 'Who calls this function? (bottom-up)' },
              ]}
              onChange={(d) => {
                const focus = current.roots.length ? current.roots : selected !== undefined ? [selected] : [];
                if (focus.length === 1) {
                  focusFunction(focus[0], d);
                } else {
                  update((n) => ({
                    direction: d,
                    roots: [],
                    chain: undefined,
                    expanded: new Map(),
                    collapsed: new Set(),
                    fit: n.fit + 1,
                  }));
                }
              }}
            />
            <div className={styles.depth}>
              <Tooltip content={lessDepthTip}>
                <span className={styles.depthButton}>
                  <IconButton
                    name="minus"
                    size="sm"
                    aria-label="Less depth"
                    disabled={shownDepth === 0}
                    onClick={() => update((n) => ({ depth: shownDepth - 1, fit: n.fit + 1 }))}
                  />
                </span>
              </Tooltip>
              <span className={styles.depthLabel}>depth {shownDepth}</span>
              <Tooltip content={moreDepthTip}>
                <span className={styles.depthButton}>
                  <IconButton
                    name="plus"
                    size="sm"
                    aria-label="More depth"
                    disabled={!result?.depthLimited}
                    onClick={() => update((n) => ({ depth: shownDepth + 1, fit: n.fit + 1 }))}
                  />
                </span>
              </Tooltip>
            </div>
          </>
        )}
        <IconButton
          name="expand-arrows"
          size="md"
          tooltip="Fit to view"
          onClick={() => current && update((n) => ({ fit: n.fit + 1 }))}
        />
        <div className={styles.stats}>
          {showGraph && index && (
            <span>
              {formatCount(index.names.length)} functions · {formatCount(index.edgeFrom.length)} calls · showing{' '}
              {formatCount(result?.functions.length ?? 0)}
            </span>
          )}
          {result?.truncated && (
            <Badge
              color="orange"
              text={`limit ${options.maxVisibleNodes}`}
              tooltip="Max visible functions reached. Collapse branches or focus a function."
            />
          )}
          {client && (
            <Badge
              color={client.mode === 'worker' ? 'green' : 'blue'}
              text={client.mode}
              tooltip="Where the call index is built"
            />
          )}
        </div>
      </div>

      <div className={styles.canvasWrap} style={{ height: canvasHeight }}>
        <NetworkCanvas
          nodes={data.nodes}
          edges={data.edges}
          options={networkOptions}
          fitKey={fitKey}
          focusNode={showGraph ? current?.focus : undefined}
          pinNode={showGraph ? current?.pin : undefined}
          showControls={options.showNavigationButtons}
          renderTooltip={renderTooltip}
          width={width}
          height={canvasHeight}
          onClick={onNodeClick}
          onDoubleClick={onNodeDoubleClick}
        />
        {searchOpen && showGraph && index && (
          <div className={styles.results} style={{ left: dropLeft }} role="listbox" aria-label="Functions">
            <div className={styles.resultsHeader}>
              {search.trim()
                ? hits.length === 0
                  ? `No function matches “${search.trim()}”`
                  : `${hits.length === 50 ? '50+' : hits.length} matching function${hits.length === 1 ? '' : 's'}`
                : 'Most called functions'}
            </div>
            {hits.map((h, i) => (
              <div
                key={h.id}
                id={`call-graph-hit-${i}`}
                role="option"
                aria-selected={i === activeHit}
                className={cx(styles.result, i === activeHit && styles.resultActive)}
                onMouseEnter={() => setActiveHit(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pickHit(h.id);
                }}
              >
                <span className={styles.resultDot} style={{ borderColor: colorOf(h.name) }} />
                <span className={styles.resultName}>
                  <Highlight text={h.name} query={search.trim()} className={styles.resultMatch} />
                </span>
                <span className={styles.resultCalls}>{formatCount(index.callsIn[h.id])}×</span>
              </div>
            ))}
          </div>
        )}
        {loading && (
          <div className={styles.overlay}>
            <LoadingPlaceholder
              text={`Indexing ${formatCount(input.rows)} rows${useWorker ? ' in a Web Worker' : ''}…`}
            />
          </div>
        )}
        {loadError && <div className={styles.overlay}>Failed to index the data: {loadError}</div>}
        {showGraph && !loading && index && index.names.length === 0 && (
          <div className={styles.overlay}>No calls in this selection.</div>
        )}
        {showGraph && current && selectedName !== undefined && selected !== undefined && (
          <Details
            index={current.index}
            id={selected}
            frame={frame}
            fields={options.tooltipFields}
            state={result?.functions.find((f) => f.id === selected)?.state}
            direction={current.direction}
            onFocus={(d) => focusFunction(selected, d)}
            onToggle={() => toggleExpand(selected, data.direction)}
            onClose={() => setSelected(undefined)}
          />
        )}
        {showGraph && !selectedName && !loading && (
          <div className={styles.hint}>
            Click a function for details · double-click to expand or collapse · search to jump anywhere
          </div>
        )}
      </div>
    </div>
  );
};

interface DetailsProps {
  index: GraphIndex;
  id: number;
  frame?: DataFrame;
  fields?: string[];
  state?: string;
  direction: Direction;
  onFocus: (d: Direction) => void;
  onToggle: () => void;
  onClose: () => void;
}

const Details = ({ index, id, frame, fields, state, direction, onFocus, onToggle, onClose }: DetailsProps) => {
  const styles = useStyles2(getStyles);
  const callers = index.inOffsets[id + 1] - index.inOffsets[id];
  const callees = index.outOffsets[id + 1] - index.outOffsets[id];
  const row = index.firstRow[id];
  const extra =
    frame && row >= 0 && fields?.length
      ? fields.map((name) => {
          const field = frame.fields.find((f) => f.name === name);
          const labels = frame.fields.find((f) => f.name === 'labels');
          const raw = field ? field.values[row] : (labels?.values[row] as Record<string, unknown> | undefined)?.[name];
          return {
            name,
            value:
              raw === undefined || raw === null ? '-' : typeof raw === 'object' ? JSON.stringify(raw) : String(raw),
          };
        })
      : [];
  return (
    <div className={styles.details} data-testid="call-graph-details">
      <div className={styles.detailsHeader}>
        <span className={styles.detailsName}>{index.names[id]}</span>
        <IconButton name="times" size="sm" aria-label="Close details" onClick={onClose} />
      </div>
      <table className={styles.detailsTable}>
        <tbody>
          <tr>
            <td>Called</td>
            <td>
              {formatCount(index.callsIn[id])}× by {formatCount(callers)} caller{callers === 1 ? '' : 's'}
            </td>
          </tr>
          <tr>
            <td>Calls</td>
            <td>
              {formatCount(index.callsOut[id])}× into {formatCount(callees)} function{callees === 1 ? '' : 's'}
            </td>
          </tr>
          {index.hasDuration && (
            <tr>
              <td>Time</td>
              <td>
                {formatDuration(index.durationIn[id])}
                {index.callsIn[id] > 0 && ` (avg ${formatDuration(index.durationIn[id] / index.callsIn[id])})`}
              </td>
            </tr>
          )}
          {extra.map((x) => (
            <tr key={x.name}>
              <td>{x.name}</td>
              <td>{x.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className={styles.detailsButtons}>
        <Button
          size="sm"
          variant="secondary"
          icon="arrow-down"
          onClick={() => onFocus('callees')}
          disabled={callees === 0}
        >
          Callees
        </Button>
        <Button
          size="sm"
          variant="secondary"
          icon="arrow-up"
          onClick={() => onFocus('callers')}
          disabled={callers === 0}
        >
          Callers
        </Button>
        {state !== 'chain' && state !== 'leaf' && state !== undefined && (
          <Button size="sm" variant="secondary" onClick={onToggle}>
            {state === 'expanded' ? 'Collapse' : `Expand ${direction}`}
          </Button>
        )}
      </div>
    </div>
  );
};

/** "camera.isp.NoiseReduction.run" → "camera.isp.NoiseReduction\nrun", so labels under dots stay narrow. */
function twoLineLabel(name: string): string {
  const mod = moduleOf(name);
  if (mod === name) {
    return middleEllipsis(name, 26);
  }
  const rest = name.slice(mod.length).replace(/^(\.|::|\/|#)/, '');
  return `${middleEllipsis(mod, 26)}\n${middleEllipsis(rest, 26)}`;
}

const getStyles = (theme: GrafanaTheme2) => ({
  wrapper: css({ display: 'flex', flexDirection: 'column', overflow: 'hidden' }),
  toolbar: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    padding: theme.spacing(0, 0.5),
    flexShrink: 0,
    overflow: 'hidden',
    whiteSpace: 'nowrap',
  }),
  crumbs: css({
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    minWidth: 60,
    flexShrink: 1,
  }),
  crumbLink: css({
    background: 'none',
    border: 'none',
    padding: 0,
    color: theme.colors.text.link,
    cursor: 'pointer',
    '&:hover': { textDecoration: 'underline' },
  }),
  search: css({ position: 'relative', width: 240, flexShrink: 0 }),
  searchIcon: css({ color: theme.colors.text.secondary }),
  results: css({
    position: 'absolute',
    top: 2,
    width: 380,
    zIndex: theme.zIndex.dropdown,
    background: theme.colors.background.elevated,
    border: `1px solid ${theme.colors.border.medium}`,
    boxShadow: theme.shadows.z3,
    borderRadius: theme.shape.radius.default,
    maxHeight: 360,
    overflowY: 'auto',
    padding: theme.spacing(0.5, 0),
  }),
  resultsHeader: css({
    padding: theme.spacing(0.5, 1.5),
    color: theme.colors.text.secondary,
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  result: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    padding: theme.spacing(0.5, 1.5),
    fontSize: theme.typography.bodySmall.fontSize,
    cursor: 'pointer',
  }),
  resultActive: css({ background: theme.colors.action.hover }),
  resultDot: css({ width: 10, height: 10, borderRadius: '50%', border: '2px solid', flexShrink: 0 }),
  resultName: css({ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  resultMatch: css({ color: theme.colors.text.maxContrast, fontWeight: theme.typography.fontWeightBold }),
  resultCalls: css({ color: theme.colors.text.secondary, fontVariantNumeric: 'tabular-nums' }),
  depth: css({
    display: 'flex',
    alignItems: 'center',
    gap: 2,
    fontSize: theme.typography.bodySmall.fontSize,
    color: theme.colors.text.secondary,
  }),
  // Tooltip wrappers must not sit on the text baseline, or the icons ride high.
  depthButton: css({
    display: 'inline-flex',
    alignItems: 'center',
    button: { margin: 0 },
  }),
  depthLabel: css({ lineHeight: 1, padding: theme.spacing(0, 0.5), fontVariantNumeric: 'tabular-nums' }),
  stats: css({
    marginLeft: 'auto',
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    fontSize: theme.typography.bodySmall.fontSize,
    color: theme.colors.text.secondary,
    overflow: 'hidden',
  }),
  canvasWrap: css({ position: 'relative', flexShrink: 0 }),
  overlay: css({
    position: 'absolute',
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: theme.colors.background.primary,
    opacity: 0.9,
  }),
  hint: css({
    position: 'absolute',
    left: '50%',
    transform: 'translateX(-50%)',
    bottom: theme.spacing(0.5),
    whiteSpace: 'nowrap',
    fontSize: theme.typography.bodySmall.fontSize,
    color: theme.colors.text.disabled,
    pointerEvents: 'none',
  }),
  details: css({
    position: 'absolute',
    right: theme.spacing(1),
    top: theme.spacing(1),
    maxWidth: 'min(460px, 70%)',
    background: theme.colors.background.elevated,
    border: `1px solid ${theme.colors.border.medium}`,
    borderRadius: theme.shape.radius.default,
    boxShadow: theme.shadows.z2,
    padding: theme.spacing(1),
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  detailsHeader: css({
    display: 'flex',
    alignItems: 'flex-start',
    gap: theme.spacing(1),
    marginBottom: theme.spacing(0.5),
  }),
  detailsName: css({ wordBreak: 'break-all', flex: 1, fontWeight: theme.typography.fontWeightMedium }),
  detailsTable: css({
    td: { padding: theme.spacing(0.25, 1, 0.25, 0), verticalAlign: 'top' },
    'td:first-child': { color: theme.colors.text.secondary },
  }),
  detailsButtons: css({ display: 'flex', gap: theme.spacing(0.5), marginTop: theme.spacing(1) }),
});

/** `text` with every case-insensitive occurrence of `query` wrapped in a styled span. */
const Highlight = ({ text, query, className }: { text: string; query: string; className: string }) => {
  if (!query) {
    return <>{text}</>;
  }
  const parts: ReactNode[] = [];
  const lower = text.toLowerCase();
  const q = query.toLowerCase();
  let at = 0;
  for (let i = lower.indexOf(q); i >= 0; i = lower.indexOf(q, at)) {
    parts.push(
      text.slice(at, i),
      <span key={i} className={className}>
        {text.slice(i, i + q.length)}
      </span>
    );
    at = i + q.length;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
};
