// SPDX-License-Identifier: Apache-2.0
//
// React wrapper around one vis-network instance, tuned for large graphs:
//  - positions come precomputed (physics and layout solving are off),
//  - updates are diffs: only new, removed or changed nodes and edges touch
//    the DataSets,
//  - new items are inserted in batches of BATCH_SIZE, one batch per animation
//    frame, so the browser never freezes while thousands of nodes appear,
//  - in views up to ANIMATE_LIMIT nodes, changes are animated: new nodes grow
//    out of their anchor (the caller they were expanded from) and the others
//    glide to their new place.

import React, { ReactNode, useEffect, useRef, useState } from 'react';
import { css, keyframes } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { IconButton, useStyles2 } from '@grafana/ui';
import { DataSet, Edge, IdType, Network, Node, Options } from 'vis-network/standalone';
import 'vis-network/styles/vis-network.css';

const BATCH_SIZE = 1000;
const ANIMATE_LIMIT = 1000;
const ANIMATE_MS = 450;

/** A vis node that may name the node it grows out of when it first appears. */
export type CanvasNode = Node & { anchor?: IdType };

type Point = { x: number; y: number };
/** vis-network keeps live node positions in body.nodes; moving them there skips the DataSet. */
type NetworkBody = { body?: { nodes?: Record<string, Point | undefined> } };

const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

interface Props {
  nodes: CanvasNode[];
  edges: Edge[];
  options: Options;
  /** Changing this value re-fits the view once the update is drawn. */
  fitKey: string;
  /** Node to bring into view after the next data update. */
  focusNode?: IdType;
  /**
   * Node that keeps its place on screen across updates: after expanding it,
   * the new layout is shifted so it stays put and its branch grows out of it.
   */
  pinNode?: IdType;
  showControls: boolean;
  width: number;
  height: number;
  onClick: (id: IdType | undefined) => void;
  onDoubleClick: (id: IdType) => void;
  /** Content of the hover card for a node or an edge; return null for none. */
  renderTooltip?: (kind: 'node' | 'edge', id: IdType) => ReactNode;
}

interface Hover {
  kind: 'node' | 'edge';
  id: IdType;
  x: number;
  y: number;
}

const TOOLTIP_WIDTH = 320;

const nodeSig = (n: Node) =>
  `${n.x}|${n.y}|${n.label}|${n.size}|${n.borderWidth}|${typeof n.color === 'object' ? n.color?.border : n.color}|${n.title}`;
const edgeSig = (e: Edge) => `${e.from}|${e.to}|${e.width}|${e.label}|${e.dashes}`;

/** Applies `next` to `set`, returning the items that still have to be added. */
function diff<T extends Node | Edge>(
  set: DataSet<T>,
  sigs: Map<IdType, string>,
  next: T[],
  sig: (x: T) => string
): T[] {
  const keep = new Set<IdType>();
  const add: T[] = [];
  const update: T[] = [];
  for (const item of next) {
    const id = item.id as IdType;
    keep.add(id);
    const s = sig(item);
    const old = sigs.get(id);
    if (old === undefined) {
      add.push(item);
    } else if (old !== s) {
      update.push(item);
    }
    sigs.set(id, s);
  }
  const remove: IdType[] = [];
  for (const id of sigs.keys()) {
    if (!keep.has(id)) {
      remove.push(id);
    }
  }
  remove.forEach((id) => sigs.delete(id));
  if (remove.length) {
    set.remove(remove);
  }
  if (update.length) {
    set.update(update as never);
  }
  return add;
}

/**
 * Fits the view to the given (precomputed) node positions. vis-network's own
 * fit() relies on bounding boxes measured during drawing, which are not there
 * yet right after nodes are added.
 */
