"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { findPatients } from "@/app/actions";
import { linkConversationPatient, markConversationRead, markConversationUnread, sendText, setConversationStatus, simulatePatientText } from "@/app/messages-actions";
import { formatDate } from "@/lib/dates";
import { renderTemplate, smsSegments } from "@/lib/recall";

/** Re-fetch the page every few seconds while it's visible, so new texts show up. */
export function AutoRefresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds]);
  return null;
}

/** Opening a conversation reads it. */
export function MarkRead({ id, unread }: { id: number; unread: number }) {
  const router = useRouter();
  const done = useRef<number | null>(null);
  useEffect(() => {
    if (unread > 0 && done.current !== id) {
      done.current = id;
      markConversationRead(id).then(() => router.refresh());
    }
  }, [id, unread, router]);
  return null;
}

/** The message list: starts at the newest text and follows new ones. */
export function ThreadScroll({ count, children }: { count: number; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [count]);
  return (
    <div ref={ref} className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-5 py-4">
      {children}
    </div>
  );
}

export function ThreadActions({ id, status }: { id: number; status: "open" | "done" }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      const r = await fn();
      setError(r.ok ? null : (r.error ?? "Didn't work"));
      router.refresh();
    });
  return (
    <>
      {error && <span className="text-[12px] text-danger">{error}</span>}
      <button className="btn btn-sm" disabled={pending} onClick={() => run(() => markConversationUnread(id))}>Mark unread</button>
      {status === "open" ? (
        <button className="btn btn-sm btn-primary" disabled={pending} onClick={() => run(() => setConversationStatus(id, "done"))}>Done</button>
      ) : (
        <button className="btn btn-sm" disabled={pending} onClick={() => run(() => setConversationStatus(id, "open"))}>Reopen</button>
      )}
    </>
  );
}

export function Composer(props: {
  conversationId: number | null;
  patientId: number | null;
  blocked: string | null;
  firstName: string | null;
  practice: { name: string; phone: string };
  quickReplies: string[];
}) {
  const router = useRouter();
  const params = useSearchParams();
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const preview = renderTemplate(body, { practice: props.practice.name, practice_phone: props.practice.phone || "{practice_phone}", first_name: props.firstName ?? undefined });
  const seg = smsSegments(preview);

  function send() {
    if (!body.trim() || props.blocked) return;
    start(async () => {
      const r = await sendText({ conversationId: props.conversationId, patientId: props.patientId, body });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setError(null);
      setBody("");
      if (!props.conversationId && r.conversationId) {
        const p = new URLSearchParams(params.toString());
        p.delete("patient");
        p.set("c", String(r.conversationId));
        router.push(`/messages?${p}`);
      } else router.refresh();
    });
  }

  if (props.blocked) return <div className="border-t border-line bg-panel px-5 py-3 text-[12px] text-muted">{props.blocked}</div>;
  return (
    <div className="border-t border-line bg-panel px-5 py-3">
      <div className="mb-2 flex flex-wrap gap-1.5">
        {props.quickReplies.map((q, i) => (
          <button
            key={i}
            type="button"
            className="max-w-64 truncate rounded-full border border-line px-2.5 py-0.5 text-[11px] text-muted hover:border-accent hover:text-ink"
            title={q}
            onClick={() => setBody((b) => (b.trim() ? `${b.trim()} ${q}` : q))}
          >
            {q}
          </button>
        ))}
      </div>
      <div className="flex items-end gap-2">
        <textarea
          className="input min-h-[64px] flex-1 resize-y"
          placeholder={`Text ${props.firstName ?? "the patient"}…`}
          value={body}
          maxLength={1600}
          aria-label="Message"
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              send();
            }
          }}
        />
        <button className="btn btn-primary" disabled={pending || !body.trim()} onClick={send}>{pending ? "Sending…" : "Send"}</button>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-muted">
        <span>{seg.length} characters · {seg.segments} text{seg.segments === 1 ? "" : "s"}{seg.unicode ? " (emoji or special characters make texts shorter)" : ""}</span>
        {preview !== body && <span className="min-w-0 truncate">Sends as: {preview}</span>}
        <span className="ml-auto">Ctrl+Enter to send</span>
      </div>
      {error && <p className="mt-1 text-[12px] text-danger">{error}</p>}
    </div>
  );
}

