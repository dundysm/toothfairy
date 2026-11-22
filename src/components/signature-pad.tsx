"use client";

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";

export type SignaturePadHandle = { toDataURL: () => string | null; clear: () => void };

/** Finger / stylus / mouse signature on a canvas. Exports a trimmed-size PNG data URL. */
export function SignaturePad({ ref, onChange }: { ref?: Ref<SignaturePadHandle>; onChange?: (hasInk: boolean) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [hasInk, setHasInk] = useState(false);

  useEffect(() => {
    const c = canvas.current!;
    const ratio = Math.max(1, window.devicePixelRatio || 1);
    const { width, height } = c.getBoundingClientRect();
    c.width = Math.round(width * ratio);
    c.height = Math.round(height * ratio);
    const ctx = c.getContext("2d")!;
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2.2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#16191f";
  }, []);

  useEffect(() => onChange?.(hasInk), [hasInk, onChange]);

  useImperativeHandle(ref, () => ({
    toDataURL: () => (hasInk ? exportScaled(canvas.current!) : null),
    clear: () => {
      const c = canvas.current!;
      c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
      setHasInk(false);
    },
  }));

  const pos = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  return (
    <div className="relative">
      <canvas
        ref={canvas}
        className="h-40 w-full touch-none rounded-md border border-line bg-white"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drawing.current = true;
          last.current = pos(e);
        }}
        onPointerMove={(e) => {
          if (!drawing.current || !last.current) return;
          const p = pos(e);
          const ctx = canvas.current!.getContext("2d")!;
          ctx.beginPath();
          ctx.moveTo(last.current.x, last.current.y);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
          last.current = p;
          if (!hasInk) setHasInk(true);
        }}
        onPointerUp={() => {
          drawing.current = false;
          last.current = null;
        }}
        onPointerLeave={() => {
          drawing.current = false;
          last.current = null;
        }}
        aria-label="Signature area"
      />
      <div className="pointer-events-none absolute right-3 bottom-8 left-3 border-b border-dashed border-line" />
      {!hasInk && <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[13px] text-muted">Sign here</div>}
    </div>
  );
}

/** Downscale to at most 600px wide so stored signatures stay small. */
function exportScaled(src: HTMLCanvasElement) {
  const scale = Math.min(1, 600 / src.width);
  const out = document.createElement("canvas");
  out.width = Math.round(src.width * scale);
  out.height = Math.round(src.height * scale);
  out.getContext("2d")!.drawImage(src, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}