function fitTo(net: Network, nodes: Node[], width: number, height: number, animate = false) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    if (n.x === undefined || n.y === undefined) {
      continue;
    }
    minX = Math.min(minX, n.x);
    maxX = Math.max(maxX, n.x);
    minY = Math.min(minY, n.y);
    maxY = Math.max(maxY, n.y);
  }
  if (!Number.isFinite(minX) || width <= 0 || height <= 0) {
    return;
  }
  // Room for dots and their labels around the outermost positions, in screen
  // pixels. Labels hang below the dots, and the hint line sits at the bottom.
  const padX = 120;
  const padTop = 50;
  const padBottom = 140;
  const scale = Math.min(
    1.2,
    (width - 2 * padX) / Math.max(1, maxX - minX),
    (height - padTop - padBottom) / Math.max(1, maxY - minY)
  );
  net.moveTo({
    position: { x: (minX + maxX) / 2, y: (minY + maxY) / 2 + (padBottom - padTop) / 2 / scale },
    scale,
    animation: animate ? { duration: ANIMATE_MS, easingFunction: 'easeInOutQuad' } : false,
  });
}

/** Moves every node from where it was drawn (or from its anchor) to its new position. */
function glide(net: Network, next: CanvasNode[], before: Record<string, Point>, frame: { current: number }) {
  const live = (net as unknown as NetworkBody).body?.nodes;
  if (!live) {
    return;
  }
  const target = new Map<IdType, CanvasNode>();
  next.forEach((n) => target.set(n.id as IdType, n));
  // Start of a new node: its anchor's old position, else the anchor's new one.
  const startOf = (n: CanvasNode): Point | undefined => {
    const own = before[n.id as string];
    if (own) {
      return own;
    }
    for (let a = n.anchor, hops = 0; a !== undefined && hops < 64; hops++) {
      if (before[a as string]) {
        return before[a as string];
      }
      const an = target.get(a);
      if (!an || an.anchor === undefined) {
        return an?.x !== undefined && an.y !== undefined ? { x: an.x, y: an.y } : undefined;
      }
      a = an.anchor;
    }
    return undefined;
  };
  const moves: Array<{ p: Point; from: Point; to: Point }> = [];
  for (const n of next) {
    const p = live[n.id as string];
    const from = startOf(n);
    if (!p || !from || n.x === undefined || n.y === undefined || (from.x === n.x && from.y === n.y)) {
      continue;
    }
    moves.push({ p, from, to: { x: n.x, y: n.y } });
    p.x = from.x;
    p.y = from.y;
  }
  if (!moves.length) {
    return;
  }
  const t0 = performance.now();
  const tick = () => {
    const t = Math.min(1, (performance.now() - t0) / ANIMATE_MS);
    const k = easeOutCubic(t);
    for (const m of moves) {
      m.p.x = m.from.x + (m.to.x - m.from.x) * k;
      m.p.y = m.from.y + (m.to.y - m.from.y) * k;
    }
    net.redraw();
    if (t < 1) {
      frame.current = requestAnimationFrame(tick);
    }
  };
  tick();
}

/**
 * Pans (and zooms out only if needed) the least amount that brings `items`
 * into view, so a branch that opened near the edge becomes visible without
 * the camera jumping away from where the user was looking.
 */
