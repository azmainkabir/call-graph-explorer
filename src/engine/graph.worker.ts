// SPDX-License-Identifier: Apache-2.0
//
// Web Worker that owns the raw rows and does all O(rows) work, so the
// dashboard stays responsive while millions of calls are indexed.

import { GraphEngine, indexTransferables } from './graphEngine';
import type { WorkerRequest, WorkerResponse } from './protocol';

const engine = new GraphEngine();

const reply = (msg: WorkerResponse, transfer: Transferable[] = []) => {
  (self as unknown as Worker).postMessage(msg, transfer);
};

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  try {
    switch (req.type) {
      case 'load':
        reply({ id: req.id, ok: true, result: engine.load(req.columns) });
        break;
      case 'synthetic':
        reply({ id: req.id, ok: true, result: engine.loadSynthetic(req.edges) });
        break;
      case 'children':
        reply({ id: req.id, ok: true, result: engine.children(req.path) });
        break;
      case 'build': {
        // Copy before transferring: the synthetic index is kept for reuse.
        const index = engine.build(req.path);
        const copy = structuredClone(index);
        reply({ id: req.id, ok: true, result: copy }, indexTransferables(copy));
        break;
      }
    }
  } catch (e) {
    reply({ id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
