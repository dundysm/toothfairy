export const VERSION: string;
export const IMAGE_EXT: Set<string>;
export type BridgePatient = { id: number; chartNo: string; firstName: string; lastName: string; birthDate: string; sex: string };
export function verifyTicket(ticket: unknown, token: string, nowMs?: number): { ok: true; body: { v: 1; device: number; exp: number; nonce: string; patient: BridgePatient } } | { ok: false; error: string };
export function renderTemplate(tpl: string, patient: BridgePatient): string;
export function renderArgs(args: string[], patient: BridgePatient): string[];
export function isImageFile(name: string): boolean;
export function currentPatient(state: { current: { patient: BridgePatient; at: number } | null }, nowMs: number, sessionMinutes: number): BridgePatient | null;
