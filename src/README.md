# Call Graph Explorer

Explore function call graphs of any size in Grafana. Drill down to the task you care about, then follow the calls level by level: what a function calls, who calls it, and the call chain that leads to it. It stays fast with millions of calls.

![Call graph](img/screenshot-callgraph.png)

## How it works

1. **Drill down.** If you set drill-down levels (for example `task_id`, then `round`), the panel starts with one round node per value. Click a value to go one level deeper. At the deepest level, a **(N Nodes)** node opens the call graph for that selection.
2. **Explore.** The graph starts at the entry points (functions that nothing else calls) and expands a few levels:
   - A function's most-called children come first. The rest sit behind a **+N more** node; click it to show more.
   - Functions are drawn as outlined circles. A label such as **▸ 3 callees** means the function has children that are not shown yet. Double-click it to expand it, or double-click an expanded node to collapse it.
   - Node size shows how often a function is called, and edge width shows how often the caller calls it.
   - A dashed edge is a call to a function that is already shown elsewhere, such as recursion or a shared helper.
   - **depth − / +** in the toolbar sets how many levels below the starting functions open automatically. The number shows the depth in effect. **+** is turned off when one more level would show no new function, or when automatic expansion has reached 1,500 functions; its tooltip says which. Double-click a function to go deeper from there.
   - Hover over a function or a call to see a card with call counts, total time, time per call and a bar with its share of the caller's call time. The share bar makes a slow callee easy to spot.
   - Expanding and collapsing are animated: the function you double-click stays where it is, its callees grow out of it, and neighbouring branches glide aside to make room. The view only pans when the new branch would be off-screen. Views above 1,000 functions update without animation, and so does any view when the system asks for reduced motion.
3. **Find.** Click **Find function…** to see the most-called functions, or type part of a name to filter them. Use the arrow keys and Enter, or click a function. It becomes the focus, and the shortest call chain from an entry point is drawn above it with dashed outlines.
4. **Switch direction.** **Callees** shows what functions call (top-down). **Callers** shows who calls a function (bottom-up). With no function selected, Callers starts at the most-called functions.
5. **Inspect.** Click a function to see its call counts, time and any extra fields. The details pane has buttons to focus on its callees or callers, or to expand it.

|                                                                           |                                                                                       |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| ![Drill-down levels: one node per task](img/screenshot-levels.png)        | ![Hover card on a slow callee](img/screenshot-hotspot.png)                            |
| **Drill down.** One node per task; click one to go a level deeper.        | **Hover.** The share bar shows `NoiseReduction` taking 97% of its caller's call time. |
| ![Find function list](img/screenshot-search.png)                          | ![Callers view of mem.Pool.alloc](img/screenshot-callers.png)                         |
| **Find.** Type part of a name; matches are listed with their call counts. | **Callers.** Who calls `mem.Pool.alloc`, bottom-up.                                   |

## Built for very large call graphs

The panel never draws the whole graph. It draws only the part you explore.

- **Background indexing.** Above the Web Worker threshold (5,000 rows by default), a Web Worker indexes the rows so the dashboard stays responsive:
  - Each function name is stored once.
  - Duplicate caller → callee rows are merged into one call edge with a call count.
  - Adjacency lists are kept in typed arrays, sorted by call count.
- **Bounded exploration.** Expanding, searching or finding a call chain costs time in proportion to what is shown, not to the size of the graph.
- **Fast drawing.**
  - Positions are computed in one pass, top-down, left-right or radial. vis-network does no physics or layout solving.
  - New nodes are added in batches of 1,000, one batch per animation frame, and only changed nodes are updated.
  - Labels hide while they are too small to read.
  - In Auto layout, the panel tries top → bottom and left → right (and radial for wide trees) and keeps the one that fits the panel at the largest size.

On a laptop, one million unique calls index in about 2 seconds in the worker. Expanding, searching and finding call chains then take a few milliseconds. Set **Stress test: synthetic calls** to `1000000` to try it without a data source.

![One million calls](img/screenshot-stress.png)

## Data

One row per call (or per caller → callee pair):

| Field           | Required | Example                               |
| --------------- | -------- | ------------------------------------- |
| caller          | yes      | `camera.Session.capture`              |
| callee          | yes      | `isp.Pipeline.run`                    |
| drill-down keys | no       | `task_id`, `round`                    |
| call count      | no       | `3` (each row counts once without it) |
| duration (ms)   | no       | `12.5`                                |

- **Field names.** The Caller and Callee fields are detected from names such as `source`/`target`, `caller`/`callee` or `parent`/`child`. You can also pick them in the panel options.
- **Loki labels.** For Loki logs, the field pickers also list the keys of the `labels` field, so a label such as `task_id` can be a drill-down level.
- **Text log lines.** If calls are inside log lines, extract the caller and callee first, for example with Loki's `| logfmt` or `| json` parser or Grafana's _Extract fields_ transformation.

## Options

**Data**

| Option               | Description                                                              |
| -------------------- | ------------------------------------------------------------------------ |
| Caller, Callee       | The fields with the calling and the called function.                     |
| Drill-down levels    | Fields to drill through before the graph, outermost first.               |
| Call count, Duration | Optional numeric fields. They are summed per call edge and per function. |
| Details fields       | Extra fields shown in the details pane.                                  |

**Graph**

| Option                    | Description                                                         |
| ------------------------- | ------------------------------------------------------------------- |
| Start with                | Callees (top-down) or callers (bottom-up).                          |
| Initial depth             | How many levels expand automatically.                               |
| Children per function     | How many children show before a **+N more** node.                   |
| Max visible functions     | Upper limit on functions drawn at once (default 5,000).             |
| Layout                    | Auto, top → bottom, left → right or radial.                         |
| Color by                  | Module (the name up to the last `.`, `::`, `/` or `#`) or function. |
| Show call counts on edges | Writes the call count on each edge.                                 |
| Show zoom controls        | Shows the zoom and fit buttons.                                     |

**Performance**

| Option               | Description                                                                    |
| -------------------- | ------------------------------------------------------------------------------ |
| Web Worker threshold | Row count above which indexing runs in a Web Worker.                           |
| Stress test          | Generates a synthetic call graph of the given size instead of using the query. |

## Requirements

Grafana 13.2 or later.
