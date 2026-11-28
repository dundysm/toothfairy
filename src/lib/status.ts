export const APPT_STATUS: Record<string, { label: string; cls: string; bar: string }> = {
  scheduled: { label: "Scheduled", cls: "bg-slate-100 text-slate-700", bar: "bg-slate-50" },
  confirmed: { label: "Confirmed", cls: "bg-blue-50 text-blue-700", bar: "bg-blue-50" },
  arrived: { label: "Arrived", cls: "bg-amber-50 text-amber-800", bar: "bg-amber-50" },
  seated: { label: "Seated", cls: "bg-violet-50 text-violet-700", bar: "bg-violet-50" },
  complete: { label: "Complete", cls: "bg-emerald-50 text-emerald-700", bar: "bg-emerald-50" },
  broken: { label: "Broken", cls: "bg-red-50 text-red-700", bar: "bg-red-50" },
  cancelled: { label: "Cancelled", cls: "bg-slate-100 text-slate-500", bar: "bg-slate-50" },
};

/** Front-desk flow: what the next sensible status is. */
export const NEXT_STATUS: Record<string, string[]> = {
  scheduled: ["confirmed", "arrived", "broken", "cancelled"],
  confirmed: ["arrived", "broken", "cancelled"],
  arrived: ["seated", "broken"],
  seated: ["complete"],
  complete: ["seated"],
  broken: ["scheduled"],
  cancelled: ["scheduled"],
};

export const CHART_STATUS: Record<string, { label: string; color: string; cls: string }> = {
  planned: { label: "Treatment plan", color: "#d92d20", cls: "bg-red-50 text-red-700" },
  completed: { label: "Completed", color: "#1d4ed8", cls: "bg-blue-50 text-blue-700" },
  existing: { label: "Existing", color: "#15803d", cls: "bg-green-50 text-green-700" },
  condition: { label: "Condition", color: "#b45309", cls: "bg-amber-50 text-amber-800" },
};

export const CLAIM_STATUS: Record<string, { label: string; cls: string }> = {
  draft: { label: "Draft", cls: "bg-slate-100 text-slate-700" },
  sent: { label: "Sent", cls: "bg-blue-50 text-blue-700" },
  accepted: { label: "Accepted by payer", cls: "bg-violet-50 text-violet-700" },
  paid: { label: "Paid", cls: "bg-emerald-50 text-emerald-700" },
  denied: { label: "Denied", cls: "bg-red-50 text-red-700" },
  received: { label: "Result received", cls: "bg-emerald-50 text-emerald-700" },
  replaced: { label: "Replaced", cls: "bg-slate-100 text-slate-500" },
  void: { label: "Void", cls: "bg-slate-100 text-slate-400 line-through" },
};
