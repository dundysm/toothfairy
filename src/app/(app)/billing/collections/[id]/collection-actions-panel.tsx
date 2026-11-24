"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { logCollectionContact, printCollectionLetters, recordAgencyPaymentAction, recordCollectionPromise, sendAccountToAgency, setCollectionStage, type CollectionResult } from "@/app/collection-actions";
import { LETTER_KEYS, LETTER_LABEL, type LetterKey, type Stage } from "@/lib/collections";
import { addDays } from "@/lib/dates";
import { money } from "@/lib/money";

type Tab = "log" | "promise" | "letter" | "agency";

export function CollectionActions({ guarantorId, stage, balanceCents, hasPlan, today, canPost, canWriteOff }: { guarantorId: number; stage: Stage | null; balanceCents: number; hasPlan: boolean; today: string; canPost: boolean; canWriteOff: boolean }) {
  const atAgency = stage === "agency";
  const tabs: [Tab, string][] = atAgency ? [["log", "Note"], ["agency", "Agency payment"]] : [["log", "Call / note"], ["promise", "Promise"], ["letter", "Letter"], ["agency", "Agency"]];
  const [tab, setTab] = useState<Tab>("log");
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const active = tabs.some(([t]) => t === tab) ? tab : "log";

  function run(fn: () => Promise<CollectionResult>, ok: string, after?: (r: CollectionResult) => void) {
    start(async () => {
      const r = await fn();
      setMsg(r.ok ? { ok: true, text: ok } : { ok: false, text: r.error });
      if (r.ok) after?.(r);
    });
  }

  if (!canPost) return <aside className="card h-fit p-4 text-[13px] text-muted">Your role can see collections but not work them.</aside>;

  return (
    <aside className="flex h-fit flex-col gap-4">
      <div className="card p-4">
        <div className={`mb-3 grid gap-1 rounded-md bg-bg p-1 ${tabs.length === 4 ? "grid-cols-4" : "grid-cols-2"}`}>
          {tabs.map(([t, label]) => (
            <button key={t} onClick={() => { setTab(t); setMsg(null); }} className={`rounded px-1.5 py-1 text-xs font-medium ${active === t ? "bg-panel shadow-sm" : "text-muted"}`}>{label}</button>
          ))}
        </div>
        {active === "log" && <LogForm atAgency={atAgency} today={today} pending={pending} onSubmit={(v) => run(() => logCollectionContact({ guarantorId, ...v }), "Logged")} />}
        {active === "promise" && <PromiseForm today={today} pending={pending} onSubmit={(v) => run(() => recordCollectionPromise({ guarantorId, ...v }), "Promise recorded")} />}
        {active === "letter" && (
          <LetterForm
            pending={pending}
            onSubmit={(letter) => run(() => printCollectionLetters({ guarantorIds: [guarantorId], letter }), "Letter logged — print it from the new tab", (r) => r.ok && r.url && window.open(r.url, "_blank"))}
          />
        )}
        {active === "agency" && !atAgency && (
          <AgencyForm balanceCents={balanceCents} hasPlan={hasPlan} canWriteOff={canWriteOff} pending={pending} onSubmit={(v) => run(() => sendAccountToAgency({ guarantorId, ...v }), "Sent to the agency")} />
        )}
        {active === "agency" && atAgency && <AgencyPaymentForm today={today} pending={pending} onSubmit={(v) => run(() => recordAgencyPaymentAction({ guarantorId, ...v }), "Payment posted")} />}
        {msg && <p className={`mt-2 text-[13px] ${msg.ok ? "text-accent" : "text-danger"}`}>{msg.text}</p>}
      </div>

      <div className="card flex flex-col gap-2 p-4 text-[13px]">
        <h2 className="font-semibold">Status</h2>
        {(stage === null || stage === "closed") && (
          <button className="btn btn-sm" disabled={pending} onClick={() => run(() => setCollectionStage({ guarantorId, stage: "working" }), "Now working this account")}>Start working this account</button>
        )}
        {stage === "working" && (
          <button className="btn btn-sm" disabled={pending} onClick={() => run(() => setCollectionStage({ guarantorId, stage: "final_notice", note: "Final notice given" }), "Marked final notice")}>Mark final notice given</button>
        )}
        {stage && stage !== "closed" && (
          <button
            className="btn btn-sm"
            disabled={pending}
            onClick={() => {
              const note = prompt(atAgency ? "Close this account? The agency is done with it (paid, settled or returned). Statements will start again if anything is still owed.\n\nNote:" : "Close this account? (Paid, on a plan, or settled.)\n\nNote:");
              if (note != null) run(() => setCollectionStage({ guarantorId, stage: "closed", note }), "Closed");
            }}
          >
            Close account
          </button>
        )}
        {!hasPlan && !atAgency && balanceCents > 0 && (
          <Link className="text-xs underline" href={`/patients/${guarantorId}?tab=ledger`}>Set up a payment plan from the ledger</Link>
        )}
      </div>
    </aside>
  );
}

