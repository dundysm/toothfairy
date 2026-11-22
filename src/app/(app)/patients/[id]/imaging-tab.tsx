"use client";

import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, useTransition } from "react";
import { useBridgePairing } from "@/components/use-bridge-pairing";
import { bridgeLaunchTicket, createMount, deleteMount, mountImage } from "@/app/imaging-actions";
import { formatDate } from "@/lib/dates";
import { IMAGE_KIND_LABEL, MOUNT_TEMPLATES, XRAY_KINDS, type Slot } from "@/lib/mounts";
import type { ImageRow, PatientImaging } from "@/server/imaging";
import { ImageViewer } from "./image-viewer";

async function upload(fields: Record<string, string>, files: File[]) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  for (const f of files) form.append("file", f);
  const res = await fetch("/api/images/upload", { method: "POST", body: form });
  const body = await res.json().catch(() => ({ error: "Upload failed" }));
  return res.ok ? { ok: true as const } : { ok: false as const, error: body.error ?? "Upload failed" };
}

export function ImagingTab({ patientId, data, canEdit, today }: { patientId: number; data: PatientImaging; canEdit: boolean; today: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [viewer, setViewer] = useState<{ list: ImageRow[]; index: number } | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [comparing, setComparing] = useState<[ImageRow, ImageRow] | null>(null);
  const [tooth, setTooth] = useState("");
  const [newTemplate, setNewTemplate] = useState("fmx18");
  const [newDate, setNewDate] = useState(today);
  const pairing = useBridgePairing();
  const slotInput = useRef<HTMLInputElement>(null);
  const [slotTarget, setSlotTarget] = useState<{ mountId: number; slot: Slot } | null>(null);
  const looseInput = useRef<HTMLInputElement>(null);
  const [looseKind, setLooseKind] = useState("pano");
  const [looseDate, setLooseDate] = useState(today);
  const [looseTeeth, setLooseTeeth] = useState("");

  const matchesTooth = (img: ImageRow) => !tooth.trim() || img.teeth.includes(tooth.trim().toUpperCase().replace(/^#/, ""));
  const loose = data.images.filter((i) => !i.mountId && matchesTooth(i));
  const looseByDate = useMemo(() => {
    const m = new Map<string, ImageRow[]>();
    for (const i of loose) m.set(i.takenOn, [...(m.get(i.takenOn) ?? []), i]);
    return [...m.entries()];
  }, [loose]);
  const visibleAll = data.images.filter(matchesTooth);
  const open = (img: ImageRow) => {
    const list = visibleAll;
    setViewer({ list, index: Math.max(0, list.findIndex((x) => x.id === img.id)) });
  };
  const toggle = (id: number) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id].slice(-2)));

  async function uploadToSlot(file: File) {
    if (!slotTarget) return;
    setBusy(`slot-${slotTarget.mountId}-${slotTarget.slot.key}`);
    const r = await upload({ patientId: String(patientId), kind: slotTarget.slot.kind, mountId: String(slotTarget.mountId), slot: slotTarget.slot.key }, [file]);
    setBusy(null);
    setSlotTarget(null);
    if (!r.ok) setNotice({ ok: false, text: r.error });
    router.refresh();
  }

  async function uploadLoose(files: File[]) {
    setBusy("loose");
    const r = await upload({ patientId: String(patientId), kind: looseKind, takenOn: looseDate, teeth: looseTeeth }, files);
    setBusy(null);
    setNotice(r.ok ? { ok: true, text: `Added ${files.length} image${files.length === 1 ? "" : "s"}` } : { ok: false, text: r.error });
    router.refresh();
  }

  async function launchBridge() {
    if (!pairing) return;
    setBusy("bridge");
    const t = await bridgeLaunchTicket(pairing.deviceId, patientId);
    if (!t.ok) {
      setBusy(null);
      return setNotice({ ok: false, text: t.error });
    }
    try {
      const res = await fetch(`http://127.0.0.1:${pairing.port}/launch`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(t.ticket) });
      const body = await res.json().catch(() => ({}));
      setNotice(res.ok ? { ok: true, text: body.message ?? "Opened in the imaging software. New images will appear here." } : { ok: false, text: body.error ?? "The bridge agent refused the request" });
    } catch {
      setNotice({ ok: false, text: `The imaging bridge isn't running on this computer (${pairing.name}). Start it, then try again.` });
    } finally {
      setBusy(null);
    }
  }

  const selectedRows = selected.map((sid) => data.images.find((i) => i.id === sid)).filter(Boolean) as ImageRow[];

  return (
    <div className="flex flex-col gap-4">
      {/* toolbar */}
      <section className="card flex flex-wrap items-end gap-3 p-3">
        {canEdit && (
          <div className="flex items-end gap-2">
            <div>
              <label className="label" htmlFor="im-tpl">New series</label>
              <select id="im-tpl" className="input w-48" value={newTemplate} onChange={(e) => setNewTemplate(e.target.value)}>
                {Object.values(MOUNT_TEMPLATES).map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="im-date">Taken</label>
              <input id="im-date" type="date" max={today} className="input w-36" value={newDate} onChange={(e) => setNewDate(e.target.value)} />
            </div>
            <button className="btn btn-primary" disabled={pending} onClick={() => start(async () => { const r = await createMount(patientId, newTemplate, newDate); if (!r.ok) setNotice({ ok: false, text: r.error }); })}>
              Start series
            </button>
          </div>
        )}
        <div>
          <label className="label" htmlFor="im-tooth">Show tooth</label>
          <input id="im-tooth" className="input w-24" placeholder="all" value={tooth} onChange={(e) => setTooth(e.target.value)} />
        </div>
        <div className="ml-auto flex items-end gap-2">
          {selected.length > 0 && (
            <>
              <span className="text-[12px] text-muted">{selected.length} selected</span>
              <button className="btn" disabled={selected.length !== 2} onClick={() => setComparing([selectedRows[0], selectedRows[1]])} title="Pick two images">Compare</button>
              <button className="btn" onClick={() => setSelected([])}>Clear</button>
            </>
          )}
          {pairing ? (
            <button className="btn" disabled={busy === "bridge"} onClick={launchBridge} title={`Bridge on ${pairing.name}`}>
              {busy === "bridge" ? "Opening…" : "Open in imaging software"}
            </button>
          ) : (
            <span className="max-w-56 text-right text-[11px] text-muted">To open the imaging software from here, set up this computer under Practice → Imaging computers.</span>
          )}
        </div>
      </section>
      {notice && (
        <div className={`rounded-md border px-3 py-2 text-[13px] ${notice.ok ? "border-accent/30 bg-accent-soft text-accent" : "border-danger/30 bg-danger-soft text-danger"}`}>
          {notice.text} <button className="ml-2 underline" onClick={() => setNotice(null)}>dismiss</button>
        </div>
      )}

      {/* mounts */}
      {data.mounts.map((m) => {
        const tpl = MOUNT_TEMPLATES[m.template];
        if (!tpl) return null;
        const inMount = data.images.filter((i) => i.mountId === m.id);
        const rowCount = Math.max(...tpl.slots.map((s) => s.row)) + 1;
        const rows = Array.from({ length: rowCount }, (_, r) => tpl.slots.filter((s) => s.row === r).sort((a, b) => a.col - b.col));
        return (
          <section key={m.id} className="card overflow-hidden">
            <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
              <h2 className="text-[13px] font-semibold">{tpl.label}</h2>
              <span className="text-[12px] text-muted">{formatDate(m.takenOn)} · {inMount.length} of {tpl.slots.length} taken</span>
              {canEdit && inMount.length === 0 && (
                <button className="ml-auto text-xs text-muted underline" disabled={pending} onClick={() => start(async () => { const r = await deleteMount(m.id); if (!r.ok) setNotice({ ok: false, text: r.error }); })}>
                  Remove empty series
                </button>
              )}
            </div>
            <div className="overflow-x-auto bg-[#101016] p-3">
              <div className="flex min-w-[640px] flex-col gap-2">
                {rows.map((row, ri) => (
                <div key={ri} className="flex justify-center gap-2">
                {row.map((slot) => {
                  const img = inMount.find((i) => i.slot === slot.key);
                  const dim = tooth.trim() && !slot.teeth.includes(tooth.trim().toUpperCase().replace(/^#/, ""));
                  const isBusy = busy === `slot-${m.id}-${slot.key}`;
                  return (
                    <div
                      key={slot.key}
                      className={`group relative overflow-hidden rounded border ${img ? "border-white/10" : "border-dashed border-white/20"} ${dim ? "opacity-30" : ""}`}
                      style={{ flex: `0 1 ${100 / (row.some((s) => !s.landscape) ? Math.max(row.length, tpl.cols) : row.length)}%`, aspectRatio: slot.landscape ? "4 / 3" : "3 / 4" }}
                    >
                      {img ? (
                        <>
                          <button className="block h-full w-full" onClick={() => open(img)} aria-label={`Open ${slot.label}`}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={`/api/images/${img.id}?v=thumb`} alt={slot.label} className="h-full w-full object-cover" loading="lazy" />
                          </button>
                          <input type="checkbox" className="absolute top-1 right-1 h-4 w-4 opacity-70 group-hover:opacity-100" checked={selected.includes(img.id)} onChange={() => toggle(img.id)} aria-label={`Select ${slot.label} to compare`} />
                        </>
                      ) : (
                        <button
                          className="flex h-full w-full flex-col items-center justify-center gap-0.5 text-[10px] text-slate-400 hover:bg-white/5 disabled:cursor-default"
                          disabled={!canEdit || isBusy}
                          onClick={() => {
                            setSlotTarget({ mountId: m.id, slot });
                            setTimeout(() => slotInput.current?.click(), 0);
                          }}
                          title={canEdit ? `Add ${slot.label}` : slot.label}
                        >
                          <span className="text-[16px] leading-none">{isBusy ? "…" : canEdit ? "+" : ""}</span>
                          <span className="px-1 text-center leading-tight">{slot.label}</span>
                        </button>
                      )}
                      <span className="pointer-events-none absolute bottom-0 left-0 rounded-tr bg-black/60 px-1 text-[9px] text-slate-300">#{slot.teeth.join(",")}</span>
                    </div>
                  );
                })}
                </div>
                ))}
              </div>
            </div>
          </section>
        );
      })}

      {/* other images */}
      <section className="card overflow-hidden">
        <div className="flex flex-wrap items-end gap-2 border-b border-line px-4 py-2.5">
          <h2 className="mr-2 self-center text-[13px] font-semibold">Other images</h2>
          {canEdit && (
            <>
              <select className="input w-40 py-1" value={looseKind} onChange={(e) => setLooseKind(e.target.value)} aria-label="Image type">
                {Object.entries(IMAGE_KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <input type="date" max={today} className="input w-36 py-1" value={looseDate} onChange={(e) => setLooseDate(e.target.value)} aria-label="Date taken" />
              <input className="input w-28 py-1" value={looseTeeth} onChange={(e) => setLooseTeeth(e.target.value)} placeholder="Teeth (opt.)" aria-label="Teeth" />
              <button className="btn btn-sm" disabled={busy === "loose"} onClick={() => looseInput.current?.click()}>{busy === "loose" ? "Uploading…" : "Upload…"}</button>
              <span className="text-[11px] text-muted">JPEG, PNG, TIFF, HEIC or DICOM; several at once is fine</span>
            </>
          )}
        </div>
        {looseByDate.length ? (
          <div className="flex flex-col gap-3 p-4">
            {looseByDate.map(([date, list]) => (
              <div key={date}>
                <div className="mb-1.5 text-[12px] font-medium text-muted">{formatDate(date)}</div>
                <div className="flex flex-wrap gap-2">
                  {list.map((img) => (
                    <div key={img.id} className="group relative w-40 overflow-hidden rounded-md border border-line bg-[#101016]">
                      <button className="block w-full" onClick={() => open(img)} aria-label={`Open ${IMAGE_KIND_LABEL[img.kind]}`}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={`/api/images/${img.id}?v=thumb`} alt={IMAGE_KIND_LABEL[img.kind]} className="h-28 w-full object-contain" loading="lazy" />
                      </button>
                      <input type="checkbox" className="absolute top-1 right-1 h-4 w-4 opacity-70 group-hover:opacity-100" checked={selected.includes(img.id)} onChange={() => toggle(img.id)} aria-label="Select to compare" />
                      <div className="bg-panel px-2 py-1 text-[11px]">
                        <div className="font-medium">{IMAGE_KIND_LABEL[img.kind]}{img.teeth.length ? ` · #${img.teeth.join(", #")}` : ""}</div>
                        <div className="truncate text-muted">{img.source.startsWith("bridge:") ? `From ${img.source.slice(7)}` : img.format.toUpperCase()}</div>
                        {canEdit && XRAY_KINDS.has(img.kind) && data.mounts.length > 0 && <MountPicker img={img} mounts={data.mounts} onError={(t) => setNotice({ ok: false, text: t })} />}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="px-4 py-6 text-center text-[13px] text-muted">{tooth ? `No other images of #${tooth}.` : "No other images. Panoramic X-rays, photos and anything from the imaging bridge land here."}</p>
        )}
      </section>

      {data.archived.length > 0 && (
        <details className="card px-4 py-2.5 text-[13px]">
          <summary className="cursor-pointer text-muted">{data.archived.length} archived image{data.archived.length === 1 ? "" : "s"}</summary>
          <ul className="mt-2 space-y-1 text-[12px]">
            {data.archived.map((a) => (
              <li key={a.id}>
                <a className="text-accent underline" href={`/api/images/${a.id}?v=preview`} target="_blank" rel="noreferrer">{IMAGE_KIND_LABEL[a.kind]} {formatDate(a.takenOn)}</a> — {a.archiveReason}{a.byName ? ` (${a.byName})` : ""}
              </li>
            ))}
          </ul>
        </details>
      )}

      <input ref={slotInput} type="file" accept="image/*,.dcm,application/dicom" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) uploadToSlot(f); }} aria-label="Upload into slot" />
      <input ref={looseInput} type="file" multiple accept="image/*,.dcm,application/dicom" className="hidden" onChange={(e) => { const fs = [...(e.target.files ?? [])]; e.target.value = ""; if (fs.length) uploadLoose(fs); }} aria-label="Upload images" />

      {viewer && <ImageViewer images={viewer.list} startIndex={viewer.index} canEdit={canEdit} today={today} onClose={() => setViewer(null)} />}
      {comparing && <ImageViewer images={comparing} startIndex={0} compare={comparing} canEdit={false} today={today} onClose={() => setComparing(null)} />}
    </div>
  );
}

function MountPicker({ img, mounts, onError }: { img: ImageRow; mounts: PatientImaging["mounts"]; onError: (t: string) => void }) {
  const [pending, start] = useTransition();
  return (
    <select
      className="mt-1 w-full rounded border border-line bg-panel py-0.5 text-[11px]"
      value=""
      disabled={pending}
      aria-label="Put into a series"
      onChange={(e) => {
        const [mountId, slot] = e.target.value.split("|");
        if (mountId) start(async () => { const r = await mountImage(img.id, Number(mountId), slot); if (!r.ok) onError(r.error); });
      }}
    >
      <option value="">Put in series…</option>
      {mounts.map((m) => (
        <optgroup key={m.id} label={`${MOUNT_TEMPLATES[m.template]?.label} ${formatDate(m.takenOn)}`}>
          {MOUNT_TEMPLATES[m.template]?.slots.map((s) => <option key={s.key} value={`${m.id}|${s.key}`}>{s.label}</option>)}
        </optgroup>
      ))}
    </select>
  );
}
