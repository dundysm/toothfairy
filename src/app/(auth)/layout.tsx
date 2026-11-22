import Image from "next/image";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-brand-night px-4 py-10">
      <div className="mb-6 flex flex-col items-center">
        <Image src="/brand/emblem.png" alt="Toothfairy" width={676} height={552} className="h-auto w-56" priority />
        <span className="-mt-1 text-[22px] font-semibold tracking-tight text-nav-ink">Toothfairy</span>
      </div>
      {children}
    </div>
  );
}
