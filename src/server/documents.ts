import type { DocRow } from "@/db/doc-store";
import type { DocView } from "@/components/documents-panel";

/** A document row as the client panel takes it (dates as strings). */
export function toDocView(d: DocRow): DocView {
  return {
    id: d.id,
    category: d.category,
    title: d.title,
    filename: d.filename,
    kind: d.kind,
    sizeBytes: d.sizeBytes,
    hasPreview: d.hasPreview,
    documentDate: d.documentDate,
    note: d.note,
    claimId: d.claimId,
    referralId: d.referralId,
    archivedAt: d.archivedAt?.toISOString() ?? null,
    archiveReason: d.archiveReason,
    createdByName: d.createdByName,
  };
}