function reveal(net: Network, items: Array<Node | undefined>, width: number, height: number, animate: boolean) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of items) {
    if (n?.x !== undefined && n.y !== undefined) {
      minX = Math.min(minX, n.x);
      maxX = Math.max(maxX, n.x);
      minY = Math.min(minY, n.y);
      maxY = Math.max(maxY, n.y);
    }
  }
  if (!Number.isFinite(minX) || width <= 0 || height <= 0) {
    return;
  }
  // Room for the dots and their labels (which hang below the dot), in screen pixels.
  const padX = 100;
  const padTop = 50;
  const padBottom = 140;
  const scale = Math.min(
    net.getScale(),
    (width - 2 * padX) / Math.max(1, maxX - minX),
    (height - padTop - padBottom) / Math.max(1, maxY - minY)
  );
  // The view centre must keep [min - pad, max + pad] on screen on each axis.
  const halfW = width / 2 / scale;
  const halfH = height / 2 / scale;
  const c = net.getViewPosition();
  const clamp = (v: number, lo: number, hi: number) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));
  const x = clamp(c.x, maxX + padX / scale - halfW, minX - padX / scale + halfW);
  const y = clamp(c.y, maxY + padBottom / scale - halfH, minY - padTop / scale + halfH);
  if (Math.abs(x - c.x) < 1 && Math.abs(y - c.y) < 1 && scale === net.getScale()) {
    return;
  }
  net.moveTo({
    position: { x, y },
    scale,
    animation: animate ? { duration: ANIMATE_MS, easingFunction: 'easeInOutQuad' } : false,
  });
}