type Found = { id: number; firstName: string; lastName: string; preferredName: string | null; birthDate: string | null; chartNo: string; phone: string | null };

function PatientSearch({ onPick, placeholder }: { onPick: (p: Found) => void; placeholder: string }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Found[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) return;
    let live = true;
    const t = setTimeout(() => findPatients(q).then((r) => live && setRows(r)), 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);
  const shown = q.trim().length < 2 ? [] : rows;
  return (
    <div className="relative">
      <input className="input w-64" placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} aria-label={placeholder} autoFocus />
      {shown.length > 0 && (
        <ul className="absolute right-0 z-20 mt-1 max-h-72 w-80 overflow-auto rounded-md border border-line bg-panel shadow-lg">
          {shown.map((p) => (
            <li key={p.id}>
              <button type="button" className="block w-full px-3 py-1.5 text-left text-[13px] hover:bg-bg" onClick={() => onPick(p)}>
                {p.preferredName ?? p.firstName} {p.lastName}
                <span className="ml-2 text-[11px] text-muted">#{p.chartNo}{p.birthDate ? ` · ${formatDate(p.birthDate)}` : ""}{p.phone ? ` · ${p.phone}` : " · no phone"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function NewText() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  if (!open) return <button className="btn btn-sm btn-primary" onClick={() => setOpen(true)}>New text</button>;
  return (
    <div className="flex items-center gap-2">
      <PatientSearch placeholder="Text which patient?" onPick={(p) => { setOpen(false); router.push(`/messages?patient=${p.id}`); }} />
      <button className="btn btn-sm" onClick={() => setOpen(false)}>Cancel</button>
    </div>
  );
}

export function LinkPatient({ conversationId, currentId, matches }: { conversationId: number; currentId: number | null; matches: { id: number; name: string; birthDate: string | null }[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const link = (patientId: number) =>
    start(async () => {
      const r = await linkConversationPatient(conversationId, patientId);
      setError(r.ok ? null : r.error);
      setSearching(false);
      router.refresh();
    });
  const others = matches.filter((m) => m.id !== currentId);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span>
        {currentId
          ? `This number is shared by ${matches.length} patients. Talking with someone else?`
          : matches.length
            ? `This number belongs to ${matches.length} patients. Who is texting?`
            : "This number doesn't match any patient. Who is it?"}
      </span>
      {others.map((m) => (
        <button key={m.id} className="btn btn-sm" disabled={pending} onClick={() => link(m.id)}>
          {m.name}{m.birthDate ? ` (${formatDate(m.birthDate)})` : ""}
        </button>
      ))}
      {searching ? (
        <PatientSearch placeholder="Find patient" onPick={(p) => link(p.id)} />
      ) : (
        <button className="text-[12px] text-accent hover:underline" onClick={() => setSearching(true)}>Find another patient…</button>
      )}
      {error && <span className="text-danger">{error}</span>}
    </div>
  );
}

export function SimulateReply({ phone }: { phone: string }) {
  const router = useRouter();
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <form
      className="flex flex-wrap items-center gap-2 border-t border-dashed border-warn/40 bg-warn-soft/50 px-5 py-2 text-[12px]"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await simulatePatientText(phone, body);
          setError(r.ok ? null : r.error);
          if (r.ok) setBody("");
          router.refresh();
        });
      }}
    >
      <span className="text-warn">Simulate a patient reply (dev only):</span>
      <input className="input w-72" value={body} onChange={(e) => setBody(e.target.value)} placeholder='e.g. "C", "STOP", "Can I come Friday?"' aria-label="Simulated patient text" />
      <button className="btn btn-sm" disabled={pending || !body.trim()}>Receive</button>
      {error && <span className="text-danger">{error}</span>}
    </form>
  );
}
