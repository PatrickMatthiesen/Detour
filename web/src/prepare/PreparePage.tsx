import { Bell, ChevronDown, ListChecks, Luggage, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { shortDate } from '../format';
import { EditingNotice, MutationButton, MutationInput, useTripEditing } from '../trip-editing';
import type { TripMutate } from '../trip-store';
import type { Task, TripSnapshot } from '../types';
import PackingView from './PackingView';
import { taskGroup, taskStatus } from './checklist';
import './PreparePage.css';

type Props = { snapshot: TripSnapshot; update: TripMutate };
type Scope = ReturnType<typeof taskGroup>;
type Filter = 'open' | 'attention' | 'all';
type QuickEntry = { scope: Scope; title: string };

const taskGroups = [
  { scope: 'before', label: 'Before departure' },
  { scope: 'during', label: 'During the trip' },
] as const;

function newTask({ scope, title }: QuickEntry): Task {
  return { id: crypto.randomUUID(), title: title.trim(), scope, completed: false };
}

const needsAttention = (status: ReturnType<typeof taskStatus>) =>
  status === 'overdue' || status === 'today' || status === 'reminder';

export default function PreparePage({ snapshot, update }: Props) {
  const { canEdit } = useTripEditing();
  const [view, setView] = useState<'checklist' | 'packing'>('checklist');
  const [filter, setFilter] = useState<Filter>('open');
  const [collapsed, setCollapsed] = useState({ before: false, during: false });
  const [quickEntry, setQuickEntry] = useState<QuickEntry | null>(null);
  const [editing, setEditing] = useState<{ task: Task; existing: boolean } | null>(null);
  const [now, setNow] = useState(() => new Date());
  const quickInput = useRef<HTMLInputElement>(null);
  const quickTrigger = useRef<HTMLButtonElement>(null);
  const quickScope = quickEntry?.scope;
  const quickVisible = view === 'checklist' && !!quickScope && !collapsed[quickScope];

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (quickVisible) quickInput.current?.focus();
  }, [quickScope, quickVisible]);

  const departure = snapshot.trip.startDate;
  const rows = snapshot.tasks.map((task) => ({
    task,
    scope: taskGroup(task, departure),
    status: taskStatus(task, now),
  }));
  const completed = rows.filter(({ task }) => task.completed).length;
  const attention = rows.filter(({ status }) => needsAttention(status)).length;
  const filters: { id: Filter; label: string }[] = [
    { id: 'open', label: 'To do' },
    { id: 'attention', label: attention ? `Due & reminders · ${attention}` : 'Due & reminders' },
    { id: 'all', label: 'All' },
  ];

  const saveTask = (task: Task, existing: boolean) => update((trip) => ({
    ...trip,
    tasks: existing
      ? trip.tasks.map((current) => current.id === task.id ? task : current)
      : [...trip.tasks, task],
  }));

  const cancelQuickEntry = () => {
    setQuickEntry(null);
    quickTrigger.current?.focus();
  };

  const finishQuickEntry = (task: Task) => {
    if (filter === 'attention' && !needsAttention(taskStatus(task, now))) setFilter('open');
    setCollapsed((current) => ({ ...current, [taskGroup(task, departure)]: false }));
    cancelQuickEntry();
  };

  return (
    <main className="prepare-page">
      <div className="prepare-heading">
        <h1>Prepare</h1>
        <nav aria-label="Preparation views">
          <button type="button" aria-pressed={view === 'checklist'} onClick={() => setView('checklist')}>
            <ListChecks size={16} aria-hidden="true" />Checklist
          </button>
          <button type="button" aria-pressed={view === 'packing'} onClick={() => setView('packing')}>
            <Luggage size={16} aria-hidden="true" />Packing
          </button>
        </nav>
      </div>
      {view === 'packing' ? <PackingView snapshot={snapshot} update={update} /> : <>
        <div className="prepare-toolbar">
          <div className="prepare-filters" role="group" aria-label="Checklist filters">
            {filters.map(({ id, label }) => (
              <button type="button" key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>
            ))}
          </div>
          <span className="prepare-progress" aria-live="polite">{completed} of {rows.length} done</span>
        </div>
        <div className="prepare-checklist">
          {taskGroups.map(({ scope, label }) => {
            const groupRows = rows.filter((row) => row.scope === scope);
            const visible = groupRows.filter(({ task, status }) =>
              filter === 'all' || (filter === 'open' && !task.completed) || (filter === 'attention' && needsAttention(status)),
            ).sort((a, b) => Number(a.task.completed) - Number(b.task.completed)
              || (a.task.dueDate || '9999').localeCompare(b.task.dueDate || '9999'));
            const groupId = `prepare-tasks-${scope}`;
            const entry = quickEntry?.scope === scope ? quickEntry : null;

            return (
              <section key={scope} aria-labelledby={`${groupId}-heading`}>
                <div className="prepare-section-heading">
                  <h2 id={`${groupId}-heading`}>
                    <button
                      type="button"
                      className="prepare-disclosure"
                      aria-expanded={!collapsed[scope]}
                      aria-controls={groupId}
                      onClick={() => setCollapsed((current) => ({ ...current, [scope]: !current[scope] }))}
                    >
                      <ChevronDown size={16} aria-hidden="true" />
                      {label}
                      <span className="prepare-group-count">{visible.length}</span>
                    </button>
                  </h2>
                  <MutationButton
                    type="button"
                    className="prepare-secondary-action"
                    aria-label={`Add task ${label.toLowerCase()}`}
                    onClick={(event) => {
                      quickTrigger.current = event.currentTarget;
                      setCollapsed((current) => ({ ...current, [scope]: false }));
                      setQuickEntry({ scope, title: quickEntry?.title ?? '' });
                      if (entry && !collapsed[scope]) quickInput.current?.focus();
                    }}
                  >
                    <Plus size={16} aria-hidden="true" />Add task
                  </MutationButton>
                </div>
                <div id={groupId} hidden={collapsed[scope]}>
                  {entry && (
                    <form
                      className="prepare-quick-entry"
                      aria-label={`New task ${label.toLowerCase()}`}
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (!canEdit || !entry.title.trim()) return;
                        const task = newTask(entry);
                        if (saveTask(task, false)) finishQuickEntry(task);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                          event.preventDefault();
                          cancelQuickEntry();
                        }
                      }}
                    >
                      <MutationInput
                        ref={quickInput}
                        aria-label="Task title"
                        placeholder="Task title"
                        required
                        value={entry.title}
                        onChange={(event) => setQuickEntry({ scope, title: event.target.value })}
                      />
                      <div className="prepare-quick-actions">
                        <MutationButton type="submit" className="prepare-add" disabled={!entry.title.trim()}>Add</MutationButton>
                        <MutationButton type="button" className="prepare-secondary-action" onClick={() => setEditing({ task: newTask(entry), existing: false })}>
                          Details
                        </MutationButton>
                        <button type="button" className="prepare-secondary-action" onClick={cancelQuickEntry}>Cancel</button>
                      </div>
                    </form>
                  )}
                  {visible.length > 0 ? (
                    <ul className="prepare-task-list">
                      {visible.map(({ task, status }) => {
                        const hasReminder = !!task.reminderAt && !task.completed;
                        const statusLabel = status === 'overdue' ? `Overdue · ${shortDate(task.dueDate!)}`
                          : status === 'today' ? 'Due today' : status === 'reminder' ? 'Reminder'
                          : status === 'open' && task.dueDate ? shortDate(task.dueDate) : null;

                        return (
                          <li key={task.id} className={`prepare-task${task.completed ? ' is-done' : ''}`}>
                            <MutationInput
                              type="checkbox"
                              checked={task.completed}
                              aria-label={`Complete ${task.title}`}
                              onChange={() => update((trip) => ({
                                ...trip,
                                tasks: trip.tasks.map((current) => current.id === task.id ? { ...current, completed: !current.completed } : current),
                              }))}
                            />
                            <button type="button" className="prepare-task-title" onClick={() => setEditing({ task, existing: true })}>{task.title}</button>
                            {(statusLabel || hasReminder) && (
                              <span className={`prepare-task-status status-${status}`}>
                                {hasReminder && (status === 'reminder'
                                  ? <Bell size={14} aria-hidden="true" />
                                  : <Bell size={14} role="img" aria-label="Reminder set" />)}
                                {statusLabel}
                              </span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  ) : !entry && (
                    <p className="prepare-empty">
                      {filter === 'attention' ? 'Nothing due right now.' : filter === 'open' && groupRows.length ? 'All done here.' : 'No tasks yet.'}
                    </p>
                  )}
                </div>
              </section>
            );
          })}
        </div>
        <p className="prepare-reminder-note"><Bell size={14} aria-hidden="true" />Reminders appear here while you use Detour. Dates and reminder times use your device’s time zone.</p>
      </>}
      {editing && (
        <TaskEditor
          task={editing.task}
          departure={departure}
          existing={editing.existing}
          close={() => setEditing(null)}
          save={(task) => saveTask(task, editing.existing)}
          afterSave={(task) => { if (!editing.existing) finishQuickEntry(task); }}
          remove={() => update((trip) => ({ ...trip, tasks: trip.tasks.filter((task) => task.id !== editing.task.id) }))}
        />
      )}
    </main>
  );
}

type TaskEditorProps = {
  task: Task;
  departure: string;
  existing: boolean;
  close: () => void;
  save: (task: Task) => boolean;
  afterSave: (task: Task) => void;
  remove: () => boolean;
};

function TaskEditor({ task, departure, existing, close, save, afterSave, remove }: TaskEditorProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const { canEdit } = useTripEditing();
  const originalScope = taskGroup(task, departure);
  const [title, setTitle] = useState(task.title);
  const [scope, setScope] = useState(originalScope);
  const [due, setDue] = useState(task.dueDate?.slice(0, 10) || '');
  const [reminder, setReminder] = useState(() => {
    if (!task.reminderAt) return '';
    const date = new Date(task.reminderAt);
    if (Number.isNaN(date.getTime())) return '';
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });
  const [reminderEdited, setReminderEdited] = useState(false);
  const [confirm, setConfirm] = useState(false);

  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
  }, []);

  const closeEditor = () => {
    ref.current?.close();
    close();
  };

  return (
    <dialog
      ref={ref}
      className="prepare-editor"
      aria-labelledby="prepare-editor-heading"
      onCancel={(event) => {
        event.preventDefault();
        closeEditor();
      }}
    >
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!canEdit || !title.trim()) return;
        const updatedTask = {
          ...task,
          title: title.trim(),
          scope: scope === originalScope ? task.scope : scope,
          dueDate: due || null,
          reminderAt: reminderEdited ? (reminder ? new Date(reminder).toISOString() : null) : task.reminderAt,
        };
        if (save(updatedTask)) {
          closeEditor();
          afterSave(updatedTask);
        }
      }}>
        <header>
          <h2 id="prepare-editor-heading">{existing ? 'Edit task' : 'Add task'}</h2>
          <button type="button" aria-label="Close task" onClick={closeEditor}><X size={20} aria-hidden="true" /></button>
        </header>
        <EditingNotice />
        <div className="prepare-editor-fields">
          <label>Task<input required autoFocus value={title} onChange={(event) => setTitle(event.target.value)} /></label>
          <div className="prepare-editor-grid">
            <label>
              When
              <select value={scope} onChange={(event) => setScope(event.target.value as Scope)}>
                <option value="before">Before departure</option>
                <option value="during">During the trip</option>
              </select>
            </label>
            <label>Due date<input type="date" value={due} onInput={(event) => setDue(event.currentTarget.value)} /></label>
          </div>
          <label>
            Remind me
            <input type="datetime-local" value={reminder} onInput={(event) => {
              setReminder(event.currentTarget.value);
              setReminderEdited(true);
            }} />
          </label>
          <small>Optional. Reminders use your device’s time zone.</small>
        </div>
        <footer>
          {existing && (
            <MutationButton type="button" className="prepare-delete" onClick={() => {
              if (!confirm) setConfirm(true);
              else if (remove()) closeEditor();
            }}>{confirm ? 'Confirm delete' : 'Delete task'}</MutationButton>
          )}
          <button type="button" onClick={closeEditor}>Cancel</button>
          <MutationButton className="prepare-add" type="submit">Save task</MutationButton>
        </footer>
      </form>
    </dialog>
  );
}
