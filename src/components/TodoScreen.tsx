"use client";

import Link from "next/link";
import { useEffect, useReducer, useRef, useState } from "react";
import posthog from "posthog-js";
import type { Todo } from "@/lib/types";
import type { CaptureResponse } from "@/lib/capture-result";
import { formatDue } from "@/lib/date";
import {
  createTodoApi,
  deleteTodoApi,
  fetchTodos,
  patchTodoApi,
  uploadCapture,
} from "@/lib/api";
import { VoiceRecorder } from "@/lib/recorder";
import {
  draftReducer,
  initialDraftState,
  isDraft,
  SELF_CONFIRM_MS,
} from "@/lib/drafts";
import { decideCompletionUi, type CompletionDecision } from "@/lib/completion";
import type { Candidate } from "@/lib/intent";
import CompletionSheet from "./CompletionSheet";
import ListeningOverlay from "./ListeningOverlay";
import RemindersButton from "./RemindersButton";
import Toast, { type ToastAction } from "./Toast";
import styles from "./TodoScreen.module.css";

type RecPhase = "idle" | "recording" | "thinking";

interface ToastState {
  message: string;
  variant: "info" | "warning";
  action?: ToastAction;
}

/** The open editor: which todo, and the title and due date it opens with. */
type Editing = Pick<Todo, "id" | "title" | "dueDate">;

