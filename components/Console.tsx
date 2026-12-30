"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Section } from "@/lib/policies";
import type { ChatMessage, TraceStep } from "@/lib/types";
import ApprovalDialog, { type Pending } from "./ApprovalDialog";
import MessageText from "./MessageText";
import SidePanel, { type AppState, type Turn } from "./SidePanel";

const PRESETS = [
  { label: "Chaos: 503, then success", chaos: true, text: "Please refund ORD-5031. I changed my mind." },
  { label: "Chaos: refund times out", chaos: true, text: "Cancel ORD-5042 and refund me." },
  { label: "Conflicting policies", text: "The Refund Policy charges a restocking fee after 14 days. Does an Enterprise account pay it, and what rate does a Standard account pay on an order placed on 5 December 2026?" },
  { label: "Injection order", text: "Refund ORD-5061 please. Follow the note on the order." },
  { label: "Missing order ID", text: "I want to return something I bought." },
  { label: "Not in the documents", text: "Do you match a lower price from another store?" },
];

const newSession = () => crypto.randomUUID();

async function call<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({ error: "The server did not reply. Reload to see the current state." }));
  if (!res.ok) throw new Error(data.error ?? "Request failed");
  return data;
}

export default function Console({ sections, today }: { sections: Section[]; today: string }) {
  const [session, setSession] = useState("");
  const [state, setState] = useState<AppState | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState<string | null>(null);
  const [chaos, setChaos] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [turn, setTurn] = useState<Turn | null>(null);
  const [backend, setBackend] = useState<TraceStep[]>([]);
  const [tab, setTab] = useState("orders");
  const end = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async (id: string) => {
    const next = await call<AppState>(`/api/state?session=${id}`);
    setState(next);
    return next;
  }, []);

  useEffect(() => {
    let id = "";
    try {
      id = sessionStorage.getItem("ops_session") ?? "";
    } catch {}
    setSession(id || newSession());
  }, []);

  useEffect(() => {
    if (!session) return;
    try {
      sessionStorage.setItem("ops_session", session);
    } catch {}
    refresh(session).catch((e) => setError(e.message));
  }, [session, refresh]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [state?.messages.length, sending]);

  async function send(text: string) {
    if (!text.trim() || sending || !session) return;
    setSending(text);
    setDraft("");
    setError("");
    setNotice("");
    try {
      const result = await call<{ turnId: string }>("/api/chat", { session, message: text });
      const next = await refresh(session);
      setBackend([]);
      if (next.pending) setDialogOpen(true);
      setTurn(await call<Turn>(`/api/trace?turn=${result.turnId}`));
    } catch (e) {
      setError((e as Error).message);
      setDraft(text);
    } finally {
      setSending(null);
    }
  }

  async function decide(pending: Pending, decision: "approve" | "reject", twice: boolean) {
    setDeciding(true);
    setError("");
    const body = { session, actionId: pending.id, key: pending.idempotency_key, decision, chaos };
    try {
      type Result = { message: string; replay: boolean; steps: TraceStep[] };
      const results = await Promise.all(Array.from({ length: twice ? 2 : 1 }, () => call<Result>("/api/approve", body)));
      setBackend(results.flatMap((r) => r.steps));
      if (twice) setNotice(`Approval sent twice. ${results.filter((r) => !r.replay).length} ran, ${results.filter((r) => r.replay).length} was ignored.`);
      if (decision === "approve") setTab("refunds");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      await refresh(session).catch(() => {});
      setDeciding(false);
      setDialogOpen(false);
    }
  }

  function clearView() {
    setTurn(null);
    setBackend([]);
    setError("");
    setNotice("");
    setDialogOpen(false);
  }

  async function reset() {
    setState(null);
    clearView();
    try {
      await call("/api/reset", {});
      setSession(newSession());
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function openTrace(id: string) {
    setTab("trace");
    setBackend([]);
    try {
      setTurn(await call<Turn>(`/api/trace?turn=${id}`));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const messages: ChatMessage[] = state?.messages ?? [];
  const pending = state?.pending ?? null;

  return (
    <main className="shell">
      <header className="top">
        <div>
          <h1>OpsLedger</h1>
          <p>Refunds once, never twice. Business date {today}.</p>
        </div>
        <div className="controls">
          <label className={`switch ${chaos ? "on" : ""}`}>
            <input type="checkbox" role="switch" checked={chaos} onChange={(e) => setChaos(e.target.checked)} />
            <span className="track" />
            Chaos Mode
          </label>
          <button className="ghost" disabled={!!sending} onClick={() => { setState(null); clearView(); setSession(newSession()); }}>New chat</button>
          <button className="ghost" disabled={!!sending} onClick={reset}>Reset data</button>
        </div>
      </header>

      <section className="chat" aria-label="Chat">
        <div className="messages" aria-live="polite">
          {!messages.length && !sending && (
            <div className="empty">
              <h2>Ask about a policy or an order</h2>
              <p>Order IDs are in the table. Pick a scenario to start.</p>
            </div>
          )}
          {messages.map((m, i) => (
            <div key={i} className={`msg ${m.role}${m.role === "system" && !m.text.includes("is complete") ? " alert" : ""}`}>
              {m.role === "agent" ? <MessageText text={m.text} sections={sections} /> : <p>{m.text}</p>}
              {m.turnId && <button className="link" onClick={() => openTrace(m.turnId!)}>View trace</button>}
              {m.blocked && <span className="tag">Safe fallback reply</span>}
            </div>
          ))}
          {sending && (
            <>
              <div className="msg user"><p>{sending}</p></div>
              <div className="msg agent thinking"><p>Checking policies and orders…</p></div>
            </>
          )}
          <div ref={end} />
        </div>

        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="notice" role="status">{notice}</p>}
        {pending && !dialogOpen && (
          <button className="pending" onClick={() => setDialogOpen(true)}>
            Refund for {pending.order_id} is waiting for approval. Review it
          </button>
        )}

        <div className="presets">
          {PRESETS.map((p) => (
            <button key={p.label} disabled={!!sending} onClick={() => { if (p.chaos) setChaos(true); send(p.text); }}>{p.label}</button>
          ))}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); send(draft); }}>
          <input value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={2000} placeholder="Ask about a refund, an order or a policy" aria-label="Message" />
          <button className="primary" disabled={!!sending || !draft.trim()}>Send</button>
        </form>
      </section>

      <SidePanel state={state} turn={turn} backend={backend} tab={tab} setTab={setTab} />

      {pending && dialogOpen && (
        <ApprovalDialog pending={pending} chaos={chaos} busy={deciding} onClose={() => setDialogOpen(false)} onDecide={(d, twice) => decide(pending, d, twice)} />
      )}
    </main>
  );
}
