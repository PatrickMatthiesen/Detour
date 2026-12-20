// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TripEditingContext } from '../trip-editing';
import type { TripSnapshot } from '../types';
import PreparePage from './PreparePage';

const trip: TripSnapshot = {
  version: 1,
  trip: { id: 'trip', name: 'Test trip', startDate: '2000-09-10', endDate: '2000-09-20' },
  places: [],
  stays: [],
  travelLegs: [],
  activities: [],
  bookings: [],
  tasks: [
    { id: 'passport', title: 'Find passport', scope: 'before', completed: true },
    { id: 'ticket', title: 'Book train', scope: 'trip', dueDate: '2000-09-12', completed: false },
  ],
  packingItems: [
    { id: 'raincoat', name: 'Raincoat', category: 'Clothes', bag: 'Carry-on', quantity: 1, packed: false },
    { id: 'shoes', name: 'Shoes', category: 'Clothes', bag: 'Checked bag', quantity: 1, packed: true },
  ],
};

function Page({ onSave }: { onSave?: (snapshot: TripSnapshot) => void }) {
  const [snapshot, setSnapshot] = useState(trip);
  return <PreparePage snapshot={snapshot} update={(apply) => {
    const next = apply(snapshot);
    setSnapshot(next);
    onSave?.(next);
    return true;
  }} />;
}

function openQuickEntry(scope: 'before departure' | 'during the trip') {
  const trigger = screen.getByRole('button', { name: `Add task ${scope}` });
  fireEvent.click(trigger);
  const form = screen.getByRole('form', { name: `New task ${scope}` });
  return { trigger, form, input: within(form).getByRole<HTMLInputElement>('textbox', { name: 'Task title' }) };
}

afterEach(cleanup);

describe('Prepare', () => {
  it('collapses task groups independently and keeps the checklist filters usable', () => {
    render(<Page />);
    const before = screen.getByRole('button', { name: /^Before departure/ });
    const during = screen.getByRole('button', { name: /^During the trip/ });

    expect(screen.queryByRole('button', { name: 'Find passport' })).toBeNull();
    expect(screen.getByText('Overdue · 12 Sept')).toBeTruthy();
    fireEvent.click(during);
    expect(during.getAttribute('aria-expanded')).toBe('false');
    expect(before.getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Book train' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getByRole('button', { name: 'Find passport' })).toBeTruthy();
    fireEvent.click(during);
    expect(screen.getByRole('button', { name: 'Book train' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^Due & reminders/ }));
    expect(screen.queryByRole('button', { name: 'Find passport' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Book train' })).toBeTruthy();
  });

  it('opens a collapsed group for quick entry, submits with group defaults, and restores focus', () => {
    const save = vi.fn();
    render(<Page onSave={save} />);
    const during = screen.getByRole('button', { name: /^During the trip/ });
    fireEvent.click(during);
    fireEvent.click(screen.getByRole('button', { name: /^Due & reminders/ }));
    const { trigger, form, input } = openQuickEntry('during the trip');
    expect(during.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: '   ' } });
    expect(within(form).getByRole<HTMLButtonElement>('button', { name: 'Add' }).disabled).toBe(true);
    fireEvent.submit(form);
    expect(save).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '  Charge phone  ' } });
    fireEvent.submit(form);
    expect(save.mock.calls[0][0].tasks.at(-1)).toEqual({
      id: expect.any(String),
      title: 'Charge phone',
      scope: 'during',
      completed: false,
    });
    expect(screen.getByRole('button', { name: 'To do' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Charge phone' })).toBeTruthy();
    expect(document.activeElement).toBe(trigger);

    const next = openQuickEntry('during the trip');
    fireEvent.keyDown(next.input, { key: 'Escape' });
    expect(screen.queryByRole('form', { name: 'New task during the trip' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('keeps a rejected quick entry and blocks submission while offline', () => {
    const update = vi.fn(() => false);
    const page = (canEdit: boolean) => (
      <TripEditingContext.Provider value={{ canEdit, reason: 'Offline' }}>
        <PreparePage snapshot={trip} update={update} />
      </TripEditingContext.Provider>
    );
    const view = render(page(true));
    const { input, form, trigger } = openQuickEntry('before departure');
    fireEvent.change(input, { target: { value: 'Find charger' } });
    fireEvent.submit(form);
    expect(update).toHaveBeenCalledTimes(1);

    view.rerender(page(false));
    expect(input.value).toBe('Find charger');
    expect(input.disabled).toBe(true);
    expect((trigger as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(form);
    expect(update).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getByRole('button', { name: 'Find passport' })).toBeTruthy();
  });

  it('carries the inline title into the editor and saves dates and reminders', () => {
    const save = vi.fn();
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    render(<Page onSave={save} />);
    const { form, input } = openQuickEntry('before departure');
    fireEvent.change(input, { target: { value: 'Reserve a table' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Details' }));

    const dialog = screen.getByRole('dialog', { name: 'Add task' });
    expect(within(dialog).getByLabelText<HTMLInputElement>('Task').value).toBe('Reserve a table');
    fireEvent.change(within(dialog).getByLabelText('When'), { target: { value: 'during' } });
    fireEvent.input(within(dialog).getByLabelText('Due date'), { target: { value: '2000-09-13' } });
    fireEvent.input(within(dialog).getByLabelText('Remind me'), { target: { value: '2000-09-12T09:00' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save task' }));

    expect(save.mock.calls[0][0].tasks.at(-1)).toMatchObject({
      title: 'Reserve a table',
      scope: 'during',
      dueDate: '2000-09-13',
      reminderAt: new Date('2000-09-12T09:00').toISOString(),
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reserve a table' }));
    expect(screen.getByRole('dialog', { name: 'Edit task' })).toBeTruthy();
  });

  it('keeps packing filters, progress, and add in the same control group', () => {
    render(<Page />);
    fireEvent.click(screen.getByRole('button', { name: 'Packing' }));
    const controls = within(screen.getByRole('group', { name: 'Packing controls' }));
    expect(controls.getByText('1 of 2 packed')).toBeTruthy();
    expect(controls.getByRole('button', { name: 'Add item' })).toBeTruthy();

    fireEvent.click(controls.getByRole('button', { name: /^Unpacked/ }));
    expect(screen.queryByText('Shoes')).toBeNull();
    fireEvent.change(controls.getByRole('combobox', { name: 'Filter by bag' }), { target: { value: 'Checked bag' } });
    expect(screen.getByText(/Nothing matches these filters/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Add item' })).toHaveLength(1);
    fireEvent.click(controls.getByRole('button', { name: /^All/ }));
    expect(screen.getByText('Shoes')).toBeTruthy();
    expect(screen.queryByText('Raincoat')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Mark Shoes unpacked' }));
    expect(controls.getByText('0 of 2 packed')).toBeTruthy();
  });
});
