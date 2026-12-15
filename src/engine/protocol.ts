// SPDX-License-Identifier: Apache-2.0

import type { EngineColumns } from './graphEngine';

export type WorkerRequest =
  | { id: number; type: 'load'; columns: EngineColumns }
  | { id: number; type: 'synthetic'; edges: number }
  | { id: number; type: 'children'; path: string[] }
  | { id: number; type: 'build'; path: string[] };

export type WorkerResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

/** A request without its id, as the client builds it. */
export type EngineRequest = WorkerRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;
