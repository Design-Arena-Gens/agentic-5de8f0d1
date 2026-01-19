"use client";

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import styles from "./page.module.css";

declare global {
  interface Window {
    loadPyodide?: (config: { indexURL: string }) => Promise<PyodideInstance>;
  }
}

type PyProxy = {
  toJs: (options?: { create_proxies?: boolean }) => unknown;
  destroy?: () => void;
};

type PyodideCallable = {
  (argument?: unknown): PyProxy;
  destroy?: () => void;
};

type PyodideGlobals = {
  get: (name: string) => PyodideCallable;
};

type PyodideInstance = {
  runPythonAsync: (code: string) => Promise<unknown>;
  globals: PyodideGlobals;
};

type Sender = "user" | "assistant";

type Notification = {
  title: string;
  body: string;
  time: string;
};

type ChatMessage = {
  sender: Sender;
  text: string;
  timestamp: string;
  notifications?: Notification[];
};

type Task = {
  id: number;
  description: string;
  status: "pending" | "done";
  created_at: string;
};

type Note = {
  id: number;
  content: string;
  timestamp: string;
};

type Reminder = {
  id: number;
  content: string;
  trigger_at: string;
  created_at: string;
};

type Memory = {
  id: number;
  content: string;
  timestamp: string;
};

type AssistantState = {
  tasks: Task[];
  notes: Note[];
  reminders: Reminder[];
  memories: Memory[];
};

type PythonResponse = {
  response?: string;
  notifications?: Notification[];
  state?: AssistantState;
  timestamp?: string;
};

type PythonPollResponse = {
  notifications?: Notification[];
  state?: AssistantState;
  timestamp?: string;
};

type PyodideBundle = {
  pyodide: PyodideInstance;
  handleInput: PyodideCallable;
  pollReminders: PyodideCallable;
};

const PYODIDE_INDEX_URL = "https://cdn.jsdelivr.net/pyodide/v0.24.1/full/";
const PYTHON_SOURCE_PATH = "/jarvis.py";

async function initializePyodide(): Promise<PyodideBundle> {
  if (typeof window === "undefined") {
    throw new Error("Pyodide requires a browser environment.");
  }

  if (!window.loadPyodide) {
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = `${PYODIDE_INDEX_URL}pyodide.js`;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("Failed to load Pyodide runtime."));
      document.body.appendChild(script);
    });
  }

  const pyodide = await window.loadPyodide!({ indexURL: PYODIDE_INDEX_URL });
  const source = await fetch(PYTHON_SOURCE_PATH).then((res) => {
    if (!res.ok) {
      throw new Error("Unable to retrieve Python core script.");
    }
    return res.text();
  });
  await pyodide.runPythonAsync(source);
  const handleInput = pyodide.globals.get("handle_input");
  const pollReminders = pyodide.globals.get("poll_reminders");

  return { pyodide, handleInput, pollReminders };
}

const initialAssistantState: AssistantState = {
  tasks: [],
  notes: [],
  reminders: [],
  memories: [],
};

const initialMessage: ChatMessage = {
  sender: "assistant",
  text: "Jarvis systems online. Issue a directive to begin.",
  timestamp: new Date().toISOString(),
};

const quickActions = [
  "Operational briefing",
  "List tasks",
  "List notes",
  "Remind me to hydrate in 20 minutes",
  "Add task calibrate sensors",
  "Tell me a joke",
];

