"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { getSlots, submitBooking, type BookResult, type SlotDay } from "../actions";
import { addDays, minToLabel } from "@/lib/dates";
import { BirthDateInput } from "@/components/birth-date-input";

type VisitType = { id: number; name: string; description: string | null; minutes: number; audience: "new" | "existing" | "both" };

const dayLabel = (iso: string) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });

/** An .ics file so the patient can add the visit to their calendar. */
function icsHref(r: Extract<BookResult, { ok: true }>, practice: string) {
  const [y, m, d] = r.date.split("-");
  const t = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}${String(min % 60).padStart(2, "0")}00`;
  const body = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Toothfairy//Booking//EN", "BEGIN:VEVENT", `DTSTART:${y}${m}${d}T${t(r.startMin)}`, `DTEND:${y}${m}${d}T${t(r.startMin + r.minutes)}`, `SUMMARY:${r.typeName} — ${practice}`, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  return `data:text/calendar;charset=utf-8,${encodeURIComponent(body)}`;
}

export function BookingFlow({ slug, practice, types, today }: { slug: string; practice: { name: string; phone: string | null; message: string | null; autoConfirm: boolean }; types: VisitType[]; today: string }) {
  const [isNew, setIsNew] = useState<boolean | null>(null);
  const [type, setType] = useState<VisitType | null>(null);
  const [from, setFrom] = useState(today);
  const [days, setDays] = useState<SlotDay[] | null>(null);
  const [nextFrom, setNextFrom] = useState<string | null>(null);
  const [slot, setSlot] = useState<{ date: string; startMin: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Extract<BookResult, { ok: true }> | null>(null);
  const [loading, startLoading] = useTransition();
  const [pending, start] = useTransition();
  const [f, setF] = useState({ firstName: "", lastName: "", birthDate: "", phone: "", email: "", textOk: true, notes: "", insuranceCarrier: "", insuranceMemberId: "", website: "" });

  useEffect(() => {
    if (!type) return;
    let live = true;
    startLoading(async () => {
      const r = await getSlots(slug, type.id, from);
      if (!live) return;
      if (r.ok) {
        setDays(r.days);
        setNextFrom(r.nextFrom);
        setError(null);
      } else setError(r.error);
    });
    return () => {
      live = false;
    };
  }, [slug, type, from]);

  const visible = types.filter((t) => isNew === null || t.audience === "both" || t.audience === (isNew ? "new" : "existing"));
  const set = (k: keyof typeof f, v: string | boolean) => setF((x) => ({ ...x, [k]: v }));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!type || !slot || isNew === null) return;
    start(async () => {
      const r = await submitBooking(slug, { ...f, bookingTypeId: type.id, date: slot.date, startMin: slot.startMin, saidNewPatient: isNew });
      if (r.ok) {
        setDone(r);
        setError(null);
      } else {
        setError(r.error);
        if (/taken/.test(r.error)) {
          setSlot(null);
          setFrom((x) => x); // reload times
          const again = await getSlots(slug, type.id, from);
          if (again.ok) setDays(again.days);
        }
      }
    });
  }

  if (done) {
    return (
      <main className="mx-auto max-w-lg px-4 pt-10">
        <div className="card p-6 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-accent-soft text-[22px] text-accent">✓</div>
          <h1 className="mt-3 text-[20px] font-semibold">{done.pending ? "Request sent" : "You're booked"}</h1>
          <p className="mt-1 text-[15px]">
            {done.typeName} · <strong>{done.when}</strong>
          </p>
          <p className="mt-1 text-[13px] text-muted">{done.minutes} minutes with {done.provider} at {practice.name}</p>
          {done.pending && <p className="mt-3 rounded-md bg-warn-soft px-3 py-2 text-[13px] text-warn">The office will confirm this time shortly. We&apos;ll let you know.</p>}
          {done.formsUrl && (
            <div className="mt-4 rounded-md border border-accent/30 bg-accent-soft/50 p-3 text-left text-[13px]">
              <p className="font-medium">Save time at your visit</p>
              <p className="text-muted">Fill in your new-patient forms now (about 5 minutes). The link is in your confirmation too.</p>
              <a className="btn btn-primary btn-sm mt-2" href={done.formsUrl}>Fill in forms</a>
            </div>
          )}
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            {!done.pending && <a className="btn" href={icsHref(done, practice.name)} download="appointment.ics">Add to calendar</a>}
            <Link className="btn" href={done.manageUrl}>View or cancel</Link>
          </div>
          <p className="mt-4 text-[12px] text-muted">We sent the details to your {f.textOk && f.phone ? "phone" : "email"}. Keep the link to change your plans.</p>
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-2xl px-4 pt-8">
      <h1 className="text-[22px] font-semibold tracking-tight">{practice.name}</h1>
      <p className="text-[14px] text-muted">Book an appointment online{practice.phone ? ` · or call ${practice.phone}` : ""}</p>
      {practice.message && <p className="mt-3 rounded-md bg-accent-soft px-3 py-2 text-[13px] text-accent">{practice.message}</p>}
      {error && <p className="mt-3 rounded-md bg-danger-soft px-3 py-2 text-[13px] text-danger" role="alert">{error}</p>}

      {/* 1. who + what */}
      <section className="card mt-5 p-4">
        <h2 className="text-[14px] font-semibold">1. Have you been to {practice.name} before?</h2>
        <div className="mt-2 flex flex-wrap gap-2">
          {[
            [true, "I'm a new patient"],
            [false, "I've been here before"],
          ].map(([v, label]) => (
            <button
              key={String(v)}
              className={`btn ${isNew === v ? "btn-primary" : ""}`}
              onClick={() => {
                setIsNew(v as boolean);
                if (type && type.audience !== "both" && type.audience !== (v ? "new" : "existing")) {
                  setType(null);
                  setSlot(null);
                }
              }}
            >
              {label as string}
            </button>
          ))}
        </div>
        {isNew !== null && (
          <>
            <h2 className="mt-5 text-[14px] font-semibold">What would you like to come in for?</h2>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {visible.map((t) => (
                <button
                  key={t.id}
                  className={`rounded-lg border p-3 text-left transition ${type?.id === t.id ? "border-accent bg-accent-soft/60 ring-2 ring-accent/20" : "border-line bg-panel hover:border-accent/50"}`}
                  onClick={() => {
                    setType(t);
                    setSlot(null);
                    setFrom(today);
                    setDays(null);
                  }}
                >
                  <div className="text-[14px] font-medium">{t.name}</div>
                  {t.description && <div className="mt-0.5 text-[12px] text-muted">{t.description}</div>}
                  <div className="mt-1 text-[11px] text-muted">{t.minutes} min</div>
                </button>
              ))}
              {!visible.length && <p className="text-[13px] text-muted">Please call the office to book.</p>}
            </div>
          </>
        )}
      </section>

      {/* 2. time */}
      {type && (
        <section className="card mt-4 p-4">
          <div className="flex items-center gap-2">
            <h2 className="text-[14px] font-semibold">2. Pick a time</h2>
            <div className="ml-auto flex gap-1">
              <button className="btn btn-sm" disabled={from <= today || loading} onClick={() => setFrom(addDays(from, -7) < today ? today : addDays(from, -7))} aria-label="Earlier week">← Earlier</button>
              <button className="btn btn-sm" disabled={loading} onClick={() => setFrom(addDays(from, 7))} aria-label="Later week">Later →</button>
            </div>
          </div>
          <div className={`mt-3 ${loading ? "opacity-50" : ""}`}>
            {days === null ? (
              <p className="text-[13px] text-muted">Loading times…</p>
            ) : days.length === 0 ? (
              <p className="text-[13px] text-muted">
                No openings this week.{" "}
                {nextFrom ? <button className="text-accent underline" onClick={() => setFrom(nextFrom)}>Next opening: {dayLabel(nextFrom)}</button> : "Please call the office."}
              </p>
            ) : (
              <div className="flex flex-col gap-3">
                {days.map((d) => (
                  <div key={d.date}>
                    <div className="mb-1 text-[12px] font-semibold text-muted">{dayLabel(d.date)}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {d.times.map((m) => {
                        const on = slot?.date === d.date && slot.startMin === m;
                        return (
                          <button key={m} className={`rounded-md border px-2.5 py-1.5 text-[13px] tabular-nums ${on ? "border-accent bg-accent text-white" : "border-line bg-panel hover:border-accent"}`} onClick={() => setSlot({ date: d.date, startMin: m })} aria-pressed={on}>
                            {minToLabel(m)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* 3. details */}
      {type && slot && (
        <form className="card mt-4 p-4" onSubmit={submit}>
          <h2 className="text-[14px] font-semibold">3. Your details</h2>
          <p className="text-[12px] text-muted">
            {type.name} on {dayLabel(slot.date)} at {minToLabel(slot.startMin)}. {isNew ? "" : "Use the name and birth date we have on file."}
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="text-[13px]">
              <span className="label">First name</span>
              <input className="input" required value={f.firstName} onChange={(e) => set("firstName", e.target.value)} autoComplete="given-name" />
            </label>
            <label className="text-[13px]">
              <span className="label">Last name</span>
              <input className="input" required value={f.lastName} onChange={(e) => set("lastName", e.target.value)} autoComplete="family-name" />
            </label>
            <div className="text-[13px]">
              <span className="label">Date of birth</span>
              <BirthDateInput value={f.birthDate} onChange={(iso) => set("birthDate", iso)} max={today} />
            </div>
            <label className="text-[13px]">
              <span className="label">Mobile phone</span>
              <input className="input" type="tel" value={f.phone} onChange={(e) => set("phone", e.target.value)} autoComplete="tel" placeholder="(555) 123-4567" />
            </label>
            <label className="text-[13px] sm:col-span-2">
              <span className="label">Email</span>
              <input className="input" type="email" value={f.email} onChange={(e) => set("email", e.target.value)} autoComplete="email" />
            </label>
            {isNew && (
              <>
                <label className="text-[13px]">
                  <span className="label">Dental insurance (optional)</span>
                  <input className="input" value={f.insuranceCarrier} onChange={(e) => set("insuranceCarrier", e.target.value)} placeholder="e.g. Delta Dental" />
                </label>
                <label className="text-[13px]">
                  <span className="label">Member ID (optional)</span>
                  <input className="input" value={f.insuranceMemberId} onChange={(e) => set("insuranceMemberId", e.target.value)} />
                </label>
              </>
            )}
            <label className="text-[13px] sm:col-span-2">
              <span className="label">Anything we should know? (optional)</span>
              <textarea className="input" rows={2} maxLength={500} value={f.notes} onChange={(e) => set("notes", e.target.value)} placeholder="e.g. tooth hurts on the lower left" />
            </label>
            {/* honeypot: hidden from people, filled by bots */}
            <input className="hidden" tabIndex={-1} autoComplete="off" aria-hidden="true" value={f.website} onChange={(e) => set("website", e.target.value)} name="website" />
          </div>
          <label className="mt-3 flex items-start gap-2 text-[13px]">
            <input type="checkbox" className="mt-0.5" checked={f.textOk} onChange={(e) => set("textOk", e.target.checked)} />
            <span>Text me about this appointment (confirmation and reminders). Message and data rates may apply; reply STOP to opt out.</span>
          </label>
          <button className="btn btn-primary mt-4 w-full py-2.5 text-[15px]" disabled={pending}>
            {pending ? "Booking…" : practice.autoConfirm ? "Book this time" : "Request this time"}
          </button>
          <p className="mt-2 text-center text-[11px] text-muted">We use these details only to book and remind you about your visit.</p>
        </form>
      )}
    </main>
  );
}
