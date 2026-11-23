"use client";

import { prescriptionPrinted } from "@/app/rx-actions";

/** Print, and count it, so later copies say "reprint". */
export function PrintRxButton({ id }: { id: number }) {
  return (
    <button
      className="btn btn-primary btn-sm"
      onClick={async () => {
        await prescriptionPrinted(id);
        window.print();
      }}
    >
      Print
    </button>
  );
}
