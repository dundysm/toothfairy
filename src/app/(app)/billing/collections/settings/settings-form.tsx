"use client";

import { useState, useTransition } from "react";
import { saveCollectionSettings } from "@/app/collection-actions";
import { DEFAULT_LETTERS, LETTER_KEYS, LETTER_LABEL, LETTER_TOKENS, type CollectionLetters } from "@/lib/collections";

export function CollectionSettingsForm({ afterDays, minCents, letters }: { afterDays: number; minCents: number; letters: CollectionLetters }) {
  const [days, setDays] = useState(String(afterDays));
  const [min, setMin] = useState((minCents / 100).toFixed(2));
  const [text, setText] = useState<CollectionLetters>(letters);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  function save() {
    start(async () => {
      const r = await saveCollectionSettings({ collectionAfterDays: Number(days), collectionMin: min, letters: text });
      setMsg(r.ok ? { ok: true, text: "Saved" } : { ok: false, text: r.error });
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <section className="card flex flex-col gap-3 p-4">
        <h2 className="text-[14px] font-semibold">Past-due list</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="cs-days">An account is past due when money is older than</label>
            <select id="cs-days" className="input" value={days} onChange={(e) => setDays(e.target.value)}>
              {[30, 60, 90, 120].map((d) => <option key={d} value={d}>{d} days</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="cs-min">…and that part is at least</label>
            <input id="cs-min" className="input" inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} />
          </div>
        </div>
        <p className="text-[12px] text-muted">Accounts behind on a payment plan are listed too. Insurance still expected never counts as past due.</p>
      </section>

      <section className="card flex flex-col gap-3 p-4">
        <h2 className="text-[14px] font-semibold">Letters</h2>
        <p className="text-[12px] text-muted">
          These words fill in for each account:{" "}
          {LETTER_TOKENS.map(([t, what], i) => (
            <span key={t}>
              <code className="rounded bg-bg px-1">{t}</code> {what}
              {i < LETTER_TOKENS.length - 1 ? ", " : "."}
            </span>
          ))}
        </p>
        {LETTER_KEYS.map((k) => (
          <div key={k} className="flex flex-col gap-1.5 border-t border-line pt-3">
            <div className="flex items-center gap-2">
              <h3 className="text-[13px] font-semibold">{LETTER_LABEL[k]}</h3>
              {(text[k].title !== DEFAULT_LETTERS[k].title || text[k].body !== DEFAULT_LETTERS[k].body) && (
                <button className="text-xs text-muted underline" onClick={() => setText({ ...text, [k]: DEFAULT_LETTERS[k] })}>Use the built-in wording</button>
              )}
            </div>
            <label className="sr-only" htmlFor={`cs-title-${k}`}>{LETTER_LABEL[k]} heading</label>
            <input id={`cs-title-${k}`} className="input" value={text[k].title} onChange={(e) => setText({ ...text, [k]: { ...text[k], title: e.target.value } })} />
            <label className="sr-only" htmlFor={`cs-body-${k}`}>{LETTER_LABEL[k]} text</label>
            <textarea id={`cs-body-${k}`} className="input min-h-40 font-[inherit] text-[13px]" value={text[k].body} onChange={(e) => setText({ ...text, [k]: { ...text[k], body: e.target.value } })} />
          </div>
        ))}
        <p className="text-[11px] text-muted">Collection letters must be truthful and can&apos;t threaten anything you don&apos;t intend to do. Some states have their own rules for creditors collecting their own debts.</p>
      </section>

      <div className="flex items-center gap-3">
        <button className="btn btn-primary" disabled={pending} onClick={save}>{pending ? "Saving…" : "Save"}</button>
        {msg && <span className={`text-[13px] ${msg.ok ? "text-accent" : "text-danger"}`}>{msg.text}</span>}
      </div>
    </div>
  );
}
