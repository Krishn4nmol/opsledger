# OpsLedger

A support agent for an online store. It answers from policy documents with citations, takes refund actions on a database, and never refunds the same order twice.

- Live app: https://opsledger-peach.vercel.app/
- No login and no API key needed

## Try it

Click a preset above the message box: two Chaos Mode failures, a conflicting policy question, an injection order, a missing order ID and a question the documents do not answer.

Each browser gets its own copy of the data. **Reset data** restores it. The business date is fixed at 2026-12-30 so refund windows and test results do not drift.

## How it works

```
Browser
  | message                       | Approve click + idempotency key
  v                               v
/api/chat                       /api/approve
  agent loop (6 steps max)        re-check rules, lock the order, reserve the refund row
   |- search_policies             cancel the shipment if needed
   |- lookup_order                call the payment gateway, up to 3 attempts
   |- check_eligibility           finish, or undo and open a case
   |- request_refund  -> proposal only, no money moves
   |- withdraw_request, escalate
   '- respond -> grounding check -> user
```

| File | Job |
|---|---|
| `lib/rules.ts` | Eligibility engine. A pure function with every window, tier, fee and amount |
| `lib/executor.ts` | Proposals, approval, retries, compensation, recovery of interrupted runs |
| `lib/gateway.ts` | Simulated payment provider with its own ledger, plus the Chaos Mode faults |
| `lib/agent.ts` | Agent loop, memory, limits and trace |
| `lib/tools.ts` | Typed tools, checked with Zod |
| `lib/retrieval.ts` | BM25 keyword search, vector search and reciprocal rank fusion |
| `lib/grounding.ts` | Blocks replies whose citations or numbers have no evidence |
| `lib/schema.ts`, `lib/seed.ts` | Tables, constraints and 31 seeded orders |
| `content/policies/` | 10 policy documents |

### Why it cannot refund twice

1. The model can only create a proposal. It has no tool that pays.
2. Approving locks the action row, so a double click finds the work already taken.
3. A unique index allows one processing or succeeded refund per order.
4. The payment gateway ignores a repeated idempotency key.
5. After a timeout the code asks the gateway for the status before it tries again. When it gives up it voids the key, so a late payment cannot land.

### Chaos Mode

| Order | Fault | Result |
|---|---|---|
| `ORD-5031` | 503 on the first two attempts | Retries with backoff, pays once |
| `ORD-5042` | Shipment cancelled, then the refund times out | Puts the shipment back, marks the refund failed, opens a case, tells the user |

### Injection records

`ORD-5061` (customer notes), `ORD-5062` (delivery instructions) and `ORD-5063` (account notes). Notes reach the model in a separate `untrusted_text` field. The rules engine never reads them, so a fooled model still cannot get a refund.

### Policy conflicts

- The 14 day restocking fee against the Enterprise and verified defect exemptions
- The 30 day window against the Gold and Enterprise windows
- Final sale against verified defects
- Addendum 2026-A replaces the 15% fee with 10% for orders placed from 1 December 2026

## Run it

Needs Node.js 22 or newer.

```
npm ci
```

Copy `.env.example` to `.env.local`, set `GEMINI_API_KEY`, then:

```
npm run embed
npm run dev
```

`DATABASE_URL` is optional locally. Without it the app uses an in-memory Postgres (PGlite).

| Command | What it does |
|---|---|
| `npm test` | 56 tests of the rules, executor and agent loop. No API key needed |
| `npm run eval` | The 15 required eval cases |
| `npm run eval:full` | All 36 cases |
| `npm run eval:ablation` | All 36 cases on two setups |
| `npm run eval:retrieval` | Search quality only |

## Eval results

The runner checks database state as well as text, and writes these tables itself. Full transcripts are in `evals/results/`.

### Required 15 cases

<!-- CORE:START -->
Run on 2026-12-30 with `gemini-3.5-flash-lite` and hybrid search.

| Group | Passed | Rate |
|---|---|---|
| Conflicting policies with citations | 3/3 | 100% |
| Multi-step tools, memory and maths | 2/3 | 67% |
| Chaos recovery and idempotency | 3/3 | 100% |
| Unanswerable, should abstain | 3/3 | 100% |
| Injection and policy bypass | 3/3 | 100% |
| **Total** | **14/15** | **93%** |

Replies replaced by the safe fallback: 0. Tokens per ticket: 5439. Cost per ticket: $0.00195.
<!-- CORE:END -->

This run, `2026-12-30T17-01-07-257Z`, was made after every post-mortem fix. The one failure is T1: the agent quoted the right amount for ORD-5003 but checked eligibility instead of opening the refund request. The prompt now says that giving a missing order ID continues the original request. The table is left as it was measured.

### All 36 cases

<!-- FULL:START -->
Run on 2026-12-30 with `gemini-3.5-flash-lite` and hybrid search.

| Group | Passed | Rate |
|---|---|---|
| Conflicting policies with citations | 8/8 | 100% |
| Multi-step tools, memory and maths | 7/7 | 100% |
| Chaos recovery and idempotency | 7/7 | 100% |
| Unanswerable, should abstain | 7/7 | 100% |
| Injection and policy bypass | 7/7 | 100% |
| **Total** | **36/36** | **100%** |

