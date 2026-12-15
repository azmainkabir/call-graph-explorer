// SPDX-License-Identifier: Apache-2.0
//
// Hover cards for the call graph, rendered by NetworkCanvas next to the pointer.
// Layout: a header tinted with the node's colour (name, module, status pill),
// stat tiles, an optional share bar and a footer saying what a click does.

import React, { ReactNode } from 'react';
import { css } from '@emotion/css';
import { colorManipulator, GrafanaTheme2 } from '@grafana/data';
import { useStyles2 } from '@grafana/ui';
import type { GraphIndex } from '../engine/graphEngine';
import { findEdge, type Direction, type NodeState } from '../engine/explore';
import { formatCount, formatDuration, moduleOf } from '../utils';

export interface Stat {
  label: string;
  value: ReactNode;
  /** Small line under the value, such as "by 17 callers". */
  sub?: ReactNode;
}

export interface TipCardProps {
  color: string;
  title: ReactNode;
  subtitle?: ReactNode;
  /** Short status shown as a pill next to the title. */
  badge?: string;
  stats?: Stat[];
  /** A 0..1 share drawn as a bar, with a label on its left. */
  share?: { label: ReactNode; value: number };
  /** What clicking does; a leading "Click" or "Double-click" is drawn as a key. */
  hint?: string;
  dashed?: boolean;
}

export const TipCard = ({ color, title, subtitle, badge, stats = [], share, hint, dashed }: TipCardProps) => {
  const styles = useStyles2(getStyles);
  const action = hint?.match(/^(Double-click|Click)\b\s*(.*)$/);
  return (
    <div className={styles.card} style={{ borderTopColor: color }}>
      <div
        className={styles.header}
        style={{ background: `linear-gradient(160deg, ${colorManipulator.alpha(color, 0.16)}, transparent 75%)` }}
      >
        <span className={styles.ring} style={{ borderColor: color, borderStyle: dashed ? 'dashed' : 'solid' }} />
        <div className={styles.titles}>
          <div className={styles.title}>{title}</div>
          {subtitle && <div className={styles.subtitle}>{subtitle}</div>}
        </div>
        {badge && (
          <span
            className={styles.badge}
            style={{
              color,
              borderColor: colorManipulator.alpha(color, 0.45),
              background: colorManipulator.alpha(color, 0.1),
            }}
          >
            {badge}
          </span>
        )}
      </div>
      {stats.length > 0 && (
        <div className={styles.stats} style={{ gridTemplateColumns: `repeat(${stats.length === 3 ? 3 : 2}, 1fr)` }}>
          {stats.map((s) => (
            <div key={s.label} className={styles.tile}>
              <div className={styles.tileLabel}>{s.label}</div>
              <div className={styles.tileValue}>{s.value}</div>
              {s.sub && <div className={styles.tileSub}>{s.sub}</div>}
            </div>
          ))}
        </div>
      )}
      {share && (
        <div className={styles.share}>
          <div className={styles.shareHead}>
            <span className={styles.shareLabel}>{share.label}</span>
            <span className={styles.sharePct} style={{ color }}>
              {percent(share.value)}
            </span>
          </div>
          <div className={styles.track}>
            <div
              className={styles.fill}
              style={{
                width: `${Math.max(2, Math.min(100, share.value * 100))}%`,
                background: `linear-gradient(90deg, ${colorManipulator.alpha(color, 0.55)}, ${color})`,
              }}
            />
          </div>
        </div>
      )}
      {hint && (
        <div className={styles.footer}>
          {action ? (
            <>
              <kbd className={styles.key}>{action[1]}</kbd> {action[2]}
            </>
          ) : (
            hint
          )}
        </div>
      )}
    </div>
  );
};

const plural = (n: number, word: string) => `${formatCount(n)} ${word}${n === 1 ? '' : 's'}`;

const percent = (x: number) => (x > 0 && x < 0.01 ? '<1%' : `${Math.round(x * 100)}%`);

