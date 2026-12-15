// SPDX-License-Identifier: Apache-2.0

import { PanelPlugin } from '@grafana/data';
import { CallGraphPanel } from './components/CallGraphPanel';
import { FieldEditor, MultiFieldEditor } from './components/FieldEditors';
import { defaultOptions, PanelOptions } from './types';

export const plugin = new PanelPlugin<PanelOptions>(CallGraphPanel).setPanelOptions((builder) => {
  const data = 'Data';
  const graph = 'Graph';
  const perf = 'Performance';

  return builder
    .addCustomEditor({
      id: 'sourceField',
      path: 'sourceField',
      name: 'Caller',
      description:
        'Field with the calling function. Detected automatically from names such as source, caller or parent.',
      category: [data],
      editor: FieldEditor,
      settings: { placeholder: 'Auto (source, caller, parent…)' },
    })
    .addCustomEditor({
      id: 'targetField',
      path: 'targetField',
      name: 'Callee',
      description: 'Field with the called function. Detected automatically from names such as target, callee or child.',
      category: [data],
      editor: FieldEditor,
      settings: { placeholder: 'Auto (target, callee, child…)' },
    })
    .addCustomEditor({
      id: 'groupByField',
      path: 'groupByField',
      name: 'Drill-down levels',
      description: 'Fields to drill through before the call graph, outermost first (for example task_id, then round).',
      category: [data],
      editor: MultiFieldEditor,
    })
    .addCustomEditor({
      id: 'countField',
      path: 'countField',
      name: 'Call count (optional)',
      description: 'Number of calls a row stands for. Without it every row counts as one call.',
      category: [data],
      editor: FieldEditor,
      settings: { placeholder: 'Each row = 1 call' },
    })
    .addCustomEditor({
      id: 'durationField',
      path: 'durationField',
      name: 'Duration in ms (optional)',
      description: 'Time spent in the callee, summed per function and per call edge.',
      category: [data],
      editor: FieldEditor,
      settings: { placeholder: 'None' },
    })
    .addCustomEditor({
      id: 'tooltipFields',
      path: 'tooltipFields',
      name: 'Details fields',
      description: 'Extra fields shown in the details pane of a selected function.',
      category: [data],
      editor: MultiFieldEditor,
    })
    .addRadio({
      path: 'direction',
      name: 'Start with',
      category: [graph],
      defaultValue: defaultOptions.direction,
      settings: {
        options: [
          { value: 'callees', label: 'Callees (top-down)' },
          { value: 'callers', label: 'Callers (bottom-up)' },
        ],
      },
    })
    .addSliderInput({
      path: 'initialDepth',
      name: 'Initial depth',
      description: 'Call levels expanded automatically. Double-click a function to go deeper.',
      category: [graph],
      defaultValue: defaultOptions.initialDepth,
      settings: { min: 0, max: 8, step: 1 },
    })
    .addSliderInput({
      path: 'topK',
      name: 'Children per function',
      description: 'Most-called children shown before a "+N more" node.',
      category: [graph],
      defaultValue: defaultOptions.topK,
      settings: { min: 1, max: 50, step: 1 },
    })
    .addNumberInput({
      path: 'maxVisibleNodes',
      name: 'Max visible functions',
      description: 'Upper bound on functions drawn at once. The graph behind it can be any size.',
      category: [graph],
      defaultValue: defaultOptions.maxVisibleNodes,
      settings: { min: 20, max: 20000, integer: true },
    })
    .addRadio({
      path: 'layoutDirection',
      name: 'Layout',
      category: [graph],
      defaultValue: defaultOptions.layoutDirection,
      settings: {
        options: [
          { value: 'auto', label: 'Auto', description: 'Top → bottom, or radial when the tree gets wide' },
          { value: 'UD', label: 'Top → bottom' },
          { value: 'LR', label: 'Left → right' },
          { value: 'radial', label: 'Radial' },
        ],
      },
    })
    .addRadio({
      path: 'colorMode',
      name: 'Color by',
      category: [graph],
      defaultValue: defaultOptions.colorMode,
      settings: {
        options: [
          { value: 'module', label: 'Module' },
          { value: 'function', label: 'Function' },
        ],
      },
    })
    .addBooleanSwitch({
      path: 'showEdgeLabels',
      name: 'Show call counts on edges',
      category: [graph],
      defaultValue: defaultOptions.showEdgeLabels,
    })
    .addBooleanSwitch({
      path: 'showNavigationButtons',
      name: 'Show zoom controls',
      category: [graph],
      defaultValue: defaultOptions.showNavigationButtons,
    })
    .addNumberInput({
      path: 'workerThreshold',
      name: 'Web Worker threshold (rows)',
      description: 'Above this many rows, indexing runs in a background Web Worker.',
      category: [perf],
      defaultValue: defaultOptions.workerThreshold,
      settings: { min: 0, integer: true },
    })
    .addNumberInput({
      path: 'syntheticEdges',
      name: 'Stress test: synthetic calls',
      description:
        'Ignore the query and generate a call graph with this many unique calls (for example 1000000). 0 turns it off.',
      category: [perf],
      defaultValue: defaultOptions.syntheticEdges,
      settings: { min: 0, max: 20000000, integer: true },
    });
});
