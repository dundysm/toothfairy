export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-4 py-10">
      <div className="mb-6 flex items-center gap-2">
        <svg viewBox="0 0 24 24" className="h-7 w-7 text-accent" fill="currentColor" aria-hidden>
          <path d="M7.5 2C4.5 2 3 4.3 3 7c0 2.2.8 3.6 1.4 5.3.6 1.8.8 4.2 1.2 6.4.3 1.8.9 3.3 2 3.3 1.4 0 1.6-2.2 2-4.2.3-1.6.8-2.8 2.4-2.8s2.1 1.2 2.4 2.8c.4 2 .6 4.2 2 4.2 1.1 0 1.7-1.5 2-3.3.4-2.2.6-4.6 1.2-6.4C20.2 10.6 21 9.2 21 7c0-2.7-1.5-5-4.5-5-1.9 0-3 .9-4.5.9S9.4 2 7.5 2z" />
        </svg>
        <span className="text-[18px] font-semibold tracking-tight">Toothfairy</span>
      </div>
      {children}
    </div>
  );
}
