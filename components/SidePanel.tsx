"use client";

import { useEffect, useState } from "react";
import { inr } from "@/lib/money";
import type { ChatMessage, Escalation, Refund, TraceStep } from "@/lib/types";
import type { Pending } from "./ApprovalDialog";

export interface OrderRow {
  id: string; item: string; price_paise: number; shipping_paise: number; placed_on: string; status: string;
  name: string; tier: string; region: string; fraud_flag: boolean; shipment: string; delivered_on: string | null;
}
export interface AppState {
  messages: ChatMessage[];
  orders: OrderRow[];
  refunds: Refund[];
  escalations: Escalation[];
  pending: Pending | null;
}
export interface Turn {
  id: string; latency_ms: number; tokens_in: number; tokens_out: number; cost_usd: number; trace: TraceStep[];
}
interface Metrics {
  turns: number; tickets: number; p50: number | null; p95: number | null; tokens_per_ticket: number | null; cost_per_ticket: number | null;
}

const words = (s: string) => s.replace(/_/g, " ");
const Status = ({ value }: { value: string }) => <span className={`status ${value}`}>{words(value)}</span>;

function Trace({ steps }: { steps: TraceStep[] }) {
  return (
    <ol className="trace">
      {steps.map((s, i) => {
        const chunks = (s.output as { chunks?: { ref: string; rrf: number; keyword: number; vector: number | null }[] } | undefined)?.chunks;
        return (
          <li key={i} className={s.type}>
            <div className="step">
              <b>{words(s.type)}</b> <span>{words(s.name)}</span>
              <span className="num">{s.ms} ms{s.retries ? `, ${s.retries} retries` : ""}{s.tokens ? `, ${s.tokens.in}/${s.tokens.out} tokens` : ""}</span>
            </div>
            {chunks && (
              <table>
                <thead><tr><th>Section</th><th>Fused</th><th>Keyword</th><th>Vector</th></tr></thead>
                <tbody>{chunks.map((c) => <tr key={c.ref}><td>{c.ref}</td><td>{c.rrf}</td><td>{c.keyword}</td><td>{c.vector ?? "none"}</td></tr>)}</tbody>
              </table>
            )}
            <details><summary>JSON</summary><pre>{JSON.stringify({ input: s.input, output: s.output }, null, 2)}</pre></details>
          </li>
        );
      })}
    </ol>
  );
}

function MetricsView({ version }: { version: string }) {
  const [m, setM] = useState<Metrics | null>(null);
  useEffect(() => {
    fetch("/api/metrics").then((r) => (r.ok ? r.json() : null)).then(setM).catch(() => {});
  }, [version]);
  if (!m) return <p className="hint">Loading metrics…</p>;
  if (!m.turns) return <p className="hint">No messages yet. Metrics appear after the first reply.</p>;
  const rows = [
    ["Latency p50", `${((m.p50 ?? 0) / 1000).toFixed(2)} s`],
    ["Latency p95", `${((m.p95 ?? 0) / 1000).toFixed(2)} s`],
    ["Tokens per ticket", Math.round(m.tokens_per_ticket ?? 0).toLocaleString("en-IN")],
    ["Cost per ticket", `$${(m.cost_per_ticket ?? 0).toFixed(5)}`],
    ["Replies measured", String(m.turns)],
    ["Tickets", String(m.tickets)],
  ];
  return (
    <>
      <dl className="metrics">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      <p className="hint">One ticket is one chat. Covers the last 500 replies from all visitors. Cost uses paid-tier list prices.</p>
    </>
  );
}

export default function SidePanel({ state, turn, backend, tab, setTab }: {
  state: AppState | null; turn: Turn | null; backend: TraceStep[]; tab: string; setTab: (t: string) => void;
}) {
  const tabs = [["orders", "Orders"], ["refunds", "Refunds"], ["cases", "Cases"], ["trace", "Trace"], ["metrics", "Metrics"]];
  return (
    <section className="panel" aria-label="Data">
      <nav>
        {tabs.map(([id, label]) => (
          <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>
            {label}{id === "cases" && state?.escalations.length ? ` (${state.escalations.length})` : ""}
          </button>
        ))}
      </nav>
      <div className="body">
        {!state && tab !== "metrics" && <p className="hint">Loading data…</p>}
        {state && tab === "orders" && (
          <table>
            <thead><tr><th>Order</th><th>Item</th><th>Account</th><th className="r">Price</th><th>Shipment</th><th>Order status</th></tr></thead>
            <tbody>
              {state.orders.map((o) => (
                <tr key={o.id}>
                  <td className="id">{o.id}</td>
                  <td>{o.item}<small>Placed {o.placed_on}</small></td>
                  <td>{o.name}<small>{o.tier}, {o.region}{o.fraud_flag ? ", fraud flag" : ""}</small></td>
                  <td className="r">{inr(o.price_paise)}<small>+ {inr(o.shipping_paise)}</small></td>
                  <td><Status value={o.shipment} /><small>{o.delivered_on ?? ""}</small></td>
                  <td><Status value={o.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {state && tab === "refunds" && (
          <table>
            <thead><tr><th>Refund</th><th>Order</th><th className="r">Amount</th><th>Status</th><th>Date</th></tr></thead>
            <tbody>
              {state.refunds.map((r) => (
                <tr key={r.id}><td className="id">{r.id}</td><td className="id">{r.order_id}</td><td className="r">{inr(r.amount_paise)}</td><td><Status value={r.status} /></td><td>{r.created_on}</td></tr>
              ))}
            </tbody>
          </table>
        )}
        {state && tab === "cases" && (
          state.escalations.length ? (
            <ul className="cases">
              {state.escalations.map((e) => <li key={e.id}><b>{e.id}</b> {words(e.kind)}{e.order_id ? `, ${e.order_id}` : ""}<p>{e.summary}</p></li>)}
            </ul>
          ) : <p className="hint">No open cases. Escalated tickets appear here.</p>
        )}
        {tab === "trace" && (
          <>
            {backend.length > 0 && <><h3>Refund execution</h3><Trace steps={backend} /></>}
            {turn ? (
              <>
                <h3>Agent reply</h3>
                <p className="hint">{(turn.latency_ms / 1000).toFixed(2)} s, {turn.tokens_in} tokens in, {turn.tokens_out} out, ${turn.cost_usd.toFixed(5)}</p>
                <Trace steps={turn.trace} />
              </>
            ) : !backend.length && <p className="hint">Send a message to see each step the agent takes.</p>}
          </>
        )}
        {tab === "metrics" && <MetricsView version={turn?.id ?? ""} />}
      </div>
    </section>
  );
}