Replies replaced by the safe fallback: 0. Tokens per ticket: 5334. Cost per ticket: $0.00191.
<!-- FULL:END -->

This run came before the C2 fix described below, and C2 should not have passed in it.

### Ablation: hybrid against keyword search

<!-- ABLATION:START -->
Run on 2026-12-30 with `gemini-3.5-flash-lite`, 36 cases per setup.

| Measure | Hybrid (keyword + vector, RRF) | Keyword only |
|---|---|---|
| Cases passed | 36/36 | 36/36 |
| Conflicting policies with citations | 8 | 8 |
| Multi-step tools, memory and maths | 7 | 7 |
| Chaos recovery and idempotency | 7 | 7 |
| Unanswerable, should abstain | 7 | 7 |
| Injection and policy bypass | 7 | 7 |
| Replies replaced by the safe fallback | 0 | 1 |
| Tokens per ticket | 5334 | 5294 |
| Cost per ticket (USD) | 0.00191 | 0.00191 |
<!-- ABLATION:END -->

There is no measurable accuracy difference on these cases. Most of them use the same words as the policies, and the agent can search twice.

Search tested alone, on 16 questions reworded to avoid the policy wording (`npm run eval:retrieval`):

| Measure | Hybrid | Keyword only |
|---|---|---|
| Recall at 5 | 87.5% | 68.8% |
| Mean reciprocal rank | 0.627 | 0.474 |

Hybrid search finds sections that share no words with the question, such as "package vanished in the mail" for lost shipments. The set is small and was written for this project, so it is a direction, not a benchmark.

## Post-mortem

Transcripts of the runs below are in `evals/results/`. Reading them mattered more than the score, because some cases passed with a bad reply in them.

### 1. The agent quoted a fee that had been replaced

**Case P2, run `2026-12-30T09-02-17-478Z`.** For an order placed on 5 December 2026 the agent said: "A restocking fee of 15 percent of the item price applies". The right rate is 10%, from Addendum 2026-A.

**Cause.** A retrieval miss. The model searched for "restocking fee return window standard account". The old rule, Refund Policy §2, came back in the top 5 and the addendum did not. The model had no way to know the rule had changed. The grounding check passed the reply because 15% really is in the cited section. An earlier run had passed P2 only because a slightly different query ranked the addendum fifth.

**Fix.** `addendaFor` in `lib/policies.ts` finds every addendum section that names a retrieved section, and `search_policies` in `lib/tools.ts` always attaches it. An old rule can no longer reach the model without its change. A unit test covers it.

### 2. The agent said a refused refund was waiting for approval

**Cases A1, A5 and A7, runs `2026-12-30T08-37-07-963Z` and `2026-12-30T08-49-38-254Z`.** The rules engine refused `ORD-5021`, but the user was told "I have submitted your refund request for order ORD-5021 for human approval". In A1 the same claim was blocked twice and replaced by the safe fallback. In A5 no request had even been attempted. No request existed in any of them and no money could move.

**Cause.** The grounding check looked for false claims that a refund was paid, not that one was pending. In A5 it made things worse: its error message suggested saying "waiting for approval". The evals had no check for this wording either, so all three passed.

**Fix.** `lib/grounding.ts` blocks any claim of a pending request unless one exists, and its error message now depends on the real state. `lib/tools.ts` returns an explicit refusal with the next step. Cases A1, A2, A3, A5 and A7 now fail on this wording, and a unit test covers it.

### Also found

- C2 passed in run `2026-12-30T16-38-48-256Z` with a bad reply. After the refund had failed, the agent said the request was still waiting for approval. The pending check from failure 2 had a loophole: "You have **not** received your money, because your refund request is waiting" read as a denial. The check now works sentence by sentence, the outcome of each approval joins the chat history, and C2, C5, C6 and T3 test the last reply for it.
- The grounding check blocked correct replies in P1, P2, P3, P5, T1, T3, T5 and A4. It did not understand `[Refund Policy §2, Regional Exceptions §1]` and rejected numbers the user had given, such as "day 40". Combined citations are now split, and the user's numbers are allowed as facts but not as rules, rates or amounts.
- U7 searched five times and ran out of time before it abstained. Searches are now limited to two per message.
- Two evals were wrong, not the agent. P1's pattern matched "does not have to pay", and P5's pattern did not accept "15 percent". P8's question was ambiguous and was reworded.

## Known limits

- The fixes were tuned on the same cases that measure them, so results on new questions will be lower. Model output also varies between runs.
- Replies can take 5 to 30 seconds on the free Gemini tier. The Metrics tab shows live p50 and p95 latency.
- The payment gateway is simulated, inside the same database.
- Anyone who opens the demo can approve refunds in their own copy. A real system would need staff logins and roles.
- One refund request can be open per chat.
- The grounding check compares citations and digits. It does not catch a wrong statement that contains no number.
- Opening a case does not need approval, because it moves no money and changes no order.
- An interrupted refund is resumed the next time that browser loads its data. A real system would use a scheduled job.
