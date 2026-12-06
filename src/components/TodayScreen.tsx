"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { Todo } from "@/lib/types";
import { formatDue } from "@/lib/date";
import RemindersButton from "./RemindersButton";
import styles from "./TodayScreen.module.css";

interface TodaySuggestion {
  id: string;
  todoId: string;
  kind: "complete" | "delete";
  title: string;
}

interface TodayResponse {
  date: string;
  todos: Todo[];
  suggestions: TodaySuggestion[];
}

async function readJson<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`Request failed (${res.status})`);
  return res.json() as Promise<T>;
}

/** Brief and check-in open this view. Each control applies in one tap. */
export default function TodayScreen() {
  const [data, setData] = useState<TodayResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function reload() {
    const next = await readJson<TodayResponse>(await fetch("/api/today"));
    setData(next);
  }

  useEffect(() => {
    fetch("/api/today")
      .then(async (res) => {
        if (!res.ok) throw new Error(`Request failed (${res.status})`);
        return res.json() as Promise<TodayResponse>;
      })
      .then(setData)
      .catch(() => setError("Could not load today."));
  }, []);

  async function act(path: string, init?: RequestInit) {
    setError(null);
    const res = await fetch(path, init);
    if (!res.ok) {
      setError("That tap did not apply.");
      return;
    }
    await reload();
  }

  return (
    <div className={styles.screen}>
      <header className={styles.header}>
        <Link href="/">All</Link>
        <span>Today</span>
      </header>
      <RemindersButton />
      <main className={styles.list}>
        {error ? <p className={styles.note}>{error}</p> : null}
        {data && data.todos.length === 0 && data.suggestions.length === 0 ? (
          <p className={styles.empty}>Nothing for today.</p>
        ) : null}
        {data?.todos.map((todo) => {
          const due = formatDue(todo.dueDate);
          return (
            <section key={todo.id} className={styles.card}>
              <h2 className={styles.title}>{todo.title}</h2>
              <p className={styles.meta}>
                {todo.timeOfDay ? `Due ${todo.timeOfDay}` : due?.label ?? "Today"}
              </p>
              <div className={styles.actions}>
                <button type="button" onClick={() => void act(`/api/todos/${todo.id}`, {
                  method: "PATCH",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ status: "done" }),
                })}>
                  Done
                </button>
                <button type="button" onClick={() => void act(`/api/todos/${todo.id}/snooze`, { method: "POST" })}>
                  Snooze
                </button>
                <button type="button" onClick={() => void act(`/api/todos/${todo.id}/tomorrow`, { method: "POST" })}>
                  Tomorrow
                </button>
              </div>
            </section>
          );
        })}
        {data?.suggestions.map((suggestion) => (
          <section key={suggestion.id} className={styles.card}>
            <h2 className={styles.title}>{suggestion.title}</h2>
            <p className={styles.meta}>
              {suggestion.kind === "complete" ? "Mark done?" : "Delete?"}
            </p>
            <div className={styles.actions}>
              <button
                type="button"
                onClick={() => void act(`/api/suggestions/${suggestion.id}/accept`, { method: "POST" })}
              >
                {suggestion.kind === "complete" ? "Done" : "Delete"}
              </button>
              <button
                type="button"
                onClick={() => void act(`/api/suggestions/${suggestion.id}/decline`, { method: "POST" })}
              >
                Keep
              </button>
            </div>
          </section>
        ))}
      </main>
    </div>
  );
}
