// SPDX-License-Identifier: Apache-2.0
//
// Extends the create-plugin webpack config (see
// https://grafana.com/developers/plugin-tools/how-to-guides/extend-configurations).
//
// The call graph Web Worker is built as its own entry. Plugin bundles are AMD
// modules, but a worker has no AMD loader, so this entry is emitted as a plain
// script (dist/graph-worker.js) instead.

import path from 'path';
import type { Configuration } from 'webpack';
import { merge } from 'webpack-merge';
import grafanaConfig, { type Env } from './.config/webpack/webpack.config.ts';

const config = async (env: Env): Promise<Configuration> => {
  const baseConfig = await grafanaConfig(env);
  return merge(baseConfig, {
    entry: {
      'graph-worker': {
        import: path.resolve(process.cwd(), 'src/engine/graph.worker.ts'),
        library: { type: 'self' },
        chunkLoading: 'import-scripts',
      },
    },
  });
};

export default config;