/** The one screen: open todos, sorted, tap-managed, plus push-to-talk capture. */
export default function TodoScreen() {
  const [todos, setTodos] = useState<Todo[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [draftTitle, setDraftTitle] = useState("");

  const [recPhase, setRecPhase] = useState<RecPhase>("idle");
  const [level, setLevel] = useState(0);
  const [toast, setToast] = useState<ToastState | null>(null);
  const recorderRef = useRef<VoiceRecorder | null>(null);

  const [completion, setCompletion] = useState<Exclude<
    CompletionDecision,
    { kind: "none" }
  > | null>(null);

  const [draftState, dispatchDraft] = useReducer(
    draftReducer,
    initialDraftState,
  );
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );

  useEffect(() => {
    fetchTodos()
      .then(setTodos)
      .catch(() => setTodos([]))
      .finally(() => setLoading(false));
  }, []);

  // Backgrounding settles every pending draft — they're already persisted as
  // open todos, so a phone lock never loses a capture. Also clear timers on unmount.
  useEffect(() => {
    const timers = timersRef.current;
    function onVisibility() {
      if (document.visibilityState === "hidden") {
        timers.forEach(clearTimeout);
        timers.clear();
        dispatchDraft({ type: "settleAll" });
      }
    }
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      timers.forEach(clearTimeout);
    };
  }, []);

  function clearTimer(id: string) {
    const t = timersRef.current.get(id);
    if (t) {
      clearTimeout(t);
      timersRef.current.delete(id);
    }
  }

  function scheduleSelfConfirm(id: string) {
    const t = setTimeout(() => {
      timersRef.current.delete(id);
      dispatchDraft({ type: "confirm", id });
    }, SELF_CONFIRM_MS);
    timersRef.current.set(id, t);
  }

  function keepDraft(id: string) {
    clearTimer(id);
    dispatchDraft({ type: "confirm", id });
    posthog.capture("draft_kept");
  }

  function discardDraft(todo: Todo) {
    clearTimer(todo.id);
    dispatchDraft({ type: "discard", id: todo.id });
    posthog.capture("draft_discarded");
    void remove(todo);
  }

  /**
   * A write failed: undo its optimistic change, say so, and resync with the
   * server, which may have applied the write or changed the list meanwhile.
   */
  function writeFailed(err: unknown, message: string, undo: () => void) {
    posthog.captureException(err);
    undo();
    setToast({ message, variant: "warning" });
    // The resync usually fails for the same reason the write did. The undone
    // list and the message already stand, so that failure needs nothing more.
    fetchTodos().then(setTodos, () => undefined);
  }

  /** A new write replaces the last failure message; other toasts stay. */
  function clearFailure() {
    setToast((t) => (t?.variant === "warning" ? null : t));
  }

  function putBack(todo: Todo) {
    setTodos((prev) =>
      sortOpen([todo, ...prev.filter((t) => t.id !== todo.id)]),
    );
  }

  async function addTodo() {
    const title = draftTitle.trim();
    if (!title) return;
    setDraftTitle("");
    clearFailure();
    try {
      const todo = await createTodoApi({ title });
      setTodos((prev) => sortOpen([todo, ...prev]));
    } catch (err) {
      // Text typed while the request was out stays; the message names this one.
      writeFailed(err, `Couldn't add “${title}”.`, () =>
        setDraftTitle((typed) => typed || title),
      );
    }
  }

  /** Complete a todo, optimistically, and offer a one-tap Undo. */
  function completeWithUndo(todo: Todo) {
    setTodos((prev) => prev.filter((t) => t.id !== todo.id));
    patchTodoApi(todo.id, { status: "done" }).catch((err: unknown) =>
      writeFailed(err, `Couldn't complete “${todo.title}”.`, () =>
        putBack(todo),
      ),
    );
    setToast({
      message: `Completed “${todo.title}”.`,
      variant: "info",
      action: { label: "Undo", onAction: () => undoComplete(todo) },
    });
  }

  function undoComplete(todo: Todo) {
    setTodos((prev) => sortOpen([{ ...todo, status: "open" }, ...prev]));
    patchTodoApi(todo.id, { status: "open" }).catch((err: unknown) =>
      writeFailed(err, `Couldn't reopen “${todo.title}”.`, () =>
        setTodos((prev) => prev.filter((t) => t.id !== todo.id)),
      ),
    );
  }

  /** Resolve a chosen completion candidate to a todo and complete it. */
  function completeCandidate(candidate: Candidate) {
    setCompletion(null);
    const todo =
      todos.find((t) => t.id === candidate.id) ??
      ({
        id: candidate.id,
        title: candidate.title,
        status: "open",
        dueDate: null,
        sourceTranscript: null,
        priority: "normal",
        timeOfDay: null,
        snoozedUntil: null,
        source: "tap",
        sourceLink: null,
        sourceDetail: null,
        sourceUrl: null,
        recurrence: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } satisfies Todo);
    completeWithUndo(todo);
  }

  async function saveEdit(todo: Todo, title: string, dueDate: string | null) {
    setEditing(null);
    clearFailure();
    // Editing a draft is an explicit touch — settle it.
    clearTimer(todo.id);
    dispatchDraft({ type: "confirm", id: todo.id });
    setTodos((prev) =>
      sortOpen(prev.map((t) => (t.id === todo.id ? { ...t, title, dueDate } : t))),
    );
    try {
      await patchTodoApi(todo.id, { title, dueDate });
      posthog.capture("todo_edited", { has_due_date: !!dueDate });
    } catch (err) {
      writeFailed(err, `Couldn't save “${title}”.`, () => {
        setTodos((prev) => sortOpen(prev.map((t) => (t.id === todo.id ? todo : t))));
        // Reopen with what was typed, unless another editor is open by now.
        setEditing((open) => open ?? { id: todo.id, title, dueDate });
      });
    }
  }

  async function remove(todo: Todo) {
    setEditing(null);
    clearFailure();
    setTodos((prev) => prev.filter((t) => t.id !== todo.id));
    try {
      await deleteTodoApi(todo.id);
    } catch (err) {
      writeFailed(err, `Couldn't delete “${todo.title}”.`, () =>
        putBack(todo),
      );
    }
  }

  // --- Voice capture ---

  function startRecording() {
    if (recPhase !== "idle") return;
    setToast(null);
    posthog.capture("voice_recording_started");
    const rec = new VoiceRecorder({
      onLevel: setLevel,
      onComplete: ({ blob }) => {
        setRecPhase("thinking");
        uploadCapture(blob)
          .then(handleCaptureResponse)
          .catch((err: unknown) => {
            posthog.captureException(err);
            posthog.capture("voice_capture_failed", { reason: "upload_error" });
            setRecPhase("idle");
            setToast({
              message: "Didn't catch that.",
              variant: "warning",
              action: { label: "Retry", onAction: startRecording },
            });
          });
      },
      onError: () => {
        posthog.capture("voice_capture_failed", { reason: "recorder_error" });
        setRecPhase("idle");
        setToast({ message: "Didn't catch that.", variant: "warning" });
      },
    });
    recorderRef.current = rec;
    rec
      .start()
      .then(() => setRecPhase("recording"))
      .catch(() => {
        posthog.capture("voice_capture_failed", { reason: "mic_unavailable" });
        setRecPhase("idle");
        setToast({
          message: "Microphone unavailable — check permissions.",
          variant: "warning",
        });
      });
  }

  function stopRecording() {
    recorderRef.current?.stop();
  }

  function handleCaptureResponse(res: CaptureResponse) {
    setRecPhase("idle");
    if (res.intent === "capture") {
      setTodos((prev) => sortOpen([...res.created, ...prev]));
      dispatchDraft({ type: "captured", ids: res.created.map((t) => t.id) });
      res.created.forEach((t) => scheduleSelfConfirm(t.id));
      posthog.capture("voice_capture_succeeded", {
        intent: "capture",
        todos_created: res.created.length,
      });
    } else if (res.intent === "command") {
      const decision = decideCompletionUi(res.command?.candidates ?? []);
      if (decision.kind === "none") {
        posthog.capture("voice_capture_failed", { reason: "no_match" });
        setToast({ message: "Couldn't find that todo.", variant: "warning" });
      } else {
        posthog.capture("voice_capture_succeeded", {
          intent: "command",
          match_kind: decision.kind,
        });
        setCompletion(decision);
      }
    } else {
      posthog.capture("voice_capture_failed", { reason: "no_intent" });
      setToast({
        message: res.transcript
          ? `Heard “${res.transcript}” — no task caught.`
          : "Didn't catch that.",
        variant: "warning",
        action: { label: "Retry", onAction: startRecording },
      });
    }
  }

  return (
    <div className={styles.screen}>
      <header className={styles.header}>
        <div className={styles.headerTop}>
          <span>Togo</span>
          <Link className={styles.todayLink} href="/today">
            Today
          </Link>
        </div>
        <CalendarConnect />
      </header>
      <RemindersButton />
      <main className={styles.list}>
        {loading ? null : todos.length === 0 ? (
          <p className={styles.empty}>Nothing left to do.</p>
        ) : (
          todos.map((t) =>
            editing?.id === t.id ? (
              <EditRow
                key={t.id}
                todo={t}
                initial={editing}
                onSave={(title, dueDate) => void saveEdit(t, title, dueDate)}
                onDelete={() => void remove(t)}
                onCancel={() => setEditing(null)}
              />
            ) : isDraft(draftState, t.id) ? (
              <DraftRow
                key={t.id}
                todo={t}
                onKeep={() => keepDraft(t.id)}
                onEdit={() => setEditing(t)}
                onDiscard={() => discardDraft(t)}
              />
            ) : (
              <TodoRow
                key={t.id}
                todo={t}
                onComplete={() => completeWithUndo(t)}
                onEdit={() => setEditing(t)}
              />
            ),
          )
        )}
      </main>

      <div className={styles.composer}>
        <input
          className={styles.composerInput}
          placeholder="Add a todo…"
          value={draftTitle}
          onChange={(e) => setDraftTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void addTodo();
          }}
          aria-label="New todo title"
        />
        {draftTitle.trim() ? (
          <button className={styles.btnPrimary} onClick={() => void addTodo()}>
            Add
          </button>
        ) : (
          <button
            className={styles.micBtn}
            onClick={startRecording}
            aria-label="Record a todo by voice"
          >
            🎙️
          </button>
        )}
      </div>

      {recPhase !== "idle" && (
        <ListeningOverlay
          phase={recPhase === "thinking" ? "thinking" : "recording"}
          level={level}
          onStop={stopRecording}
        />
      )}

      {completion && (
        <CompletionSheet
          decision={completion}
          onPick={completeCandidate}
          onCancel={() => setCompletion(null)}
        />
      )}

      {toast && (
        <Toast
          message={toast.message}
          variant={toast.variant}
          action={toast.action}
          onDismiss={() => setToast(null)}
        />
      )}
    </div>
  );
}