function LogForm({ atAgency, today, pending, onSubmit }: { atAgency: boolean; today: string; pending: boolean; onSubmit: (v: { kind: "call" | "note"; body: string; nextActionOn: string }) => void }) {
  const [kind, setKind] = useState<"call" | "note">(atAgency ? "note" : "call");
  const [body, setBody] = useState("");
  const [next, setNext] = useState(atAgency ? "" : addDays(today, 7));
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ kind, body, nextActionOn: next });
        setBody("");
      }}
    >
      {!atAgency && (
        <div className="flex gap-3 text-[13px]">
          <label className="flex items-center gap-1.5"><input type="radio" checked={kind === "call"} onChange={() => setKind("call")} /> Call</label>
          <label className="flex items-center gap-1.5"><input type="radio" checked={kind === "note"} onChange={() => setKind("note")} /> Note</label>
        </div>
      )}
      <div>
        <label className="label" htmlFor="col-body">{kind === "call" ? "What happened" : "Note"}</label>
        <textarea id="col-body" className="input min-h-20" value={body} onChange={(e) => setBody(e.target.value)} placeholder={kind === "call" ? "e.g. Left voicemail; spoke to Ann, will pay Friday" : ""} required />
      </div>
      <div>
        <label className="label" htmlFor="col-next">Follow up on</label>
        <input id="col-next" type="date" className="input" min={today} value={next} onChange={(e) => setNext(e.target.value)} />
      </div>
      <button className="btn btn-primary" disabled={pending || body.trim().length < 2}>{pending ? "Saving…" : "Log it"}</button>
    </form>
  );
}

function PromiseForm({ today, pending, onSubmit }: { today: string; pending: boolean; onSubmit: (v: { amount: string; on: string; note: string }) => void }) {
  const [amount, setAmount] = useState("");
  const [on, setOn] = useState(addDays(today, 7));
  const [note, setNote] = useState("");
  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); onSubmit({ amount, on, note }); }}>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label" htmlFor="pr-amount">Amount</label>
          <input id="pr-amount" className="input" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} required />
        </div>
        <div>
          <label className="label" htmlFor="pr-on">By</label>
          <input id="pr-on" type="date" className="input" min={today} value={on} onChange={(e) => setOn(e.target.value)} required />
        </div>
      </div>
      <div>
        <label className="label" htmlFor="pr-note">Note</label>
        <input id="pr-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. after payday" />
      </div>
      <p className="text-[11px] text-muted">The list flags it as broken if payments since today don&apos;t reach the amount by that day.</p>
      <button className="btn btn-primary" disabled={pending}>{pending ? "Saving…" : "Record promise"}</button>
    </form>
  );
}

function LetterForm({ pending, onSubmit }: { pending: boolean; onSubmit: (l: LetterKey) => void }) {
  const [letter, setLetter] = useState<LetterKey>("reminder");
  return (
    <div className="flex flex-col gap-3">
      <div>
        <label className="label" htmlFor="col-letter">Letter</label>
        <select id="col-letter" className="input" value={letter} onChange={(e) => setLetter(e.target.value as LetterKey)}>
          {LETTER_KEYS.map((k) => <option key={k} value={k}>{LETTER_LABEL[k]}</option>)}
        </select>
      </div>
      {letter === "final" && <p className="text-[12px] text-warn">A final notice says the account may go to a collection agency, and marks it Final notice.</p>}
      <button className="btn btn-primary" disabled={pending} onClick={() => onSubmit(letter)}>{pending ? "Preparing…" : "Print letter"}</button>
    </div>
  );
}

function AgencyForm({ balanceCents, hasPlan, canWriteOff, pending, onSubmit }: { balanceCents: number; hasPlan: boolean; canWriteOff: boolean; pending: boolean; onSubmit: (v: { agencyName: string; writeOff: boolean }) => void }) {
  const [agencyName, setAgencyName] = useState("");
  const [writeOff, setWriteOff] = useState(canWriteOff);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (confirm(`Send this account (${money(balanceCents)} owed) to ${agencyName}?${writeOff ? `\n\n${money(balanceCents)} will be written off.` : ""}${hasPlan ? "\n\nThe payment plan will be cancelled." : ""}`)) onSubmit({ agencyName, writeOff });
      }}
    >
      <div>
        <label className="label" htmlFor="ag-name">Collection agency</label>
        <input id="ag-name" className="input" value={agencyName} onChange={(e) => setAgencyName(e.target.value)} required />
      </div>
      <label className="flex items-start gap-2 text-[13px]">
        <input type="checkbox" className="mt-0.5" checked={writeOff} disabled={!canWriteOff} onChange={(e) => setWriteOff(e.target.checked)} />
        <span>
          Write off the {money(balanceCents)} balance
          <span className="block text-[11px] text-muted">{canWriteOff ? "Usual: it comes off your A/R; anything the agency recovers is posted back." : "Writing off needs the billing role."}</span>
        </span>
      </label>
      <p className="text-[11px] text-muted">Statements and finance charges stop for this account{hasPlan ? ", and its payment plan is cancelled" : ""}. Send the agency their own copy of the account details.</p>
      <button className="btn btn-danger" disabled={pending || balanceCents <= 0}>{pending ? "Sending…" : "Send to agency"}</button>
    </form>
  );
}

function AgencyPaymentForm({ today, pending, onSubmit }: { today: string; pending: boolean; onSubmit: (v: { amount: string; receivedOn: string; reference: string }) => void }) {
  const [amount, setAmount] = useState("");
  const [receivedOn, setReceivedOn] = useState(today);
  const [reference, setReference] = useState("");
  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); onSubmit({ amount, receivedOn, reference }); setAmount(""); setReference(""); }}>
      <p className="text-[12px] text-muted">What the agency sent you (after their fee). If the balance was written off, the recovered amount is added back first, so the account stays at zero.</p>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label" htmlFor="ap-amount">Amount received</label>
          <input id="ap-amount" className="input" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} required />
        </div>
        <div>
          <label className="label" htmlFor="ap-date">Date</label>
          <input id="ap-date" type="date" className="input" max={today} value={receivedOn} onChange={(e) => setReceivedOn(e.target.value)} required />
        </div>
      </div>
      <div>
        <label className="label" htmlFor="ap-ref">Check # / remittance</label>
        <input id="ap-ref" className="input" value={reference} onChange={(e) => setReference(e.target.value)} />
      </div>
      <button className="btn btn-primary" disabled={pending}>{pending ? "Posting…" : "Post agency payment"}</button>
    </form>
  );
}
