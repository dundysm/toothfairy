import { ROLE_LABEL, type Role } from "@/lib/permissions";

export function NoAccess({ role, what }: { role: Role; what: string }) {
  return (
    <div className="card mx-auto mt-10 max-w-md p-6 text-center">
      <h2 className="text-[15px] font-semibold">No access to {what}</h2>
      <p className="mt-1 text-[13px] text-muted">
        Your role ({ROLE_LABEL[role]}) can&apos;t open this. Ask the practice owner if you need it.
      </p>
    </div>
  );
}
