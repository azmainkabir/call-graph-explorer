// SPDX-License-Identifier: Apache-2.0
//
// Async front end for the graph engine. Large inputs go to a Web Worker; small
// inputs, or environments where the worker cannot start (for example plugins
// served from a CDN on another origin), run the same engine on the main thread.

import { ChildrenResult, GraphEngine, GraphIndex } from './graphEngine';
import type { EngineRequest, WorkerResponse } from './protocol';

export type EngineMode = 'worker' | 'main thread';

export interface EngineClient {
  readonly mode: EngineMode;
  load(req: Extract<EngineRequest, { type: 'load' } | { type: 'synthetic' }>): Promise<{ rows: number }>;
  children(path: string[]): Promise<ChildrenResult>;
  build(path: string[]): Promise<GraphIndex>;
  dispose(): void;
}

type Pending = { req: EngineRequest; resolve: (v: unknown) => void; reject: (e: Error) => void };

function runLocal(engine: GraphEngine, req: EngineRequest): unknown {
  switch (req.type) {
    case 'load':
      return engine.load(req.columns);
    case 'synthetic':
      return engine.loadSynthetic(req.edges);
    case 'children':
      return engine.children(req.path);
    case 'build':
      return engine.build(req.path);
  }
}

declare const __webpack_public_path__: string | undefined;

/**
 * Starts dist/graph-worker.js (a separate webpack entry, see webpack.config.ts).
 * The plugin's public path is only known at runtime; when the plugin is served
 * from another origin (a CDN), a same-origin blob loads the script instead.
 */
function startWorker(): Worker {
  const base = typeof __webpack_public_path__ === 'string' ? __webpack_public_path__ : '';
  const url = new URL(`${base}graph-worker.js`, document.baseURI);
  if (url.origin === window.location.origin) {
    return new Worker(url.href);
  }
  const blob = new Blob([`importScripts(${JSON.stringify(url.href)});`], { type: 'text/javascript' });
  return new Worker(URL.createObjectURL(blob));
}

/** Lets the browser paint (spinner) before a long synchronous job. */
const nextFrame = () => new Promise<void>((resolve) => setTimeout(resolve, 16));

class Client implements EngineClient {
  private worker?: Worker;
  private local?: GraphEngine;
  private lastLoad?: EngineRequest;
  private seq = 0;
  private pending = new Map<number, Pending>();

  constructor(useWorker: boolean) {
    if (useWorker && typeof Worker !== 'undefined') {
      try {
        this.worker = startWorker();
        this.worker.onmessage = (e: MessageEvent<WorkerResponse>) => this.onMessage(e.data);
        this.worker.onerror = (e) => {
          e.preventDefault?.();
          this.fallBack();
        };
      } catch {
        this.worker = undefined;
      }
    }
  }

  get mode(): EngineMode {
    return this.worker ? 'worker' : 'main thread';
  }

  private onMessage(msg: WorkerResponse) {
    const p = this.pending.get(msg.id);
    if (!p) {
      return;
    }
    this.pending.delete(msg.id);
    if (msg.ok) {
      p.resolve(msg.result);
    } else {
      p.reject(new Error(msg.error));
    }
  }

  /** The worker failed to start or crashed: replay everything on the main thread. */
  private fallBack() {
    this.worker?.terminate();
    this.worker = undefined;
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const p of waiting) {
      this.runOnMain(p.req).then(p.resolve, p.reject);
    }
  }

  private async runOnMain(req: EngineRequest): Promise<unknown> {
    if (!this.local) {
      this.local = new GraphEngine();
      if (this.lastLoad && req !== this.lastLoad) {
        runLocal(this.local, this.lastLoad);
      }
    }
    await nextFrame();
    return runLocal(this.local, req);
  }

  private send<T>(req: EngineRequest): Promise<T> {
    if (req.type === 'load' || req.type === 'synthetic') {
      this.lastLoad = req;
    }
    if (!this.worker) {
      return this.runOnMain(req) as Promise<T>;
    }
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { req, resolve: resolve as (v: unknown) => void, reject });
      this.worker!.postMessage({ ...req, id });
    });
  }

  load(req: Extract<EngineRequest, { type: 'load' } | { type: 'synthetic' }>) {
    return this.send<{ rows: number }>(req);
  }

  children(path: string[]) {
    return this.send<ChildrenResult>({ type: 'children', path });
  }

  build(path: string[]) {
    return this.send<GraphIndex>({ type: 'build', path });
  }

  dispose() {
    this.worker?.terminate();
    this.worker = undefined;
    this.pending.clear();
  }
}

export function createEngineClient(useWorker: boolean): EngineClient {
  return new Client(useWorker);
}
