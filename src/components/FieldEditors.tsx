// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { StandardEditorProps } from '@grafana/data';
import { Combobox, ComboboxOption, MultiCombobox } from '@grafana/ui';
import { selectableNames } from '../utils';

const useOptions = (context: StandardEditorProps<unknown>['context']): Array<ComboboxOption<string>> =>
  selectableNames(context.data?.[0]).map((name) => ({ label: name, value: name }));

/** Single field picker; also offers keys of a Loki `labels` field. */
export const FieldEditor = ({ value, onChange, context, item }: StandardEditorProps<string | undefined>) => {
  const options = useOptions(context);
  const placeholder = (item.settings as { placeholder?: string } | undefined)?.placeholder ?? 'Choose a field';
  return (
    <Combobox<string>
      options={options}
      value={value ?? null}
      placeholder={placeholder}
      isClearable
      onChange={(o) => onChange(o?.value)}
    />
  );
};

/** Ordered multi field picker, used for drill-down levels and tooltip fields. */
export const MultiFieldEditor = ({ value, onChange, context }: StandardEditorProps<string[] | undefined>) => {
  const options = useOptions(context);
  return (
    <MultiCombobox<string>
      options={options}
      value={value ?? []}
      placeholder="Choose fields"
      isClearable
      onChange={(selected) => onChange(selected.map((o) => o.value))}
    />
  );
};