function formatTimestamp(timestamp: string) {
  return new Date(timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function formatAbsolute(timestamp: string) {
  return new Date(timestamp).toLocaleString();
}

export default function Home() {
  const [messages, setMessages] = useState<ChatMessage[]>([initialMessage]);
  const [assistantState, setAssistantState] = useState<AssistantState>(initialAssistantState);
  const [inputValue, setInputValue] = useState("");
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pyodideRef = useRef<PyodideInstance | null>(null);
  const handleRef = useRef<PyodideCallable | null>(null);
  const pollerRef = useRef<PyodideCallable | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const bundle = await initializePyodide();
        if (cancelled) {
          bundle.handleInput.destroy?.();
          bundle.pollReminders.destroy?.();
          return;
        }
        pyodideRef.current = bundle.pyodide;
        handleRef.current = bundle.handleInput;
        pollerRef.current = bundle.pollReminders;
        setLoading(false);
      } catch (runtimeError) {
        console.error(runtimeError);
        setError(runtimeError instanceof Error ? runtimeError.message : "Failed to initialize Jarvis core.");
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      handleRef.current?.destroy?.();
      pollerRef.current?.destroy?.();
      pyodideRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!pollerRef.current || loading) {
      return;
    }
    const interval = window.setInterval(() => {
      try {
        const poller = pollerRef.current;
        if (!poller) {
          return;
        }
        const resultProxy = poller();
        const result = resultProxy.toJs({ create_proxies: false }) as PythonPollResponse;
        resultProxy.destroy?.();
        if (result.state) {
          setAssistantState(result.state);
        }
        const notifications = result.notifications ?? [];
        if (notifications.length) {
          const digest = notifications
            .map((item) => `${item.title}: ${item.body} (${item.time})`)
            .join("\n");
          setMessages((prev) => [
            ...prev,
            {
              sender: "assistant",
              text: digest,
              timestamp: result.timestamp ?? new Date().toISOString(),
              notifications,
            },
          ]);
        }
      } catch (pollError) {
        console.error("Reminder poll failed", pollError);
      }
    }, 15000);

    return () => window.clearInterval(interval);
  }, [loading]);

  useEffect(() => {
    if (!logRef.current) {
      return;
    }
    logRef.current.scrollTo({ top: logRef.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  const sendMessage = async (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) {
      return;
    }
    const userMessage: ChatMessage = {
      sender: "user",
      text: trimmed,
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMessage]);
    setInputValue("");

    const callable = handleRef.current;
    if (!callable) {
      setMessages((prev) => [
        ...prev,
        {
          sender: "assistant",
          text: "Python core still booting. Give me a second.",
          timestamp: new Date().toISOString(),
        },
      ]);
      return;
    }

    setProcessing(true);
    try {
      const resultProxy = callable(trimmed);
      const result = resultProxy.toJs({ create_proxies: false }) as PythonResponse;
      resultProxy.destroy?.();
      if (result.state) {
        setAssistantState(result.state);
      }

      const assistantMessage: ChatMessage = {
        sender: "assistant",
        text: result.response ?? "Directive completed.",
        timestamp: result.timestamp ?? new Date().toISOString(),
        notifications: result.notifications ?? [],
      };
      setMessages((prev) => [...prev, assistantMessage]);
    } catch (runtimeError) {
      console.error(runtimeError);
      setMessages((prev) => [
        ...prev,
        {
          sender: "assistant",
          text: "System fault encountered while processing that command.",
          timestamp: new Date().toISOString(),
        },
      ]);
    } finally {
      setProcessing(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void sendMessage(inputValue);
  };

  const statusText = useMemo(() => {
    if (error) {
      return error;
    }
    if (loading) {
      return "Loading Python core…";
    }
    if (processing) {
      return "Processing directive…";
    }
    return "Standing by.";
  }, [error, loading, processing]);

  return (
    <div className={styles.wrapper}>
      <main className={styles.main}>
        <section className={styles.chatPanel}>
          <header className={styles.header}>
            <div>
              <h1>Jarvis Control Deck</h1>
              <p>Conversational assistant powered by Python running directly in your browser.</p>
            </div>
            <div className={styles.statusBadge}>{statusText}</div>
          </header>

          <div className={styles.chatLog} ref={logRef}>
            {messages.map((message, index) => (
              <article
                key={`${message.timestamp}-${index}`}
                className={message.sender === "user" ? styles.userBubble : styles.assistantBubble}
              >
                <div className={styles.messageHeader}>
                  <span>{message.sender === "user" ? "You" : "Jarvis"}</span>
                  <time>{formatTimestamp(message.timestamp)}</time>
                </div>
                <pre className={styles.messageBody}>{message.text}</pre>
                {message.notifications && message.notifications.length > 0 && (
                  <ul className={styles.notificationList}>
                    {message.notifications.map((notification, idx) => (
                      <li key={`${notification.title}-${idx}`}>
                        <strong>{notification.title}</strong>
                        <span>{notification.body}</span>
                        <em>{notification.time}</em>
                      </li>
                    ))}
                  </ul>
                )}
              </article>
            ))}
          </div>

          <form className={styles.commandBar} onSubmit={handleSubmit}>
            <input
              type="text"
              value={inputValue}
              placeholder="Issue a directive…"
              onChange={(event) => setInputValue(event.target.value)}
              disabled={loading || Boolean(error)}
            />
            <button type="submit" disabled={processing || loading || Boolean(error)}>
              {processing ? "Executing…" : "Send"}
            </button>
          </form>

          <div className={styles.quickActions}>
            {quickActions.map((action) => (
              <button
                key={action}
                type="button"
                onClick={() => void sendMessage(action)}
                disabled={loading || Boolean(error)}
              >
                {action}
              </button>
            ))}
          </div>
        </section>

        <aside className={styles.sidePanel}>
          <section>
            <h2>Task Queue</h2>
            {assistantState.tasks.length === 0 ? (
              <p className={styles.emptyState}>No tasks pending.</p>
            ) : (
              <ul className={styles.list}>
                {assistantState.tasks.map((task) => (
                  <li key={task.id} className={task.status === "done" ? styles.completed : undefined}>
                    <div>
                      <span>{task.description}</span>
                      <time>{formatAbsolute(task.created_at)}</time>
                    </div>
                    <span className={styles.badge}>{task.status === "done" ? "Done" : "Pending"}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <h2>Notes</h2>
            {assistantState.notes.length === 0 ? (
              <p className={styles.emptyState}>No notes recorded.</p>
            ) : (
              <ul className={styles.list}>
                {assistantState.notes.map((note) => (
                  <li key={note.id}>
                    <div>
                      <span>{note.content}</span>
                      <time>{formatAbsolute(note.timestamp)}</time>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <h2>Reminders</h2>
            {assistantState.reminders.length === 0 ? (
              <p className={styles.emptyState}>No reminders scheduled.</p>
            ) : (
              <ul className={styles.list}>
                {assistantState.reminders.map((reminder) => (
                  <li key={reminder.id}>
                    <div>
                      <span>{reminder.content}</span>
                      <time>Triggers at {formatAbsolute(reminder.trigger_at)}</time>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <h2>Memories</h2>
            {assistantState.memories.length === 0 ? (
              <p className={styles.emptyState}>No memories stored yet.</p>
            ) : (
              <ul className={styles.list}>
                {assistantState.memories.map((memory) => (
                  <li key={memory.id}>
                    <div>
                      <span>{memory.content}</span>
                      <time>{formatAbsolute(memory.timestamp)}</time>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </main>
    </div>
  );
}
