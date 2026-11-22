"use client";

import { useState } from "react";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * Month / day / year boxes for dates of birth. Native date pickers make people
 * scroll back decades on a phone; three boxes are quicker everywhere.
 * Calls onChange with "YYYY-MM-DD" once the date is complete and real, else "".
 */
export function BirthDateInput({ value, onChange, id, max }: { value: string; onChange: (iso: string) => void; id?: string; max?: string }) {
  const [y0, m0, d0] = /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split("-") : ["", "", ""];
  const [m, setM] = useState(m0 ? String(Number(m0)) : "");
  const [d, setD] = useState(d0 ? String(Number(d0)) : "");
  const [y, setY] = useState(y0);

  function emit(nm: string, nd: string, ny: string) {
    const mi = Number(nm);
    const di = Number(nd);
    const yi = Number(ny);
    if (!mi || !di || ny.length !== 4) return onChange("");
    const dt = new Date(Date.UTC(yi, mi - 1, di));
    if (dt.getUTCMonth() !== mi - 1 || dt.getUTCDate() !== di) return onChange("");
    const iso = `${ny}-${String(mi).padStart(2, "0")}-${String(di).padStart(2, "0")}`;
    onChange(max && iso > max ? "" : iso);
  }

  return (
    <div className="grid grid-cols-[1.6fr_0.8fr_1fr] gap-2">
      <select id={id} className="input py-2" value={m} onChange={(e) => { setM(e.target.value); emit(e.target.value, d, y); }} aria-label="Month" autoComplete="bday-month">
        <option value="">Month</option>
        {MONTHS.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
      </select>
      <input className="input py-2" inputMode="numeric" placeholder="Day" maxLength={2} value={d} onChange={(e) => { const v = e.target.value.replace(/\D/g, "").slice(0, 2); setD(v); emit(m, v, y); }} aria-label="Day" autoComplete="bday-day" />
      <input className="input py-2" inputMode="numeric" placeholder="Year" maxLength={4} value={y} onChange={(e) => { const v = e.target.value.replace(/\D/g, "").slice(0, 4); setY(v); emit(m, d, v); }} aria-label="Year" autoComplete="bday-year" />
    </div>
  );
}
