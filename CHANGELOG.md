# Changelog

## 1.0.0 (Unreleased)

Initial release, rebuilt from the recovered call graph panel.

- Drill-down levels (for example task → round) before the call graph, as in the original panel, ending in a "(N Nodes)" node that opens the graph.
- Call graph rendered with vis-network (vis.js): outlined round nodes sized by call count, edges weighted by call count, colour by module or function.
- Hover cards for functions and calls: status, call counts, total time, time per call and a share-of-caller bar.
- Animated expand and collapse: new functions grow out of their caller.
- Auto layout picks the direction that fits the panel best.
- Built for very large inputs:
  - Indexing runs in a Web Worker: string interning, merged duplicate calls and typed-array adjacency lists.
  - Only the explored part of the graph is drawn: most-called children first, plus "+N more" nodes.
  - Node positions are computed in one pass (top-down, left-right or radial), with no physics or layout solving.
  - New nodes are inserted in batches, one batch per animation frame, and only changed nodes are updated.
- Double-click a function to expand or collapse it; adjust the depth from the toolbar (the buttons turn off, with a reason, when a change would show nothing new).
- Callees (top-down) and callers (bottom-up) views; the bottom-up view starts at the most-called functions.
- Function search with a keyboard-friendly list (most-called functions when empty) that jumps to a function and shows the shortest call chain from an entry point.
- Details pane with call counts, time and extra fields.
- Stress test option that generates millions of synthetic calls.
