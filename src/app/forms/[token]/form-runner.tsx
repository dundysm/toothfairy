"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { confirmBirthDate, sendForm } from "../actions";
import { SignaturePad, type SignaturePadHandle } from "@/components/signature-pad";
import { BirthDateInput } from "@/components/birth-date-input";
import type { FormAnswers, FormField } from "@/lib/forms";

export function BirthDateGate({ token, practice }: { token: string; practice: string }) {
  const router = useRouter();
  const [dob, setDob] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <main className="mx-auto max-w-sm px-4 pt-16">
      <div className="card p-6">
        <p className="text-xs font-medium tracking-wide text-muted uppercase">{practice}</p>
        <h1 className="mt-2 text-[19px] font-semibold">Your forms</h1>
        <p className="mt-1 text-[14px] text-muted">To keep your information private, please confirm your date of birth.</p>
        <form
          className="mt-4"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const r = await confirmBirthDate(token, dob);
              if (r.ok) router.refresh();
              else setError(r.error ?? "That didn't work");
            });
          }}
        >
          <label className="label" htmlFor="dob">Date of birth</label>
          <BirthDateInput id="dob" value={dob} onChange={setDob} />
          {error && <p className="mt-2 text-[13px] text-danger" role="alert">{error}</p>}
          <button className="btn btn-primary mt-4 w-full py-2.5 text-[15px]" disabled={pending || !dob}>{pending ? "Checking…" : "Continue"}</button>
        </form>
      </div>
    </main>
  );
}

type RunnerForm = { id: number; name: string; description: string | null; fields: FormField[]; requiresSignature: boolean; done: boolean; initial: FormAnswers };

