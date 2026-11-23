"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { saveContact } from "@/app/referral-actions";
import { SPECIALTIES, type Specialty } from "@/lib/referrals";

type Contact = { id: number; name: string; practiceName: string | null; specialty: string; phone: string | null; fax: string | null; email: string | null; address: string | null; npi: string | null; notes: string | null; active: boolean };
type Form = Omit<Contact, "id" | "specialty"> & { specialty: Specialty };
const EMPTY: Form = { name: "Dr. ", practiceName: "", specialty: "endodontist", phone: "", fax: "", email: "", address: "", npi: "", notes: "", active: true };

/** Specialists we send patients to and doctors who send patients to us. */
export function ContactsEditor({ contacts, sentTo, sentUs, year, canEdit }: { contacts: Contact[]; sentTo: Record<number, number>; sentUs: Record<number, number>; year: string; canEdit: boolean }) {
  const [editing, setEditing] = useState<{ id: number | null; f: Form } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setEditing((e) => e && { ...e, f: { ...e.f, [k]: v } });

  function save() {
    if (!editing) return;
    start(async () => {
      const r = await saveContact(editing.id, editing.f);
      if (r.ok) {
        setEditing(null);
        setError(null);
      } else setError(r.error);
    });
  }
  const field = (k: "practiceName" | "phone" | "fax" | "email" | "npi", label: string, cls = "") => (
    <label className={`flex flex-col gap-1 ${cls}`}>
      <span className="label">{label}</span>
      <input className="input" value={editing?.f[k] ?? ""} onChange={(e) => set(k, e.target.value)} />
    </label>
  );

  return (
    <div className="grid gap-4 p-6 xl:grid-cols-[3fr_2fr]">
      <div className="card h-fit overflow-x-auto">
        <div className="flex items-center border-b border-line px-4 py-2.5">
          <h2 className="text-[13px] font-semibold">Specialists &amp; doctors</h2>
          {canEdit && <button className="btn btn-sm ml-auto" onClick={() => { setEditing({ id: null, f: EMPTY }); setError(null); }}>+ Add</button>}
        </div>
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Specialty</th>
              <th>Contact</th>
              <th>Referrals</th>
              {canEdit && <th />}
            </tr>
          </thead>
          <tbody>
            {contacts.map((c) => (
              <tr key={c.id} className={`align-top ${c.active ? "" : "text-muted"}`}>
                <td>
                  <div className="font-medium">{c.name}{!c.active && <span className="ml-1.5 text-[11px] font-normal">(inactive)</span>}</div>
                  {c.practiceName && <div className="text-[11px] text-muted">{c.practiceName}</div>}
                </td>
                <td className="text-[12.5px]">{SPECIALTIES[c.specialty as Specialty] ?? c.specialty}</td>
                <td className="text-[12.5px]">
                  {c.phone && <div>{c.phone}</div>}
                  {c.fax && <div className="text-muted">Fax {c.fax}</div>}
                  {c.email && <div className="text-muted">{c.email}</div>}
                </td>
                <td className="text-[12.5px]">
                  {sentTo[c.id] ? <Link className="hover:underline" href={`/referrals?view=open&to=${c.id}`}>{sentTo[c.id]} sent in {year}</Link> : <span className="text-muted">none sent in {year}</span>}
                  {sentUs[c.id] ? <div className="text-[11px] text-accent">referred {sentUs[c.id]} patient{sentUs[c.id] === 1 ? "" : "s"} to us</div> : null}
                </td>
                {canEdit && <td className="text-right"><button className="text-xs text-accent underline" onClick={() => { setEditing({ id: c.id, f: { ...c, specialty: c.specialty as Specialty } }); setError(null); }}>Edit</button></td>}
              </tr>
            ))}
            {!contacts.length && <tr><td colSpan={canEdit ? 5 : 4} className="py-8 text-center text-muted">No specialists yet. Add the ones you refer to.</td></tr>}
          </tbody>
        </table>
      </div>

      {editing && (
        <div className="card h-fit p-4 text-[13px]">
          <h2 className="text-[13px] font-semibold">{editing.id ? "Edit" : "Add a specialist or doctor"}</h2>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <label className="col-span-2 flex flex-col gap-1">
              <span className="label">Name</span>
              <input className="input" value={editing.f.name} onChange={(e) => set("name", e.target.value)} />
            </label>
            {field("practiceName", "Practice")}
            <label className="flex flex-col gap-1">
              <span className="label">Specialty</span>
              <select className="input" value={editing.f.specialty} onChange={(e) => set("specialty", e.target.value as Specialty)}>
                {Object.entries(SPECIALTIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            {field("phone", "Phone")}
            {field("fax", "Fax")}
            {field("email", "Email")}
            {field("npi", "NPI")}
            <label className="col-span-2 flex flex-col gap-1">
              <span className="label">Address (printed on the letter)</span>
              <input className="input" value={editing.f.address ?? ""} onChange={(e) => set("address", e.target.value)} />
            </label>
            <label className="col-span-2 flex flex-col gap-1">
              <span className="label">Notes</span>
              <textarea className="input min-h-14" value={editing.f.notes ?? ""} placeholder="Takes which insurance, wait times, preferred way to send records" onChange={(e) => set("notes", e.target.value)} />
            </label>
            <label className="col-span-2 flex items-center gap-2">
              <input type="checkbox" checked={editing.f.active} onChange={(e) => set("active", e.target.checked)} /> Active
            </label>
          </div>
          {error && <p className="mt-3 text-danger">{error}</p>}
          <div className="mt-3 flex gap-2">
            <button className="btn btn-primary btn-sm" disabled={pending} onClick={save}>Save</button>
            <button className="btn btn-sm" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
