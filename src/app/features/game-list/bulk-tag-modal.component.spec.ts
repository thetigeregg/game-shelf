import { SimpleChange } from '@angular/core';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@ionic/angular', () => {
  const Stub = () => null;
  return {
    IonButton: Stub,
    IonButtons: Stub,
    IonCheckbox: Stub,
    IonContent: Stub,
    IonHeader: Stub,
    IonItem: Stub,
    IonList: Stub,
    IonModal: Stub,
    IonTitle: Stub,
    IonToolbar: Stub,
  };
});

import type { GameEntry, Tag } from '../../core/models/game.models';
import { BulkTagModalComponent } from './bulk-tag-modal.component';

const tags: Tag[] = ['RPG', 'Co-op'].map((name, index) => ({
  id: index + 1,
  name,
  color: '#000000',
  createdAt: 'x',
  updatedAt: 'x',
}));
const games = [{ tagIds: [1, 2] }, { tagIds: [1] }] as GameEntry[];

function open(): BulkTagModalComponent {
  const component = new BulkTagModalComponent();
  Object.assign(component, { tags, games, isOpen: true });
  component.ngOnChanges({ isOpen: new SimpleChange(false, true, false) });
  return component;
}

/** Mimics ion-checkbox: emits, then resets `indeterminate` in the same turn. */
async function tap(component: BulkTagModalComponent, index: number) {
  const row = component.rows[index];
  const checkbox = { checked: row.state !== 'checked', indeterminate: row.state === 'mixed' };
  component.onRowToggle(row, { target: checkbox } as unknown as Event);
  checkbox.indeterminate = false;
  await Promise.resolve();
  return checkbox;
}

describe('BulkTagModalComponent', () => {
  it('has nothing to apply until a tag changes', async () => {
    const component = open();
    const applied = vi.fn();
    component.applyChanges.subscribe(applied);

    expect(component.hasChanges).toBe(false);
    component.onApply();
    expect(applied).not.toHaveBeenCalled();

    await tap(component, 0);
    expect(component.hasChanges).toBe(true);
    expect(component.isRowChanged(component.rows[0])).toBe(true);
    expect(component.describeRow(component.rows[0])).toBe('Remove from 2');

    component.onApply();
    expect(applied).toHaveBeenCalledExactlyOnceWith({ addTagIds: [], removeTagIds: [1] });
  });

  it('keeps the checkbox in step through the mixed cycle', async () => {
    const component = open();

    expect(await tap(component, 1)).toEqual({ checked: true, indeterminate: false });
    expect(await tap(component, 1)).toEqual({ checked: false, indeterminate: false });
    expect(await tap(component, 1)).toEqual({ checked: false, indeterminate: true });
    expect(component.hasChanges).toBe(false);
  });

  it('keeps pending picks when inputs change while open, and starts over on reopen', async () => {
    const component = open();
    await tap(component, 0);

    component.ngOnChanges({ games: new SimpleChange(games, [...games], false) });
    expect(component.hasChanges).toBe(true);

    component.ngOnChanges({ isOpen: new SimpleChange(false, true, false) });
    expect(component.hasChanges).toBe(false);
  });
});
