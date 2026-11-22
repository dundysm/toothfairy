"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { setFormsWithBooking } from "@/app/forms-actions";

type T = { id: number; name: string; version: number; requiresSignature: boolean; newPatient: boolean; active: boolean; questions: number };

export function FormsSettings({ templates, withBooking }: { templates: T[]; withBooking: boolean }) {
  const [on, setOn] = useState(withBooking);
  const [pending, start] = useTransition();
  return (
    <section className="card overflow-hidden">
      <div className="flex items-center border-b border-line px-4 py-2.5">
        <div>
          <h2 className="text-[13px] font-semibold">Patient forms</h2>
          <p className="mt-0.5 text-xs text-muted">What patients fill in on their phone or a front-desk tablet. Replace the sample privacy, consent and financial wording with your own.</p>
        </div>
        <Link className="btn btn-sm ml-auto" href="/settings/forms/new">+ New form</Link>
      </div>
      <label className="flex items-center gap-2 px-4 py-2.5 text-[13px]">
        <input type="checkbox" checked={on} disabled={pending} onChange={(e) => { const v = e.target.checked; setOn(v); start(async () => { await setFormsWithBooking(v); }); }} />
        Send new patients their forms when they book online
      </label>
      <table className="table">
        <thead>
          <tr><th>Form</th><th>Questions</th><th>Signed</th><th>New-patient set</th><th /></tr>
        </thead>
        <tbody>
          {templates.map((t) => (
            <tr key={t.id} className={t.active ? "" : "text-muted"}>
              <td className="font-medium">{t.name} <span className="text-[11px] font-normal text-muted">v{t.version}</span>{!t.active && <span className="chip ml-2 bg-slate-100 text-slate-500">Off</span>}</td>
              <td className="text-[12px]">{t.questions}</td>
              <td className="text-[12px]">{t.requiresSignature ? "Yes" : "—"}</td>
              <td className="text-[12px]">{t.newPatient ? "Yes" : "—"}</td>
              <td className="text-right"><Link className="text-xs text-accent underline" href={`/settings/forms/${t.id}`}>Edit</Link></td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
