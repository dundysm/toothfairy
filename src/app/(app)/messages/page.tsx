import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { NoAccess } from "@/components/no-access";
import { listConversations, type ConversationFilter, type ConversationRow, type ThreadMessage } from "@/db/texting";
import { isDevOutbox } from "@/jobs/transport";
import { formatDate, localISODate, minToLabel } from "@/lib/dates";
import { DEFAULT_QUICK_REPLIES, formatPhone, maybeMeantAppointment } from "@/lib/texting";
import { getContext, type Ctx } from "@/lib/session";
import { conversationDetail, conversationForPatient, type ThreadPatient } from "@/server/messages";
import { AutoRefresh, Composer, LinkPatient, MarkRead, NewText, SimulateReply, ThreadActions, ThreadScroll } from "./messages-client";

export const metadata: Metadata = { title: "Messages" };

export default function MessagesPage({ searchParams }: PageProps<"/messages">) {
  return (
    <Suspense fallback={<div className="p-6 text-muted">Loading messages…</div>}>
      <Messages searchParams={searchParams} />
    </Suspense>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const FILTERS: { key: ConversationFilter; label: string }[] = [
  { key: "open", label: "Needs reply" },
  { key: "unread", label: "Unread" },
  { key: "done", label: "Done" },
  { key: "all", label: "All" },
];

function href(base: { show: ConversationFilter; q: string }, extra: Record<string, string | number | undefined>) {
  const p = new URLSearchParams();
  if (base.show !== "open") p.set("show", base.show);
  if (base.q) p.set("q", base.q);
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return `/messages${s ? `?${s}` : ""}`;
}

async function Messages({ searchParams }: { searchParams: PageProps<"/messages">["searchParams"] }) {
  const sp = await searchParams;
  const ctx = await getContext();
  if (!ctx.can("messages.send")) return <NoAccess role={ctx.user.role} what="patient messages" />;
  const show = (FILTERS.find((f) => f.key === one(sp.show))?.key ?? "open") as ConversationFilter;
  const q = one(sp.q)?.trim() ?? "";
  const base = { show, q };
  let selectedId = Number(one(sp.c)) || null;
  const patientId = Number(one(sp.patient)) || null;
  const starting = patientId ? await conversationForPatient(ctx, patientId) : null;
  if (starting?.conversationId) selectedId = starting.conversationId;
  const conversations = await listConversations(ctx.db, ctx.practiceId, { show, q });
  const dev = isDevOutbox("sms");

  return (
    <div className="flex h-screen min-h-0 flex-col">
      <AutoRefresh seconds={15} />
      <header className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-5 py-3">
        <h1 className="text-[17px] font-semibold tracking-tight">Messages</h1>
        <span className="text-[12px] text-muted">
          Texts with patients. Replies to reminders land here.
          {ctx.practice.smsNumber ? <> Texting number {formatPhone(ctx.practice.smsNumber)}.</> : null}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {ctx.can("practice.manage") && <Link href="/settings#texting" className="text-[12px] text-muted hover:text-ink hover:underline">Texting settings</Link>}
          <NewText />
        </div>
      </header>
      {dev && (
        <div className="border-b border-warn/30 bg-warn-soft px-5 py-1.5 text-[12px] text-warn">
          <strong>Dev outbox:</strong> no texting provider is connected, so nothing reaches a phone. Use “Simulate a patient reply” under a conversation to try replies.
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <aside className={`flex w-full min-w-0 flex-col border-r border-line bg-panel md:w-80 md:shrink-0 ${selectedId || starting ? "hidden md:flex" : "flex"}`}>
          <div className="flex gap-1 border-b border-line px-3 pt-2">
            {FILTERS.map((f) => (
              <Link key={f.key} href={href({ ...base, show: f.key }, {})} className={`-mb-px border-b-2 px-2 pb-1.5 text-[12px] font-medium ${f.key === show ? "border-accent text-ink" : "border-transparent text-muted hover:text-ink"}`}>
                {f.label}
              </Link>
            ))}
          </div>
          <form className="border-b border-line p-2" action="/messages">
            {show !== "open" && <input type="hidden" name="show" value={show} />}
            <input name="q" defaultValue={q} placeholder="Search name or number" className="input w-full" aria-label="Search conversations" />
          </form>
          <ul className="min-h-0 flex-1 divide-y divide-line overflow-auto">
            {conversations.map((c) => (
              <ConversationItem key={c.id} c={c} active={c.id === selectedId} href={href(base, { c: c.id })} tz={ctx.practice.timezone} today={ctx.today} />
            ))}
            {!conversations.length && (
              <li className="px-4 py-8 text-center text-[13px] text-muted">
                {q ? "No conversations match." : show === "open" ? "Nothing waiting for a reply." : show === "unread" ? "No unread texts." : "No conversations yet."}
              </li>
            )}
          </ul>
        </aside>
        <section className={`min-w-0 flex-1 flex-col bg-bg ${selectedId || starting ? "flex" : "hidden md:flex"}`}>
          {selectedId ? (
            <Thread ctx={ctx} id={selectedId} back={href(base, {})} dev={dev} />
          ) : starting ? (
            <NewThread ctx={ctx} start={starting} patientId={patientId!} back={href(base, {})} />
          ) : (
            <div className="m-auto max-w-sm p-6 text-center text-[13px] text-muted">Pick a conversation, or start a new text to a patient.</div>
          )}
        </section>
      </div>
    </div>
  );
}

function when(iso: string, tz: string, today: string) {
  const d = new Date(iso);
  if (localISODate(d, tz) === today) return d.toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  return d.toLocaleDateString("en-US", { timeZone: tz, month: "short", day: "numeric" });
}

function ConversationItem({ c, active, href, tz, today }: { c: ConversationRow; active: boolean; href: string; tz: string; today: string }) {
  const preview = c.lastBody ? (c.lastDirection === "out" ? `You: ${c.lastBody}` : c.lastBody) : "";
  return (
    <li>
      <Link href={href} className={`block px-3 py-2.5 ${active ? "bg-accent-soft" : "hover:bg-bg"}`}>
        <div className="flex items-baseline gap-2">
          <span className={`min-w-0 flex-1 truncate text-[13px] ${c.unread ? "font-semibold" : "font-medium"}`}>{c.patientName ?? formatPhone(c.phone)}</span>
          {c.lastMessageAt && <span className="shrink-0 text-[11px] text-muted">{when(c.lastMessageAt, tz, today)}</span>}
        </div>
        <div className="mt-0.5 flex items-center gap-2">
          <span className={`min-w-0 flex-1 truncate text-[12px] ${c.unread ? "text-ink" : "text-muted"}`}>{preview}</span>
          {c.optedOut && <span className="chip bg-danger-soft text-danger">Stopped</span>}
          {!c.patientName && <span className="chip bg-warn-soft text-warn">Unknown</span>}
          {c.unread > 0 && <span className="rounded-full bg-accent px-1.5 text-[10px] font-semibold leading-4 text-white">{c.unread}</span>}
        </div>
      </Link>
    </li>
  );
}

function PatientHeader({ patient, phone, back, children }: { patient: ThreadPatient | null; phone: string | null; back: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start gap-x-4 gap-y-2 border-b border-line bg-panel px-5 py-3">
      <Link href={back} className="text-[12px] text-muted hover:text-ink md:hidden">← All</Link>
      <div className="min-w-0">
        {patient ? (
          <Link href={`/patients/${patient.id}`} className="text-[15px] font-semibold hover:underline">{patient.name}</Link>
        ) : (
          <span className="text-[15px] font-semibold">{formatPhone(phone)}</span>
        )}
        <div className="text-[12px] text-muted">
          {patient && <>Chart {patient.chartNo}{patient.birthDate ? ` · born ${formatDate(patient.birthDate)}` : ""} · </>}
          {patient ? (phone ? formatPhone(phone) : "no mobile number") : "Not linked to a patient"}
          {patient?.next && <> · next visit {formatDate(patient.next.date, { year: undefined, weekday: "short" })} {minToLabel(patient.next.startMin)}{patient.next.status === "confirmed" ? " (confirmed)" : ""}</>}
        </div>
      </div>
      <div className="ml-auto flex items-center gap-2">{children}</div>
    </div>
  );
}

const OUT_LABEL: Record<string, string> = {
  appointment_reminder: "Appointment reminder",
  recall_reminder: "Recall reminder",
  confirmation: "Booking message",
  treatment_followup: "Treatment follow-up",
  asap_offer: "Earlier-time offer",
  auto_reply: "Automatic reply",
  statement: "Statement",
  payment_receipt: "Payment receipt",
};

function Bubble({ m, convPatientId, tz }: { m: ThreadMessage; convPatientId: number | null; tz: string }) {
  const out = m.direction === "out";
  const time = new Date(m.at).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  const auto = out && !m.byName;
  const label = out ? [OUT_LABEL[m.purpose] ?? (m.byName ? null : "Text"), m.byName].filter(Boolean).join(" · ") : null;
  const about = m.patientId && convPatientId && m.patientId !== convPatientId && m.patientFirst ? `about ${m.patientFirst}` : null;
  return (
    <div className={`flex ${out ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[75%] ${out ? "items-end" : "items-start"} flex flex-col`}>
        <div
          className={`whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-[13px] leading-snug ${
            out ? (m.status === "failed" ? "rounded-br-sm border border-danger/40 bg-danger-soft text-ink" : auto ? "rounded-br-sm bg-accent/80 text-white" : "rounded-br-sm bg-accent text-white") : "rounded-bl-sm border border-line bg-panel text-ink"
          }`}
        >
          {m.body}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 px-1 text-[11px] text-muted">
          <span>{time}</span>
          {label && <span>· {label}</span>}
          {about && <span>· {about}</span>}
          {!out && m.purpose === "confirmation" && <span className="chip bg-accent-soft text-accent">Confirmed visit</span>}
          {out && m.status === "failed" && <span className="text-danger">· Not sent{m.error ? `: ${m.error}` : ""}</span>}
          {out && m.status === "sent" && (m.transport === "dev-outbox" ? <span className="text-warn">· dev outbox</span> : <span>· sent</span>)}
          {out && m.status === "delivered" && <span>· delivered</span>}
          {out && m.status === "queued" && <span>· sending…</span>}
        </div>
      </div>
    </div>
  );
}

async function Thread({ ctx, id, back, dev }: { ctx: Ctx; id: number; back: string; dev: boolean }) {
  const d = await conversationDetail(ctx, id);
  if (!d) return <div className="m-auto p-6 text-[13px] text-muted">That conversation isn&apos;t here.</div>;
  const { conv, messages, patient, matches } = d;
  const tz = ctx.practice.timezone;
  const theyTexted = !!conv.lastInboundAt;
  const optedOutOn = conv.optedOutAt ? conv.optedOutAt.toLocaleDateString("en-US", { timeZone: tz, month: "short", day: "numeric" }) : null;
  const blocked = conv.optedOutAt
    ? `Texts stopped: this number texted ${(conv.optOutKeyword ?? "STOP").toUpperCase()} on ${optedOutOn}. They can text START to get texts again.`
    : !theyTexted && !patient?.textOk
      ? patient
        ? `${patient.firstName} hasn't agreed to texts. Record consent on Patient info to text first; once they text you, you can reply.`
        : "This number hasn't texted the office. Link it to a patient with text consent first."
      : null;
  const days: { day: string; items: ThreadMessage[] }[] = [];
  for (const m of messages) {
    const day = localISODate(new Date(m.at), tz);
    if (days.at(-1)?.day !== day) days.push({ day, items: [] });
    days.at(-1)!.items.push(m);
  }
  return (
    <>
      <MarkRead id={conv.id} unread={conv.unread} />
      <PatientHeader patient={patient} phone={conv.phone} back={back}>
        <ThreadActions id={conv.id} status={conv.status} />
      </PatientHeader>
      {(!patient || matches.length > 1) && (
        <div className="border-b border-line bg-warn-soft/60 px-5 py-2 text-[12px]">
          <LinkPatient
            conversationId={conv.id}
            currentId={patient?.id ?? null}
            matches={matches.map((m) => ({ id: m.id, name: `${m.preferredName ?? m.firstName} ${m.lastName}`, birthDate: m.birthDate }))}
          />
        </div>
      )}
      {conv.optedOutAt && maybeMeantAppointment(conv.optOutKeyword) && (
        <div className="border-b border-danger/30 bg-danger-soft px-5 py-2 text-[12px] text-danger">
          They texted <strong>CANCEL</strong>, which carriers treat as “stop texting me”. They may have meant their appointment — give them a call.
        </div>
      )}
      <ThreadScroll key={conv.id} count={messages.length}>
        {days.map((g) => (
          <div key={g.day} className="flex flex-col gap-2">
            <div className="my-1 text-center text-[11px] font-medium text-muted">{g.day === ctx.today ? "Today" : formatDate(g.day, { weekday: "short", year: g.day.slice(0, 4) === ctx.today.slice(0, 4) ? undefined : "numeric" })}</div>
            {g.items.map((m) => (
              <Bubble key={m.id} m={m} convPatientId={conv.patientId} tz={tz} />
            ))}
          </div>
        ))}
        {!messages.length && <p className="m-auto text-[13px] text-muted">No texts yet.</p>}
      </ThreadScroll>
      <Composer
        conversationId={conv.id}
        patientId={null}
        blocked={blocked}
        firstName={patient?.firstName ?? null}
        practice={{ name: ctx.practice.name, phone: ctx.practice.phone ?? "" }}
        quickReplies={ctx.practice.smsQuickReplies.length ? ctx.practice.smsQuickReplies : DEFAULT_QUICK_REPLIES}
      />
      {dev && <SimulateReply phone={conv.phone} />}
    </>
  );
}

function NewThread({ ctx, start, patientId, back }: { ctx: Ctx; start: NonNullable<Awaited<ReturnType<typeof conversationForPatient>>>; patientId: number; back: string }) {
  const blocked = !start.phone
    ? "No mobile number on file for this patient or their guarantor. Add one on Patient info."
    : start.optedOut
      ? "Texts stopped: this number texted STOP. They can text START to get texts again."
      : !start.patient?.textOk
        ? `${start.patient?.firstName ?? "This patient"} hasn't agreed to texts. Record consent on Patient info first.`
        : null;
  return (
    <>
      <PatientHeader patient={start.patient} phone={start.phone} back={back} />
      <div className="m-auto max-w-sm p-6 text-center text-[13px] text-muted">
        New text to {start.patient?.firstName ?? "this patient"}{start.phone ? ` at ${formatPhone(start.phone)}` : ""}. Their replies will show up here.
      </div>
      <Composer
        conversationId={null}
        patientId={patientId}
        blocked={blocked}
        firstName={start.patient?.firstName ?? null}
        practice={{ name: ctx.practice.name, phone: ctx.practice.phone ?? "" }}
        quickReplies={ctx.practice.smsQuickReplies.length ? ctx.practice.smsQuickReplies : DEFAULT_QUICK_REPLIES}
      />
    </>
  );
}