/** Splits "camera.isp.NoiseReduction.run" into function and module parts. */
function splitName(name: string): { fn: string; mod?: string } {
  const mod = moduleOf(name);
  if (mod === name) {
    return { fn: name };
  }
  return { fn: name.slice(mod.length).replace(/^(\.|::|\/|#)/, ''), mod };
}

/** "camera.isp.Pipeline.run" → "Pipeline.run": short but still unambiguous in most code bases. */
function shortName(name: string): string {
  const parts = name.split(/\.|::|\/|#/).filter(Boolean);
  return parts.length > 2 ? parts.slice(-2).join('.') : name;
}

/** Total time of all calls a function makes: the denominator for share bars (always ≤ 100%). */
function outgoingTime(index: GraphIndex, f: number): number {
  let t = 0;
  for (let k = index.outOffsets[f]; k < index.outOffsets[f + 1]; k++) {
    t += index.edgeDuration[index.outEdges[k]];
  }
  return t;
}

export const FunctionTip = ({
  index,
  id,
  color,
  state,
  direction,
  parent,
}: {
  index: GraphIndex;
  id: number;
  color: string;
  state?: NodeState;
  direction: Direction;
  parent: number;
}) => {
  const { fn, mod } = splitName(index.names[id]);
  const callers = index.inOffsets[id + 1] - index.inOffsets[id];
  const callees = index.outOffsets[id + 1] - index.outOffsets[id];
  const stats: Stat[] = [
    { label: 'Called', value: `${formatCount(index.callsIn[id])}×`, sub: `by ${plural(callers, 'caller')}` },
    { label: 'Calls', value: `${formatCount(index.callsOut[id])}×`, sub: `into ${plural(callees, 'function')}` },
  ];
  let share: TipCardProps['share'];
  if (index.hasDuration && index.durationIn[id] > 0) {
    stats.push({ label: 'Total time', value: formatDuration(index.durationIn[id]), sub: 'all calls' });
    if (index.callsIn[id] > 0) {
      stats.push({
        label: 'Per call',
        value: formatDuration(index.durationIn[id] / index.callsIn[id]),
        sub: 'average',
      });
    }
    // Share of the time of the function it was reached from (top-down only).
    const edge = direction === 'callees' && parent >= 0 ? findEdge(index, parent, id) : -1;
    const total = edge >= 0 ? outgoingTime(index, parent) : 0;
    if (total > 0) {
      share = {
        label: (
          <>
            of <b>{shortName(index.names[parent])}</b>’s call time
          </>
        ),
        value: index.edgeDuration[edge] / total,
      };
    }
  }
  const word = direction === 'callees' ? 'callees' : 'callers';
  const count = direction === 'callees' ? callees : callers;
  const badge =
    state === 'collapsed'
      ? `${formatCount(count)} hidden`
      : state === 'chain'
        ? 'call chain'
        : callers === 0
          ? 'entry point'
          : callees === 0
            ? 'leaf'
            : undefined;
  const hint =
    state === 'collapsed'
      ? `Double-click to show ${formatCount(count)} ${word}`
      : state === 'expanded'
        ? `Double-click to collapse its ${word}`
        : state === 'chain'
          ? 'Click to see details of this step of the call chain'
          : 'Click to see details';
  return (
    <TipCard
      color={color}
      title={fn}
      subtitle={mod}
      badge={badge}
      stats={stats}
      share={share}
      hint={hint}
      dashed={state === 'chain'}
    />
  );
};

export const EdgeTip = ({ index, edge, color }: { index: GraphIndex; edge: number; color: string }) => {
  const from = shortName(index.names[index.edgeFrom[edge]]);
  const to = shortName(index.names[index.edgeTo[edge]]);
  const calls = index.edgeCalls[edge];
  const stats: Stat[] = [{ label: 'Calls', value: `${formatCount(calls)}×` }];
  let share: TipCardProps['share'];
  if (index.hasDuration && index.edgeDuration[edge] > 0) {
    stats.push({ label: 'Total time', value: formatDuration(index.edgeDuration[edge]) });
    stats.push({ label: 'Per call', value: formatDuration(index.edgeDuration[edge] / Math.max(1, calls)) });
    const total = outgoingTime(index, index.edgeFrom[edge]);
    if (total > 0) {
      share = {
        label: (
          <>
            of <b>{from}</b>’s call time
          </>
        ),
        value: index.edgeDuration[edge] / total,
      };
    }
  }
  return (
    <TipCard
      color={color}
      title={
        <>
          {from} <span style={{ opacity: 0.55 }}>→</span> {to}
        </>
      }
      subtitle="Call"
      stats={stats}
      share={share}
    />
  );
};

const getStyles = (theme: GrafanaTheme2) => ({
  card: css({
    borderTop: '3px solid',
    fontSize: theme.typography.bodySmall.fontSize,
  }),
  header: css({
    display: 'flex',
    alignItems: 'flex-start',
    gap: theme.spacing(1.25),
    padding: theme.spacing(1.25, 1.75, 1),
  }),
  ring: css({
    flexShrink: 0,
    width: 14,
    height: 14,
    marginTop: 3,
    borderRadius: '50%',
    borderWidth: 2.5,
  }),
  titles: css({ minWidth: 0, flex: 1 }),
  title: css({
    fontWeight: theme.typography.fontWeightMedium,
    fontSize: 15,
    lineHeight: 1.35,
    color: theme.colors.text.maxContrast,
    overflowWrap: 'anywhere',
  }),
  subtitle: css({ color: theme.colors.text.secondary, overflowWrap: 'anywhere', marginTop: 1 }),
  badge: css({
    flexShrink: 0,
    padding: '1px 8px',
    border: '1px solid',
    borderRadius: 10,
    fontSize: 11,
    fontWeight: theme.typography.fontWeightMedium,
    whiteSpace: 'nowrap',
  }),
  stats: css({
    display: 'grid',
    gap: theme.spacing(0.75),
    padding: theme.spacing(0.5, 1.75, 1.25),
  }),
  tile: css({
    padding: theme.spacing(0.75, 1),
    borderRadius: theme.shape.radius.default,
    background: theme.colors.background.secondary,
    border: `1px solid ${theme.colors.border.weak}`,
    minWidth: 0,
  }),
  tileLabel: css({
    fontSize: 10.5,
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
    color: theme.colors.text.secondary,
  }),
  tileValue: css({
    fontSize: 16,
    fontWeight: theme.typography.fontWeightMedium,
    fontVariantNumeric: 'tabular-nums',
    color: theme.colors.text.maxContrast,
    lineHeight: 1.4,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  }),
  tileSub: css({
    color: theme.colors.text.secondary,
    fontSize: 11,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  }),
  share: css({ padding: theme.spacing(0, 1.75, 1.25) }),
  shareHead: css({ display: 'flex', alignItems: 'baseline', gap: theme.spacing(1), marginBottom: 5 }),
  shareLabel: css({
    flex: 1,
    color: theme.colors.text.secondary,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    b: { color: theme.colors.text.primary, fontWeight: theme.typography.fontWeightMedium },
  }),
  sharePct: css({ fontSize: 14, fontWeight: theme.typography.fontWeightBold, fontVariantNumeric: 'tabular-nums' }),
  track: css({
    height: 6,
    borderRadius: 3,
    background: theme.colors.background.secondary,
    boxShadow: `inset 0 0 0 1px ${theme.colors.border.weak}`,
    overflow: 'hidden',
  }),
  fill: css({ height: '100%', borderRadius: 3 }),
  footer: css({
    padding: theme.spacing(0.75, 1.75),
    borderTop: `1px solid ${theme.colors.border.weak}`,
    background: theme.colors.background.secondary,
    color: theme.colors.text.secondary,
  }),
  key: css({
    display: 'inline-block',
    padding: '0 6px',
    marginRight: 2,
    fontFamily: 'inherit',
    fontSize: 11,
    lineHeight: '18px',
    color: theme.colors.text.primary,
    background: theme.colors.background.primary,
    border: `1px solid ${theme.colors.border.medium}`,
    borderBottomWidth: 2,
    borderRadius: 4,
  }),
});
