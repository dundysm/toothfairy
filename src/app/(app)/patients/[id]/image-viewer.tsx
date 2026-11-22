"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { archiveImage, unmountImage, updateImage } from "@/app/imaging-actions";
import { formatDate } from "@/lib/dates";
import { IMAGE_KIND_LABEL } from "@/lib/mounts";
import type { ImageRow } from "@/server/imaging";

type View = { zoom: number; x: number; y: number; rot: number; flip: boolean; bright: number; contrast: number; invert: boolean };
const RESET: View = { zoom: 1, x: 0, y: 0, rot: 0, flip: false, bright: 1, contrast: 1, invert: false };

/**
 * Full-screen X-ray / photo viewer. One image, or two side by side to compare
 * (zoom and adjustments apply to both). Measuring uses the DICOM pixel
 * spacing when the image has one; otherwise it reports pixels.
 */
export function ImageViewer(props: { images: ImageRow[]; startIndex: number; compare?: [ImageRow, ImageRow] | null; canEdit: boolean; today: string; onClose: () => void }) {
  const { images, compare, canEdit, onClose } = props;
  const [index, setIndex] = useState(props.startIndex);
  const [view, setView] = useState<View>(RESET);
  const [measuring, setMeasuring] = useState(false);
  const shown: ImageRow[] = compare ?? [images[index]];
  const current = shown[0];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT" || (e.target as HTMLElement)?.tagName === "TEXTAREA") return;
      if (e.key === "Escape") onClose();
      if (!compare && e.key === "ArrowRight") { setIndex((i) => Math.min(images.length - 1, i + 1)); setView(RESET); }
      if (!compare && e.key === "ArrowLeft") { setIndex((i) => Math.max(0, i - 1)); setView(RESET); }
      if (e.key === "i") setView((v) => ({ ...v, invert: !v.invert }));
      if (e.key === "0") setView(RESET);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [compare, images.length, onClose]);

  if (!current) return null;
  const set = (patch: Partial<View>) => setView((v) => ({ ...v, ...patch }));

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#0b0b10] text-slate-200" role="dialog" aria-label="Image viewer">
      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-4 py-2 text-[12px]">
        <span className="mr-2 text-[13px] font-semibold text-white">{compare ? "Compare" : `${IMAGE_KIND_LABEL[current.kind]}${current.teeth.length ? ` · #${current.teeth.join(", #")}` : ""}`}</span>
        {!compare && images.length > 1 && (
          <span className="flex items-center gap-1">
            <button className="rounded px-2 py-1 hover:bg-white/10 disabled:opacity-30" disabled={index === 0} onClick={() => { setIndex(index - 1); setView(RESET); }} aria-label="Previous image">←</button>
            <span className="tabular-nums text-slate-400">{index + 1} / {images.length}</span>
            <button className="rounded px-2 py-1 hover:bg-white/10 disabled:opacity-30" disabled={index === images.length - 1} onClick={() => { setIndex(index + 1); setView(RESET); }} aria-label="Next image">→</button>
          </span>
        )}
        <span className="mx-2 h-4 w-px bg-white/15" />
        <button className="rounded px-2 py-1 hover:bg-white/10" onClick={() => set({ zoom: Math.min(8, view.zoom * 1.25) })} aria-label="Zoom in">＋</button>
        <span className="w-10 text-center tabular-nums text-slate-400">{Math.round(view.zoom * 100)}%</span>
        <button className="rounded px-2 py-1 hover:bg-white/10" onClick={() => set({ zoom: Math.max(0.25, view.zoom / 1.25) })} aria-label="Zoom out">−</button>
        <label className="ml-2 flex items-center gap-1.5 text-slate-400">
          Brightness
          <input type="range" min={0.3} max={2.5} step={0.05} value={view.bright} onChange={(e) => set({ bright: Number(e.target.value) })} className="w-24 accent-[var(--brand-lavender)]" />
        </label>
        <label className="flex items-center gap-1.5 text-slate-400">
          Contrast
          <input type="range" min={0.3} max={3} step={0.05} value={view.contrast} onChange={(e) => set({ contrast: Number(e.target.value) })} className="w-24 accent-[var(--brand-lavender)]" />
        </label>
        <button className={`rounded px-2 py-1 hover:bg-white/10 ${view.invert ? "bg-white/15 text-white" : ""}`} onClick={() => set({ invert: !view.invert })} title="Invert (I)">Invert</button>
        <button className="rounded px-2 py-1 hover:bg-white/10" onClick={() => set({ rot: (view.rot + 90) % 360 })} title="Rotate 90°">⟳</button>
        <button className={`rounded px-2 py-1 hover:bg-white/10 ${view.flip ? "bg-white/15 text-white" : ""}`} onClick={() => set({ flip: !view.flip })} title="Flip">⇋</button>
        <button className={`rounded px-2 py-1 hover:bg-white/10 ${measuring ? "bg-[var(--brand-lavender)] text-[#0b0b10]" : ""}`} onClick={() => setMeasuring((m) => !m)} title="Click two points to measure">Measure</button>
        <button className="rounded px-2 py-1 hover:bg-white/10" onClick={() => setView(RESET)} title="Reset (0)">Reset</button>
        <button className="ml-auto rounded px-3 py-1 text-[13px] hover:bg-white/10" onClick={onClose} aria-label="Close viewer">✕ Close</button>
      </div>

      <div className="flex min-h-0 flex-1">
        <div className={`grid min-w-0 flex-1 ${shown.length === 2 ? "grid-cols-2 gap-px bg-white/10" : "grid-cols-1"}`}>
          {shown.map((img) => (
            <Pane key={`${img.id}-${measuring}`} img={img} view={view} setView={setView} measuring={measuring} label={shown.length === 2 ? `${formatDate(img.takenOn)} · ${IMAGE_KIND_LABEL[img.kind]}${img.teeth.length ? ` · #${img.teeth.join(", #")}` : ""}` : null} />
          ))}
        </div>
        {!compare && <Details key={current.id} img={current} canEdit={canEdit} today={props.today} onGone={onClose} />}
      </div>
    </div>
  );
}

