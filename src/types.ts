// SPDX-License-Identifier: Apache-2.0

export type ColorMode = 'function' | 'module';
export type LayoutDirection = 'auto' | 'UD' | 'LR' | 'radial';
export type DefaultDirection = 'callees' | 'callers';

export interface PanelOptions {
  /** Field with the calling function. */
  sourceField?: string;
  /** Field with the called function. */
  targetField?: string;
  /** Drill-down levels, outermost first (for example task_id, round). */
  groupByField?: string[];
  /** Optional field with the number of calls a row stands for. */
  countField?: string;
  /** Optional field with the time spent in the callee. */
  durationField?: string;
  /** Extra fields shown in the details pane. */
  tooltipFields?: string[];

  direction: DefaultDirection;
  initialDepth: number;
  topK: number;
  maxVisibleNodes: number;
  layoutDirection: LayoutDirection;
  colorMode: ColorMode;
  showEdgeLabels: boolean;
  showNavigationButtons: boolean;

  /** Rows above which indexing runs in a Web Worker. */
  workerThreshold: number;
  /** Generate this many synthetic calls instead of using the query result (0 = off). */
  syntheticEdges: number;
}

export const defaultOptions: PanelOptions = {
  direction: 'callees',
  initialDepth: 2,
  topK: 8,
  maxVisibleNodes: 5000,
  layoutDirection: 'auto',
  colorMode: 'module',
  showEdgeLabels: false,
  showNavigationButtons: true,
  workerThreshold: 5000,
  syntheticEdges: 0,
};