function TodoRow({
  todo,
  onComplete,
  onEdit,
}: {
  todo: Todo;
  onComplete: () => void;
  onEdit: () => void;
}) {
  return (
    <div className={styles.row}>
      <button
        className={styles.check}
        onClick={onComplete}
        aria-label={`Complete ${todo.title}`}
      />
      <button className={styles.rowBody} onClick={onEdit}>
        <span className={styles.title}>{todo.title}</span>
        {todo.sourceDetail && (
          <span className={styles.detail}>{todo.sourceDetail}</span>
        )}
        <DueBadge todo={todo} />
      </button>
      {todo.sourceUrl && (
        <a
          className={styles.openEmail}
          href={todo.sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open email
        </a>
      )}
    </div>
  );
}

function isCalendarStatus(
  value: unknown,
): value is {
  connected: boolean;
  accountEmail: string | null;
  lastError: string | null;
} {
  if (typeof value !== "object" || value === null) return false;
  const record = value as {
    connected?: unknown;
    accountEmail?: unknown;
    lastError?: unknown;
  };
  return (
    typeof record.connected === "boolean" &&
    (record.accountEmail === null || typeof record.accountEmail === "string") &&
    (record.lastError === null || typeof record.lastError === "string")
  );
}

function CalendarConnect() {
  const [flag] = useState(() =>
    typeof window === "undefined"
      ? null
      : new URLSearchParams(window.location.search).get("calendar"),
  );
  const [account, setAccount] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/calendar/status")
      .then((res) => (res.ok ? res.json() : null))
      .then((body: unknown) => {
        if (cancelled || !isCalendarStatus(body)) return;
        setSyncError(body.lastError);
        if (!body.connected) return;
        setConnected(true);
        setAccount(body.accountEmail);
      })
      .catch(() => {
        if (!cancelled) setConnected(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const label =
    flag === "unconfigured" && !connected
      ? "Calendar sign-in is not set up yet"
      : connected
        ? account
          ? `Calendar connected as ${account}`
          : "Calendar connected"
        : "Connect Google Calendar";

  return (
    <>
      <a className={styles.calendarLink} href="/api/calendar/connect">
        {label}
      </a>
      {syncError && <span className={styles.calendarError}>{syncError}</span>}
    </>
  );
}

/** The due-date chip, styled overdue when past. Renders nothing when undated. */
function DueBadge({ todo }: { todo: Todo }) {
  const due = formatDue(todo.dueDate);
  if (!due) return null;
  return (
    <span className={`${styles.due} ${due.overdue ? styles.dueOverdue : ""}`}>
      {due.label}
    </span>
  );
}

/** A freshly-captured todo shown as a pending draft until it settles. */
function DraftRow({
  todo,
  onKeep,
  onEdit,
  onDiscard,
}: {
  todo: Todo;
  onKeep: () => void;
  onEdit: () => void;
  onDiscard: () => void;
}) {
  return (
    <div className={styles.draft}>
      <div className={styles.draftTop}>
        <span className={styles.draftBadge}>Draft</span>
        <div className={styles.rowBody} style={{ cursor: "default" }}>
          <span className={styles.title}>{todo.title}</span>
          <DueBadge todo={todo} />
        </div>
      </div>
      {todo.sourceTranscript && (
        <p className={styles.transcriptNote}>“{todo.sourceTranscript}”</p>
      )}
      <div className={styles.draftActions}>
        <button className={styles.btnPrimary} onClick={onKeep}>
          Keep
        </button>
        <button className={styles.btn} onClick={onEdit}>
          Edit
        </button>
        <button className={styles.btnDanger} onClick={onDiscard}>
          Discard
        </button>
      </div>
    </div>
  );
}

function EditRow({
  todo,
  initial,
  onSave,
  onDelete,
  onCancel,
}: {
  todo: Todo;
  initial: Editing;
  onSave: (title: string, dueDate: string | null) => void;
  onDelete: () => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(initial.title);
  const [dueDate, setDueDate] = useState(initial.dueDate ?? "");
  return (
    <div className={styles.edit}>
      {todo.sourceTranscript && (
        <p className={styles.transcriptNote}>Heard: “{todo.sourceTranscript}”</p>
      )}
      <input
        className={styles.input}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        aria-label="Edit title"
        autoFocus
      />
      <input
        className={styles.input}
        type="date"
        value={dueDate}
        onChange={(e) => setDueDate(e.target.value)}
        aria-label="Edit due date"
      />
      <div className={styles.editActions}>
        <button
          className={styles.btnPrimary}
          onClick={() => onSave(title.trim() || todo.title, dueDate || null)}
        >
          Save
        </button>
        <button className={styles.btn} onClick={onCancel}>
          Cancel
        </button>
        <button className={styles.btnDanger} onClick={onDelete}>
          Delete
        </button>
      </div>
    </div>
  );
}

/** Client-side mirror of the server sort: due date asc, undated last, newest first. */
function sortOpen(todos: Todo[]): Todo[] {
  return [...todos].sort((a, b) => {
    if (a.dueDate && b.dueDate) {
      if (a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
    } else if (a.dueDate) return -1;
    else if (b.dueDate) return 1;
    return a.createdAt < b.createdAt ? 1 : -1;
  });
}
