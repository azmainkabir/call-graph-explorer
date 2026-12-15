# Call Graph Explorer – Grafana panel plugin

A Grafana panel for exploring very large function call graphs with [vis-network](https://github.com/visjs/vis-network). User documentation is in [src/README.md](src/README.md).

## Screenshots

![Call graph of a camera app, three levels deep](src/img/screenshot-callgraph.png)

|                                                     |                                                                          |
| --------------------------------------------------- | ------------------------------------------------------------------------ |
| ![Drill-down levels](src/img/screenshot-levels.png) | ![Hover card on a slow callee](src/img/screenshot-hotspot.png)           |
| Drill down from tasks to rounds to the call graph.  | Hover a function: call counts, time, and its share of the caller's time. |
| ![Find function](src/img/screenshot-search.png)     | ![Callers view](src/img/screenshot-callers.png)                          |
| Find any function by name.                          | Callers view: who calls a function.                                      |

![One million calls in a radial layout](src/img/screenshot-stress.png)

One million synthetic calls, indexed in a Web Worker and shown in the radial layout.

## Development

Requirements: Node.js 24 or later, and Docker.

```bash
npm install
npm run dev          # build in watch mode
npm run server       # Grafana with the plugin and a demo dashboard on http://localhost:3000
```

Log in as `admin` / `admin`, or browse anonymously. The demo dashboard, **Call Graph Explorer demo – camera app**, has two panels:

- **Camera app.** About 17,000 function calls of a camera app across 7 tasks and 5 rounds, from TestData. Three rounds have a built-in slowdown to find: `capture_photo` round 3 (noise reduction), `night_mode` round 4 (HDR merge) and `share_photo` round 5 (TLS handshake).
- **Stress test.** One million synthetic calls, indexed in a Web Worker.

Restart Grafana after changing `src/plugin.json`.

```bash
npm run typecheck
npm run lint
npm run test:ci      # unit tests, including a one-million-call performance test
npm run build        # production build into dist/
npm run e2e          # Playwright tests against the running Grafana
```

## Project layout

| Path                                   | Contents                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------ |
| `src/module.ts`                        | Panel options                                                                  |
| `src/components/CallGraphPanel.tsx`    | Reads the data frame and picks the fields                                      |
| `src/components/FieldEditors.tsx`      | Field pickers for the options (they also list Loki label keys)                 |
| `src/components/CallGraphExplorer.tsx` | Drill-down levels, toolbar, search, details pane, vis-network data             |
| `src/components/NetworkCanvas.tsx`     | vis-network wrapper: diff updates, batched inserts, animation, zoom controls   |
| `src/components/Tooltips.tsx`          | Hover cards for functions, calls and drill-down values                         |
| `src/engine/graphEngine.ts`            | Indexing: interning, merged edges, typed-array adjacency lists, synthetic data |
| `src/engine/graph.worker.ts`           | Web Worker around the engine                                                   |
| `src/engine/protocol.ts`               | Messages between the panel and the worker                                      |
| `src/engine/client.ts`                 | Async API that uses the worker, or the main thread as a fallback               |
| `src/engine/explore.ts`                | Picks the visible subgraph: top-K children, "+N more", call chains, search     |
| `src/engine/layout.ts`                 | One-pass tree and radial layout                                                |
| `src/engine/engine.test.ts`            | Unit and performance tests for the engine                                      |
| `tests/`                               | Playwright end-to-end tests                                                    |
| `webpack.config.ts`                    | Extends `.config/` to build the worker as a plain (non-AMD) script             |
| `provisioning/`                        | Demo data source and dashboard                                                 |

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