function Pane({ img, view, setView, measuring, label }: { img: ImageRow; view: View; setView: React.Dispatch<React.SetStateAction<View>>; measuring: boolean; label: string | null }) {
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [pts, setPts] = useState<{ x: number; y: number }[]>([]);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const svg = useRef<SVGSVGElement>(null);

  const onWheel = useCallback(
    (e: React.WheelEvent) => {
      const f = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      setView((v) => ({ ...v, zoom: Math.min(8, Math.max(0.25, v.zoom * f)) }));
    },
    [setView],
  );

  // preview pixels -> mm (the preview may be smaller than the original)
  const mmPerPx = img.mmPerPixel && natural ? img.mmPerPixel * (img.width / natural.w) : null;
  const dist = pts.length === 2 ? Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) : null;

  function svgPoint(e: React.MouseEvent) {
    const el = svg.current;
    if (!el) return null;
    const p = el.createSVGPoint();
    p.x = e.clientX;
    p.y = e.clientY;
    const m = el.getScreenCTM();
    if (!m) return null;
    const r = p.matrixTransform(m.inverse());
    return { x: r.x, y: r.y };
  }

  return (
    <div
      className={`relative flex items-center justify-center overflow-hidden bg-[#0b0b10] ${measuring ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing"}`}
      onWheel={onWheel}
      onMouseDown={(e) => {
        if (measuring) return;
        drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
        setDragging(true);
      }}
      onMouseMove={(e) => {
        if (!drag.current) return;
        const d = drag.current;
        setView((v) => ({ ...v, x: d.vx + (e.clientX - d.x), y: d.vy + (e.clientY - d.y) }));
      }}
      onMouseUp={() => {
        drag.current = null;
        setDragging(false);
      }}
      onMouseLeave={() => {
        drag.current = null;
        setDragging(false);
      }}
    >
      <div
        className="relative max-h-full max-w-full"
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom}) rotate(${view.rot}deg) scaleX(${view.flip ? -1 : 1})`, transition: dragging ? "none" : "transform 80ms ease-out" }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={`/api/images/${img.id}?v=preview`}
          alt={`${IMAGE_KIND_LABEL[img.kind]} taken ${formatDate(img.takenOn)}`}
          draggable={false}
          onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          className="block max-h-[calc(100vh-7rem)] max-w-full select-none"
          style={{ filter: `brightness(${view.bright}) contrast(${view.contrast}) invert(${view.invert ? 1 : 0})` }}
        />
        {natural && (
          <svg
            ref={svg}
            viewBox={`0 0 ${natural.w} ${natural.h}`}
            className={`absolute inset-0 h-full w-full ${measuring ? "" : "pointer-events-none"}`}
            onClick={(e) => {
              if (!measuring) return;
              const p = svgPoint(e);
              if (p) setPts((cur) => (cur.length >= 2 ? [p] : [...cur, p]));
            }}
          >
            {pts.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={Math.max(3, natural.w / 250) / view.zoom} fill="#f3c98b" />)}
            {pts.length === 2 && (
              <>
                <line x1={pts[0].x} y1={pts[0].y} x2={pts[1].x} y2={pts[1].y} stroke="#f3c98b" strokeWidth={Math.max(1.5, natural.w / 600) / view.zoom} />
                <text x={(pts[0].x + pts[1].x) / 2} y={(pts[0].y + pts[1].y) / 2 - 8 / view.zoom} fill="#f3c98b" fontSize={Math.max(12, natural.w / 45) / view.zoom} textAnchor="middle" style={{ paintOrder: "stroke", stroke: "#000", strokeWidth: 3 / view.zoom }}>
                  {mmPerPx ? `${(dist! * mmPerPx).toFixed(1)} mm` : `${Math.round(dist! * (img.width / natural.w))} px`}
                </text>
              </>
            )}
          </svg>
        )}
      </div>
      {label && <div className="pointer-events-none absolute top-2 left-2 rounded bg-black/60 px-2 py-1 text-[12px]">{label}</div>}
      {measuring && (
        <div className="pointer-events-none absolute bottom-2 left-2 rounded bg-black/60 px-2 py-1 text-[11px] text-slate-300">
          {mmPerPx ? "Click two points to measure (calibrated from the image's pixel spacing)" : "Click two points. This image has no calibration, so distances are in pixels."}
        </div>
      )}
    </div>
  );
}

function Details({ img, canEdit, today, onGone }: { img: ImageRow; canEdit: boolean; today: string; onGone: () => void }) {
  const [kind, setKind] = useState(img.kind);
  const [teeth, setTeeth] = useState(img.teeth.join(", "));
  const [takenOn, setTakenOn] = useState(img.takenOn);
  const [description, setDescription] = useState(img.description ?? "");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const dirty = kind !== img.kind || teeth !== img.teeth.join(", ") || takenOn !== img.takenOn || description !== (img.description ?? "");
  const mb = (img.sizeBytes / 1024 / 1024).toFixed(1);
  return (
    <aside className="w-72 shrink-0 overflow-auto border-l border-white/10 p-4 text-[12px]">
      <dl className="grid grid-cols-[80px_1fr] gap-y-1.5">
        <dt className="text-slate-500">Taken</dt>
        <dd>{formatDate(img.takenOn)}</dd>
        <dt className="text-slate-500">File</dt>
        <dd>{img.format.toUpperCase()} · {img.width}×{img.height} · {mb} MB</dd>
        <dt className="text-slate-500">From</dt>
        <dd>{img.source === "upload" ? `Upload${img.byName ? ` by ${img.byName}` : ""}` : img.source.replace(/^bridge:/, "Imaging bridge: ")}</dd>
        <dt className="text-slate-500">Scale</dt>
        <dd>{img.mmPerPixel ? `${img.mmPerPixel} mm / pixel` : "Not calibrated"}</dd>
        {img.dicom?.patientName && (
          <>
            <dt className="text-slate-500">DICOM</dt>
            <dd>{img.dicom.patientName}{img.dicom.patientId ? ` (${img.dicom.patientId})` : ""}{img.dicom.manufacturer ? ` · ${img.dicom.manufacturer}` : ""}</dd>
          </>
        )}
      </dl>
      <div className="mt-4 flex flex-col gap-2">
        <label className="text-slate-500">
          Type
          <select className="mt-0.5 w-full rounded border border-white/15 bg-white/5 px-2 py-1 text-slate-100" value={kind} disabled={!canEdit} onChange={(e) => setKind(e.target.value as typeof kind)}>
            {Object.entries(IMAGE_KIND_LABEL).map(([k, v]) => <option key={k} value={k} className="text-black">{v}</option>)}
          </select>
        </label>
        <label className="text-slate-500">
          Teeth
          <input className="mt-0.5 w-full rounded border border-white/15 bg-white/5 px-2 py-1 text-slate-100" value={teeth} disabled={!canEdit} onChange={(e) => setTeeth(e.target.value)} placeholder="e.g. 18, 19" />
        </label>
        <label className="text-slate-500">
          Date taken
          <input type="date" max={today} className="mt-0.5 w-full rounded border border-white/15 bg-white/5 px-2 py-1 text-slate-100 [color-scheme:dark]" value={takenOn} disabled={!canEdit} onChange={(e) => setTakenOn(e.target.value)} />
        </label>
        <label className="text-slate-500">
          Note
          <textarea rows={3} className="mt-0.5 w-full rounded border border-white/15 bg-white/5 px-2 py-1 text-slate-100" value={description} disabled={!canEdit} onChange={(e) => setDescription(e.target.value)} />
        </label>
        {canEdit && dirty && (
          <button
            className="rounded bg-[var(--brand-lavender)] px-3 py-1.5 font-medium text-[#0b0b10] disabled:opacity-50"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = await updateImage(img.id, { kind, teeth: teeth.split(/[\s,]+/).map((t) => t.replace(/^#/, "")).filter(Boolean), takenOn, description: description || null });
                setMsg(r.ok ? { ok: true, text: "Saved" } : { ok: false, text: r.error });
              })
            }
          >
            {pending ? "Saving…" : "Save details"}
          </button>
        )}
        {msg && <p className={msg.ok ? "text-emerald-300" : "text-red-300"}>{msg.text}</p>}
      </div>
      <div className="mt-5 flex flex-col gap-1.5 border-t border-white/10 pt-4">
        <a className="rounded px-2 py-1.5 text-left hover:bg-white/10" href={`/api/images/${img.id}?v=original`}>⤓ Download original{img.format === "dicom" ? " (DICOM)" : ""}</a>
        {canEdit && img.mountId && (
          <button className="rounded px-2 py-1.5 text-left hover:bg-white/10" disabled={pending} onClick={() => start(async () => { const r = await unmountImage(img.id); if (r.ok) onGone(); else setMsg({ ok: false, text: r.error }); })}>
            Take out of the mount
          </button>
        )}
        {canEdit && (
          <button
            className="rounded px-2 py-1.5 text-left text-red-300 hover:bg-red-500/10"
            disabled={pending}
            onClick={() => {
              const why = window.prompt("Archive this image? It stays in the record but is hidden. Reason (e.g. retake, wrong patient):", "");
              if (why !== null) start(async () => { const r = await archiveImage(img.id, why); if (r.ok) onGone(); else setMsg({ ok: false, text: r.error }); });
            }}
          >
            Archive…
          </button>
        )}
      </div>
      <p className="mt-4 text-[11px] text-slate-500">Scroll to zoom, drag to move. ← → next image, I invert, 0 reset, Esc close.</p>
    </aside>
  );
}