export const NetworkCanvas = (props: Props) => {
  const {
    nodes,
    edges,
    options,
    fitKey,
    focusNode,
    pinNode,
    showControls,
    width,
    height,
    onClick,
    onDoubleClick,
    renderTooltip,
  } = props;
  const [hover, setHover] = useState<Hover>();
  const styles = useStyles2(getStyles);
  const container = useRef<HTMLDivElement>(null);
  const network = useRef<Network | null>(null);
  const nodeSet = useRef<DataSet<Node> | null>(null);
  const edgeSet = useRef<DataSet<Edge> | null>(null);
  const nodeSigs = useRef(new Map<IdType, string>());
  const edgeSigs = useRef(new Map<IdType, string>());
  const frame = useRef<number>(0);
  const tween = useRef<number>(0);
  const lastFocus = useRef<IdType | undefined>(undefined);
  /** Shift applied to incoming positions so the pinned node does not move. */
  const offset = useRef<Point>({ x: 0, y: 0 });
  const lastFit = useRef<string>('');
  const handlers = useRef({ onClick, onDoubleClick });

  useEffect(() => {
    handlers.current = { onClick, onDoubleClick };
  }, [onClick, onDoubleClick]);

  useEffect(() => {
    if (!container.current) {
      return;
    }
    const n = new DataSet<Node>();
    const e = new DataSet<Edge>();
    const net = new Network(
      container.current,
      { nodes: n, edges: e },
      { physics: { enabled: false, stabilization: { enabled: false, fit: false } }, layout: { improvedLayout: false } }
    );
    net.on('click', (params: { nodes: IdType[] }) => handlers.current.onClick(params.nodes[0]));
    // Hover cards: vis only reports enter/leave, the card then follows the pointer.
    type HoverEvent = { node?: IdType; edge?: IdType; pointer: { DOM: { x: number; y: number } } };
    net.on('hoverNode', (p: HoverEvent) => setHover({ kind: 'node', id: p.node!, ...p.pointer.DOM }));
    net.on('hoverEdge', (p: HoverEvent) =>
      setHover((h) => (h?.kind === 'node' ? h : { kind: 'edge', id: p.edge!, ...p.pointer.DOM }))
    );
    net.on('blurNode', () => setHover((h) => (h?.kind === 'node' ? undefined : h)));
    net.on('blurEdge', () => setHover((h) => (h?.kind === 'edge' ? undefined : h)));
    const hide = () => setHover(undefined);
    net.on('dragStart', hide);
    net.on('zoom', hide);
    net.on('doubleClick', hide);
    net.on('doubleClick', (params: { nodes: IdType[] }) => {
      if (params.nodes.length) {
        handlers.current.onDoubleClick(params.nodes[0]);
      }
    });
    network.current = net;
    nodeSet.current = n;
    edgeSet.current = e;
    const sigsN = nodeSigs.current;
    const sigsE = edgeSigs.current;
    const timers = { frame, tween };
    return () => {
      cancelAnimationFrame(timers.frame.current);
      cancelAnimationFrame(timers.tween.current);
      net.destroy();
      network.current = null;
      nodeSet.current = null;
      edgeSet.current = null;
      sigsN.clear();
      sigsE.clear();
      lastFit.current = '';
    };
  }, []);

  useEffect(() => {
    network.current?.setOptions(options);
  }, [options]);

  useEffect(() => {
    const net = network.current;
    const ns = nodeSet.current;
    const es = edgeSet.current;
    if (!net || !ns || !es) {
      return;
    }
    cancelAnimationFrame(frame.current);
    cancelAnimationFrame(tween.current);
    // Where nodes are drawn right now (mid-animation positions included).
    const animate =
      nodes.length <= ANIMATE_LIMIT &&
      ns.length <= ANIMATE_LIMIT &&
      !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const before: Record<string, Point> = animate && ns.length ? net.getPositions() : {};
    // Keep the pinned node where it is drawn now; a new view starts unshifted.
    const wantFit = lastFit.current !== fitKey && nodes.length > 0;
    if (wantFit) {
      offset.current = { x: 0, y: 0 };
    } else if (pinNode !== undefined && ns.get(pinNode)) {
      const now = net.getPositions([pinNode])[pinNode as string];
      const raw = nodes.find((n) => n.id === pinNode);
      if (now && raw?.x !== undefined && raw.y !== undefined) {
        offset.current = { x: now.x - raw.x, y: now.y - raw.y };
      }
    }
    const { x: ox, y: oy } = offset.current;
    const placed: CanvasNode[] =
      ox === 0 && oy === 0
        ? nodes
        : nodes.map((n) => (n.x === undefined || n.y === undefined ? n : { ...n, x: n.x + ox, y: n.y + oy }));
    // A batch cancelled by a newer update must be re-added: forget its items.
    for (const id of nodeSigs.current.keys()) {
      if (!ns.get(id)) {
        nodeSigs.current.delete(id);
      }
    }
    for (const id of edgeSigs.current.keys()) {
      if (!es.get(id)) {
        edgeSigs.current.delete(id);
      }
    }
    // Edges first, so no edge points at a node that is about to go.
    const addEdges = diff(es, edgeSigs.current, edges, edgeSig);
    const addNodes = diff(ns, nodeSigs.current, placed, nodeSig);

    // An empty update (data still loading) must not use up the pending fit.
    if (wantFit) {
      lastFit.current = fitKey;
    }
    const focusChanged = focusNode !== lastFocus.current;
    lastFocus.current = focusNode;
    const finish = () => {
      if (wantFit) {
        fitTo(net, placed, width, height, animate && Object.keys(before).length > 0);
      } else if (pinNode !== undefined && addNodes.length) {
        reveal(net, [placed.find((n) => n.id === pinNode), ...addNodes], width, height, animate);
      } else if (focusChanged && focusNode !== undefined && ns.get(focusNode)) {
        net.focus(focusNode, {
          scale: Math.max(net.getScale(), 0.7),
          animation: { duration: 300, easingFunction: 'easeInOutQuad' },
        });
      }
    };

    let ni = 0;
    let ei = 0;
    const step = () => {
      if (ni < addNodes.length) {
        ns.add(addNodes.slice(ni, ni + BATCH_SIZE));
        ni += BATCH_SIZE;
      } else if (ei < addEdges.length) {
        es.add(addEdges.slice(ei, ei + BATCH_SIZE));
        ei += BATCH_SIZE;
      }
      if (ni < addNodes.length || ei < addEdges.length) {
        if (wantFit && ni === BATCH_SIZE) {
          fitTo(net, placed, width, height);
        }
        frame.current = requestAnimationFrame(step);
      } else {
        finish();
      }
    };
    step();
    if (animate && addNodes.length + Object.keys(before).length > 0) {
      glide(net, placed, before, tween);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- size changes are handled below
  }, [nodes, edges, fitKey, focusNode, pinNode]);

  useEffect(() => {
    const net = network.current;
    if (net) {
      net.setSize(`${width}px`, `${height}px`);
      net.redraw();
      fitTo(net, nodeSet.current?.get() ?? [], width, height);
    }
  }, [width, height]);

  const zoom = (factor: number) => {
    const net = network.current;
    if (net) {
      net.moveTo({ scale: net.getScale() * factor, animation: { duration: 200, easingFunction: 'easeInOutQuad' } });
    }
  };

  return (
    <>
      <div
        ref={container}
        style={{ width, height }}
        data-testid="call-graph-canvas"
        onMouseMove={(e) => {
          if (hover) {
            const r = e.currentTarget.getBoundingClientRect();
            const x = e.clientX - r.left;
            const y = e.clientY - r.top;
            // Functional update: vis may have switched the hovered item since this render.
            setHover((h) => (h && Math.abs(x - h.x) + Math.abs(y - h.y) > 2 ? { ...h, x, y } : h));
          }
        }}
        onMouseLeave={() => setHover(undefined)}
      />
      {hover && renderTooltip && (
        <TooltipCard hover={hover} width={width} height={height}>
          {renderTooltip(hover.kind, hover.id)}
        </TooltipCard>
      )}
      {showControls && (
        <div className={styles.controls}>
          <IconButton name="plus" size="md" tooltip="Zoom in" onClick={() => zoom(1.4)} />
          <IconButton name="minus" size="md" tooltip="Zoom out" onClick={() => zoom(1 / 1.4)} />
          <IconButton
            name="expand-arrows"
            size="md"
            tooltip="Fit to view"
            onClick={() => network.current?.fit({ animation: { duration: 300, easingFunction: 'easeInOutQuad' } })}
          />
        </div>
      )}
    </>
  );
};

/** Positions the card next to the pointer, flipping sides near the panel edges. */
const TooltipCard = ({
  hover,
  width,
  height,
  children,
}: {
  hover: Hover;
  width: number;
  height: number;
  children: ReactNode;
}) => {
  const styles = useStyles2(getStyles);
  if (children === null || children === undefined || children === false) {
    return null;
  }
  const left = hover.x + 16 + TOOLTIP_WIDTH > width ? Math.max(4, hover.x - 16 - TOOLTIP_WIDTH) : hover.x + 16;
  const below = hover.y < height * 0.6;
  const style = below ? { left, top: hover.y + 16 } : { left, bottom: height - hover.y + 16 };
  return (
    <div className={styles.tooltip} style={style} role="tooltip" data-testid="call-graph-tooltip">
      {children}
    </div>
  );
};

const tooltipIn = keyframes({
  from: { opacity: 0, transform: 'translateY(4px) scale(0.98)' },
  to: { opacity: 1, transform: 'none' },
});

const getStyles = (theme: GrafanaTheme2) => ({
  tooltip: css({
    position: 'absolute',
    zIndex: theme.zIndex.tooltip,
    width: TOOLTIP_WIDTH,
    pointerEvents: 'none',
    overflow: 'hidden',
    background: theme.colors.background.elevated,
    border: `1px solid ${theme.colors.border.medium}`,
    borderRadius: 8,
    boxShadow: theme.shadows.z3,
    fontSize: theme.typography.bodySmall.fontSize,
    color: theme.colors.text.primary,
    '@media (prefers-reduced-motion: no-preference)': {
      animation: `${tooltipIn} 120ms ease-out`,
    },
  }),
  controls: css({
    position: 'absolute',
    right: theme.spacing(1),
    bottom: theme.spacing(1),
    display: 'flex',
    flexDirection: 'column',
    gap: theme.spacing(0.5),
    padding: theme.spacing(0.5),
    background: theme.colors.background.secondary,
    border: `1px solid ${theme.colors.border.weak}`,
    borderRadius: theme.shape.radius.default,
    boxShadow: theme.shadows.z1,
  }),
});