export function FormRunner({ token, practice, patientName, today, forms }: { token: string; practice: string; patientName: string; today: string; forms: RunnerForm[] }) {
  const [done, setDone] = useState<Set<number>>(new Set(forms.filter((f) => f.done).map((f) => f.id)));
  const remaining = forms.filter((f) => !done.has(f.id));
  const current = remaining[0];
  const step = forms.length - remaining.length + 1;

  if (!current) {
    return (
      <main className="mx-auto max-w-md px-4 pt-16 text-center">
        <div className="card p-6">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-accent-soft text-[22px] text-accent">✓</div>
          <h1 className="mt-3 text-[20px] font-semibold">All done — thank you!</h1>
          <p className="mt-1 text-[14px] text-muted">{practice} has your forms. You can close this page.</p>
        </div>
      </main>
    );
  }
  return (
    <main className="mx-auto max-w-2xl px-4 pt-6">
      <p className="text-xs font-medium tracking-wide text-muted uppercase">{practice} · forms for {patientName}</p>
      <div className="mt-2 flex items-center gap-2">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-line">
          <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${((step - 1) / forms.length) * 100}%` }} />
        </div>
        <span className="text-[12px] text-muted tabular-nums">{step} of {forms.length}</span>
      </div>
      <OneForm key={current.id} token={token} form={current} today={today} onDone={() => setDone((d) => new Set([...d, current.id]))} last={remaining.length === 1} />
    </main>
  );
}

function OneForm({ token, form, today, onDone, last }: { token: string; form: RunnerForm; today: string; onDone: () => void; last: boolean }) {
  const [answers, setAnswers] = useState<FormAnswers>(form.initial);
  const [signedName, setSignedName] = useState("");
  const [hasInk, setHasInk] = useState(false);
  const pad = useRef<SignaturePadHandle>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (id: string, v: string | string[]) => setAnswers((a) => ({ ...a, [id]: v }));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    start(async () => {
      const r = await sendForm(token, { templateId: form.id, answers, signature: form.requiresSignature ? (pad.current?.toDataURL() ?? null) : null, signedName: form.requiresSignature ? signedName : null });
      if (r.ok) {
        window.scrollTo({ top: 0 });
        onDone();
      } else setError(r.error);
    });
  }

  return (
    <form className="card mt-4 p-5" onSubmit={submit}>
      <h1 className="text-[19px] font-semibold">{form.name}</h1>
      {form.description && <p className="mt-0.5 text-[13px] text-muted">{form.description}</p>}
      <div className="mt-4 flex flex-col gap-4">
        {form.fields.map((f) => <FieldInput key={f.id} f={f} answers={answers} set={set} today={today} />)}
      </div>
      {form.requiresSignature && (
        <div className="mt-6 border-t border-line pt-4">
          <label className="label" htmlFor="signed-name">Type your full name</label>
          <input id="signed-name" className="input py-2" value={signedName} onChange={(e) => setSignedName(e.target.value)} autoComplete="name" />
          <div className="mt-3 flex items-center justify-between">
            <span className="label mb-0">Sign below</span>
            {hasInk && <button type="button" className="text-xs text-muted underline" onClick={() => pad.current?.clear()}>Clear</button>}
          </div>
          <SignaturePad ref={pad} onChange={setHasInk} />
          <p className="mt-1 text-[11px] text-muted">Signed {new Date(today + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" })}</p>
        </div>
      )}
      {error && <p className="mt-4 rounded-md bg-danger-soft px-3 py-2 text-[13px] text-danger" role="alert">{error}</p>}
      <button className="btn btn-primary mt-5 w-full py-2.5 text-[15px]" disabled={pending || (form.requiresSignature && (!hasInk || !signedName.trim()))}>
        {pending ? "Saving…" : last ? "Finish" : "Save and continue"}
      </button>
    </form>
  );
}

function FieldInput({ f, answers, set, today }: { f: FormField; answers: FormAnswers; set: (id: string, v: string | string[]) => void; today: string }) {
  const v = answers[f.id];
  const str = typeof v === "string" ? v : "";
  const label = (
    <span className="mb-1 block text-[14px] font-medium">
      {f.label}
      {f.required && <span className="text-danger"> *</span>}
    </span>
  );
  const help = f.help ? <span className="mt-1 block text-[12px] text-muted">{f.help}</span> : null;
  if (f.type === "heading") return <h2 className="-mb-1 border-b border-line pt-2 pb-1 text-[15px] font-semibold">{f.label}</h2>;
  if (f.type === "statement") return <p className="rounded-md bg-bg px-3 py-2.5 text-[13px] leading-relaxed">{f.label}</p>;
  if (f.type === "yesno") {
    return (
      <fieldset>
        <legend className="mb-1 text-[14px] font-medium">{f.label}{f.required && <span className="text-danger"> *</span>}</legend>
        <div className="flex gap-2">
          {["yes", "no"].map((opt) => (
            <label key={opt} className={`flex cursor-pointer items-center gap-2 rounded-md border px-4 py-2 text-[14px] ${str === opt ? "border-accent bg-accent-soft text-accent" : "border-line bg-panel"}`}>
              <input type="radio" className="sr-only" name={f.id} checked={str === opt} onChange={() => set(f.id, opt)} />
              {opt === "yes" ? "Yes" : "No"}
            </label>
          ))}
        </div>
        {f.details && str === "yes" && (
          <input className="input mt-2" placeholder="Please explain" value={typeof answers[`${f.id}__details`] === "string" ? (answers[`${f.id}__details`] as string) : ""} onChange={(e) => set(`${f.id}__details`, e.target.value)} aria-label={`${f.label} — details`} />
        )}
        {help}
      </fieldset>
    );
  }
  if (f.type === "choice") {
    return (
      <label className="block">
        {label}
        <select className="input py-2" value={str} onChange={(e) => set(f.id, e.target.value)}>
          <option value="">Choose…</option>
          {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
        {help}
      </label>
    );
  }
  if (f.type === "multi") {
    const list = Array.isArray(v) ? v : [];
    return (
      <fieldset>
        <legend className="mb-1 text-[14px] font-medium">{f.label}</legend>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {(f.options ?? []).map((o) => (
            <label key={o} className="flex items-center gap-2 text-[14px]">
              <input type="checkbox" checked={list.includes(o)} onChange={(e) => set(f.id, e.target.checked ? [...list, o] : list.filter((x) => x !== o))} />
              {o}
            </label>
          ))}
        </div>
        {help}
      </fieldset>
    );
  }
  if (f.type === "textarea") {
    return (
      <label className="block">
        {label}
        <textarea className="input py-2" rows={3} value={str} onChange={(e) => set(f.id, e.target.value)} />
        {help}
      </label>
    );
  }
  if (f.type === "date") {
    return (
      <div>
        {label}
        <BirthDateInput value={str} onChange={(iso) => set(f.id, iso)} max={today} />
        {help}
      </div>
    );
  }
  const type = f.type === "phone" ? "tel" : f.type === "email" ? "email" : "text";
  return (
    <label className="block">
      {label}
      <input className="input py-2" type={type} value={str} onChange={(e) => set(f.id, e.target.value)} autoComplete={f.maps === "firstName" ? "given-name" : f.maps === "lastName" ? "family-name" : f.maps === "email" ? "email" : f.maps === "phone" ? "tel" : f.maps === "address1" ? "street-address" : f.maps === "zip" ? "postal-code" : undefined} />
      {help}
    </label>
  );
}
