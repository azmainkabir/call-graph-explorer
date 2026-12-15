// SPDX-License-Identifier: Apache-2.0

import { DataFrame, Field, FieldType } from '@grafana/data';

/**
 * Name hash colour, based on the original call graph panel. The hash is spread
 * with the golden angle so similar names ("1", "2", "3") get distinct hues.
 */
export function colorFromName(name: string, lightness = 55): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
    hash |= 0;
  }
  return `hsl(${Math.round((Math.abs(hash) * 137.508) % 360)}, 70%, ${lightness}%)`;
}

/** "camera.isp.denoise" → "camera.isp"; also handles "::" and "/" separators. */
export function moduleOf(name: string): string {
  const m = name.match(/^(.*)(?:\.|::|\/|#)[^.:/#]+$/);
  return m && m[1] ? m[1] : name;
}

/** Shortens long labels in the middle so both namespace and function stay visible. */
export function middleEllipsis(s: string, max = 36): string {
  if (s.length <= max) {
    return s;
  }
  const head = Math.ceil((max - 1) * 0.4);
  const tail = max - 1 - head;
  return `${s.slice(0, head)}…${s.slice(s.length - tail)}`;
}

const nf = new Intl.NumberFormat();
export const formatCount = (n: number) => nf.format(Math.round(n));

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms)) {
    return '-';
  }
  if (ms < 1) {
    return `${Math.round(ms * 1000)} µs`;
  }
  if (ms < 1000) {
    return `${Math.round(ms * 10) / 10} ms`;
  }
  if (ms < 60000) {
    return `${Math.round(ms / 100) / 10} s`;
  }
  return `${Math.round(ms / 6000) / 10} min`;
}

const SOURCE_NAMES = ['source', 'caller', 'from', 'parent', 'src'];
const TARGET_NAMES = ['target', 'callee', 'to', 'child', 'dst'];

/** Field names plus the keys of a Loki-style `labels` field. */
export function selectableNames(frame?: DataFrame): string[] {
  if (!frame) {
    return [];
  }
  const names = frame.fields.map((f) => f.name);
  const labels = labelsField(frame);
  if (labels) {
    const keys = new Set<string>();
    const sample = Math.min(labels.values.length, 500);
    for (let i = 0; i < sample; i++) {
      const v = labels.values[i];
      if (v && typeof v === 'object') {
        Object.keys(v).forEach((k) => keys.add(k));
      }
    }
    keys.forEach((k) => !names.includes(k) && names.push(k));
  }
  return names;
}

function labelsField(frame: DataFrame): Field | undefined {
  return frame.fields.find((f) => f.name === 'labels' && f.type === FieldType.other);
}

/** Values of a field by name, falling back to a key of the `labels` field. */
export function columnValues(frame: DataFrame, name?: string): unknown[] | undefined {
  if (!name) {
    return undefined;
  }
  const field = frame.fields.find((f) => f.name === name);
  if (field) {
    return field.values;
  }
  const labels = labelsField(frame);
  if (labels) {
    return labels.values.map((v) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[name] : undefined));
  }
  return undefined;
}

export function guessField(
  frame: DataFrame | undefined,
  configured: string | undefined,
  kind: 'source' | 'target'
): string | undefined {
  if (!frame) {
    return undefined;
  }
  if (configured && frame.fields.some((f) => f.name === configured)) {
    return configured;
  }
  if (configured && selectableNames(frame).includes(configured)) {
    return configured;
  }
  const candidates = kind === 'source' ? SOURCE_NAMES : TARGET_NAMES;
  const strings = frame.fields.filter((f) => f.type === FieldType.string);
  return strings.find((f) => candidates.includes(f.name.toLowerCase()))?.name;
}

let colorCtx: CanvasRenderingContext2D | null | undefined;
/** Any CSS colour as [r, g, b], normalised by a canvas (handles hex, rgb() and hsl()). */
function toRgb(color: string): number[] {
  if (colorCtx === undefined) {
    colorCtx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  }
  if (!colorCtx) {
    return [0, 0, 0];
  }
  colorCtx.fillStyle = '#000';
  colorCtx.fillStyle = color;
  const s = String(colorCtx.fillStyle);
  if (s.startsWith('#')) {
    return [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
  }
  return (s.match(/[\d.]+/g) ?? ['0', '0', '0']).slice(0, 3).map(Number);
}

/**
 * `over` laid on `base` with opacity `amount`, as an opaque colour. Node fills
 * must be opaque, or the edges drawn underneath show through the circle.
 */
export function mixColors(base: string, over: string, amount: number): string {
  const b = toRgb(base);
  const o = toRgb(over);
  return `rgb(${b.map((v, i) => Math.round(v + (o[i] - v) * amount)).join(', ')})`;
}
