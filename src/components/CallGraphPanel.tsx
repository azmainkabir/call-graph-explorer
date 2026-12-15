// SPDX-License-Identifier: Apache-2.0

import React, { useMemo } from 'react';
import { PanelProps } from '@grafana/data';
import { PanelDataErrorView } from '@grafana/runtime';
import { css } from '@emotion/css';
import { useStyles2 } from '@grafana/ui';
import { PanelOptions } from '../types';
import { columnValues, guessField } from '../utils';
import { CallGraphExplorer, EngineInput } from './CallGraphExplorer';

export const CallGraphPanel = (props: PanelProps<PanelOptions>) => {
  const { data, options, width, height, id, fieldConfig } = props;
  const styles = useStyles2(getStyles);
  const frame = data.series[0];
  const synthetic = Math.max(0, Math.floor(options.syntheticEdges || 0));

  const sourceField = guessField(frame, options.sourceField, 'source');
  const targetField = guessField(frame, options.targetField, 'target');
  const levelNames = useMemo(
    () => (synthetic ? [] : (options.groupByField ?? []).filter(Boolean)),
    [synthetic, options.groupByField]
  );

  const input = useMemo<EngineInput | undefined>(() => {
    if (synthetic) {
      return { kind: 'synthetic', edges: synthetic, rows: synthetic };
    }
    if (!frame || !sourceField || !targetField) {
      return undefined;
    }
    const source = columnValues(frame, sourceField);
    const target = columnValues(frame, targetField);
    if (!source || !target) {
      return undefined;
    }
    return {
      kind: 'frame',
      rows: source.length,
      columns: {
        source,
        target,
        levels: levelNames.map((name) => columnValues(frame, name) ?? []),
        count: columnValues(frame, options.countField),
        duration: columnValues(frame, options.durationField),
      },
    };
  }, [synthetic, frame, sourceField, targetField, levelNames, options.countField, options.durationField]);

  if (!input) {
    if (!frame || frame.length === 0) {
      return <PanelDataErrorView panelId={id} fieldConfig={fieldConfig} data={data} />;
    }
    return (
      <div className={styles.message}>
        <p>Choose the fields that hold the calling and the called function.</p>
        <p>
          Set <b>Caller</b> and <b>Callee</b> under <i>Data</i> in the panel options, or name the fields{' '}
          <code>source</code> and <code>target</code>.
        </p>
      </div>
    );
  }

  return (
    <CallGraphExplorer
      input={input}
      frame={synthetic ? undefined : frame}
      levelNames={levelNames}
      options={options}
      width={width}
      height={height}
    />
  );
};

const getStyles = () => ({
  message: css({
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    height: '100%',
    textAlign: 'center',
    padding: 16,
  }),
});
