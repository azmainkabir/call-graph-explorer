// SPDX-License-Identifier: Apache-2.0
//
// O(n) tree layout. vis-network's hierarchical layout solver gets slow with
// thousands of nodes, so positions are computed here instead and the network
// only has to draw them (physics and layout solving stay off).

export type LayoutId = number | string;

export interface LayoutItem {
  id: LayoutId;
  /** Parent in the exploration tree; undefined for a root. */
  parent?: LayoutId;
  level: number;
}

export interface LayoutOptions {
  /** 'UD' grows downwards, 'LR' to the right, 'radial' in rings around the roots. */
  direction: 'UD' | 'LR' | 'radial';
  /** Distance between levels. */
  levelSeparation: number;
  /** Distance between neighbouring leaves. */
  nodeSpacing: number;
}

/** Number of leaf slots a layout needs: a cheap measure of how wide the tree is. */
export function leafCount(items: LayoutItem[]): number {
  const hasChild = new Set<LayoutId>();
  for (const it of items) {
    if (it.parent !== undefined) {
      hasChild.add(it.parent);
    }
  }
  return items.reduce((n, it) => n + (hasChild.has(it.id) ? 0 : 1), 0);
}

/**
 * Classic "leaves in DFS order, parents centred over their children" layout.
 * Items keep the order they are given in, so the most-called children (which
 * explore() emits first) end up first.
 */
export function treeLayout(items: LayoutItem[], opts: LayoutOptions): Map<LayoutId, { x: number; y: number }> {
  const known = new Set<LayoutId>(items.map((i) => i.id));
  const children = new Map<LayoutId, LayoutId[]>();
  const roots: LayoutId[] = [];
  const levelOf = new Map<LayoutId, number>();
  for (const it of items) {
    levelOf.set(it.id, it.level);
    if (it.parent !== undefined && it.parent !== it.id && known.has(it.parent)) {
      const list = children.get(it.parent);
      if (list) {
        list.push(it.id);
      } else {
        children.set(it.parent, [it.id]);
      }
    } else {
      roots.push(it.id);
    }
  }

  const slot = new Map<LayoutId, number>();
  let next = 0;
  // Iterative post-order walk (no recursion limit for very deep call chains).
  const stack: Array<{ id: LayoutId; i: number }> = [];
  for (const r of roots) {
    stack.push({ id: r, i: 0 });
    while (stack.length) {
      const top = stack[stack.length - 1];
      const kids = children.get(top.id);
      if (kids && top.i < kids.length) {
        const kid = kids[top.i++];
        if (!slot.has(kid)) {
          stack.push({ id: kid, i: 0 });
        }
        continue;
      }
      stack.pop();
      if (!kids || kids.length === 0) {
        slot.set(top.id, next++);
      } else {
        const first = slot.get(kids[0]) ?? next;
        const last = slot.get(kids[kids.length - 1]) ?? first;
        slot.set(top.id, (first + last) / 2);
      }
    }
    next += 0.5; // a little air between separate trees
  }

  const out = new Map<LayoutId, { x: number; y: number }>();
  if (opts.direction === 'radial') {
    // Levels become rings; every leaf gets the same angle, so wide trees use
    // the whole circle instead of one very long line.
    let minLevel = Infinity;
    let maxLevel = -Infinity;
    for (const it of items) {
      minLevel = Math.min(minLevel, it.level);
      maxLevel = Math.max(maxLevel, it.level);
    }
    const rootsAtCenter = items.filter((it) => it.level === minLevel).length === 1 ? 0 : 1;
    const rings = Math.max(1, maxLevel - minLevel + rootsAtCenter);
    const total = Math.max(1, next);
    const sep = Math.max(opts.levelSeparation, (total * opts.nodeSpacing) / (2 * Math.PI * rings));
    for (const it of items) {
      const angle = (2 * Math.PI * (slot.get(it.id) ?? 0)) / total - Math.PI / 2;
      const r = (it.level - minLevel + rootsAtCenter) * sep;
      out.set(it.id, { x: r * Math.cos(angle), y: r * Math.sin(angle) });
    }
    return out;
  }
  for (const it of items) {
    const along = (slot.get(it.id) ?? 0) * opts.nodeSpacing;
    const across = (levelOf.get(it.id) ?? 0) * opts.levelSeparation;
    out.set(it.id, opts.direction === 'UD' ? { x: along, y: across } : { x: across, y: along });
  }
  return out;
}
