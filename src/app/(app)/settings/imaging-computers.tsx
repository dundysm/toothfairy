"use client";

import { useState, useTransition } from "react";
import { createBridgeDevice, revokeBridgeDevice } from "@/app/imaging-actions";
import { saveBridgePairing, useBridgePairing } from "@/components/use-bridge-pairing";

type Device = { id: number; name: string; createdAt: string; lastSeenAt: string | null; revokedAt: string | null };

export function ImagingComputers({ devices, origin }: { devices: Device[]; origin: string }) {
  const [name, setName] = useState("");
  const [created, setCreated] = useState<{ id: number; name: string; token: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pairing = useBridgePairing();
  const [port, setPort] = useState(47123);
  const [pending, start] = useTransition();

  const pair = (d: { id: number; name: string }) => {
    saveBridgePairing({ deviceId: d.id, name: d.name, port });
  };
  const unpair = () => saveBridgePairing(null);
  const active = devices.filter((d) => !d.revokedAt);
  const config = created
    ? JSON.stringify({ server: origin, token: created.token, port, launch: { program: "C:\\\\Path\\\\To\\\\ImagingSoftware.exe", args: ["{chartNo}", "{lastName}", "{firstName}", "{birthDate:YYYYMMDD}"] }, watch: [{ folder: "C:\\\\ImagingExport", kind: "periapical" }] }, null, 2)
    : "";

  return (
    <section className="card overflow-hidden">
      <div className="border-b border-line px-4 py-2.5">
        <h2 className="text-[13px] font-semibold">Imaging computers</h2>
        <p className="mt-0.5 text-xs text-muted">
          Operatory PCs running the Toothfairy imaging bridge (the <code>bridge/</code> folder). It opens your X-ray software on the patient you&apos;re viewing and sends new images back to their record.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2 px-4 py-3 text-[13px]">
        <span className="text-muted">This browser:</span>
        {pairing ? (
          <>
            <span className="font-medium">uses {pairing.name}&apos;s bridge (port {pairing.port})</span>
            <button className="text-xs text-accent underline" onClick={unpair}>stop</button>
          </>
        ) : (
          <span>not set up — pick a computer below on the PC that runs the bridge.</span>
        )}
      </div>
      <table className="table">
        <thead>
          <tr><th>Computer</th><th>Last heard from</th><th /></tr>
        </thead>
        <tbody>
          {active.map((d) => (
            <tr key={d.id}>
              <td className="font-medium">{d.name}</td>
              <td className="text-[12px] text-muted">{d.lastSeenAt ? new Date(d.lastSeenAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "never"}</td>
              <td className="text-right whitespace-nowrap">
                {pairing?.deviceId !== d.id && <button className="btn btn-sm mr-1" onClick={() => pair(d)}>Use on this computer</button>}
                <button
                  className="btn btn-sm btn-danger"
                  disabled={pending}
                  onClick={() => {
                    if (window.confirm(`Remove ${d.name}? Its bridge stops working until set up again.`)) start(async () => { const r = await revokeBridgeDevice(d.id); if (!r.ok) setError(r.error); else if (pairing?.deviceId === d.id) unpair(); });
                  }}
                >
                  Remove
                </button>
              </td>
            </tr>
          ))}
          {!active.length && <tr><td colSpan={3} className="py-4 text-center text-muted">No imaging computers yet.</td></tr>}
        </tbody>
      </table>
      <div className="flex flex-wrap items-end gap-2 border-t border-line px-4 py-3">
        <div>
          <label className="label" htmlFor="bd-name">Add a computer</label>
          <input id="bd-name" className="input w-48" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Op 2" />
        </div>
        <div>
          <label className="label" htmlFor="bd-port">Bridge port</label>
          <input id="bd-port" type="number" className="input w-24" value={port} onChange={(e) => setPort(Number(e.target.value) || 47123)} />
        </div>
        <button
          className="btn btn-primary"
          disabled={pending || name.trim().length < 2}
          onClick={() =>
            start(async () => {
              const r = await createBridgeDevice(name);
              if (r.ok && r.token) {
                setCreated({ id: r.id!, name: name.trim(), token: r.token });
                setName("");
                setError(null);
              } else if (!r.ok) setError(r.error);
            })
          }
        >
          Add
        </button>
        {error && <span className="text-[13px] text-danger">{error}</span>}
      </div>
      {created && (
        <div className="border-t border-line bg-warn-soft/40 px-4 py-3 text-[13px]">
          <p className="font-medium">Set up the bridge on {created.name}</p>
          <p className="mt-1 text-[12px] text-muted">This token is shown once. Save the settings below as <code>bridge.config.json</code> next to <code>toothfairy-bridge.mjs</code> on that PC, set the program, arguments and export folder your imaging software uses (its bridge documentation lists them), then run <code>node toothfairy-bridge.mjs</code>.</p>
          <pre className="mt-2 overflow-x-auto rounded-md bg-panel p-3 text-[11px] leading-relaxed">{config}</pre>
          <div className="mt-2 flex gap-2">
            <button className="btn btn-sm" onClick={() => navigator.clipboard?.writeText(config)}>Copy settings</button>
            <button className="btn btn-sm" onClick={() => pair(created)}>Use on this computer too</button>
            <button className="btn btn-sm" onClick={() => setCreated(null)}>Done</button>
          </div>
        </div>
      )}
    </section>
  );
}
