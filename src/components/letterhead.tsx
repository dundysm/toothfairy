type PracticeLike = {
  name: string;
  billingName: string | null;
  address1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  phone: string | null;
};

/** Practice name + remit address for printed receipts, statements and deposit slips. */
export function Letterhead({ practice, right }: { practice: PracticeLike; right?: React.ReactNode }) {
  const cityLine = [[practice.city, practice.state].filter(Boolean).join(", "), practice.zip].filter(Boolean).join(" ");
  return (
    <div className="flex items-start justify-between gap-6">
      <div>
        <div className="text-[16px] font-semibold">{practice.billingName || practice.name}</div>
        {practice.address1 && <div className="text-[12px]">{practice.address1}</div>}
        {cityLine && <div className="text-[12px]">{cityLine}</div>}
        {practice.phone && <div className="text-[12px]">{practice.phone}</div>}
      </div>
      {right && <div className="text-right text-[12px]">{right}</div>}
    </div>
  );
}

export function addressLines(p: { address1: string | null; city: string | null; state: string | null; zip: string | null }) {
  return [p.address1, [[p.city, p.state].filter(Boolean).join(", "), p.zip].filter(Boolean).join(" ")].filter(Boolean) as string[];
}
