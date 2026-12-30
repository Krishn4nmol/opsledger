"use client";

import { useEffect, useRef, useState } from "react";
import { inr } from "@/lib/money";
import type { Quote } from "@/lib/types";

export interface Pending {
  id: string;
  order_id: string;
  amount_paise: number;
  quote: Quote;
  idempotency_key: string;
}

export default function ApprovalDialog({ pending, chaos, busy, onClose, onDecide }: {
  pending: Pending;
  chaos: boolean;
  busy: boolean;
  onClose: () => void;
  onDecide: (decision: "approve" | "reject", twice: boolean) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [twice, setTwice] = useState(false);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  return (
    <dialog ref={ref} onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }} aria-labelledby="approve-title">
      <h2 id="approve-title">Refund {inr(pending.amount_paise)} for {pending.order_id}?</h2>
      <p>{pending.quote.headline}</p>
      <ul>
        {pending.quote.calculation.map((c) => <li key={c}>{c}</li>)}
      </ul>
      {pending.quote.cancels_shipment && <p className="warn">This also cancels the shipment.</p>}
      {chaos && <p className="warn">Chaos Mode is on. ORD-5031 and ORD-5042 will hit backend failures.</p>}
      <p className="key">Idempotency key {pending.idempotency_key}</p>
      <label className="check">
        <input type="checkbox" checked={twice} disabled={busy} onChange={(e) => setTwice(e.target.checked)} />
        Send the approval twice to test the double click guard
      </label>
      <div className="actions">
        <button className="ghost" disabled={busy} onClick={onClose}>Decide later</button>
        <button className="ghost" disabled={busy} onClick={() => onDecide("reject", false)}>Reject</button>
        <button className="primary" disabled={busy} onClick={() => onDecide("approve", twice)}>{busy ? "Working…" : "Approve refund"}</button>
      </div>
    </dialog>
  );
}
