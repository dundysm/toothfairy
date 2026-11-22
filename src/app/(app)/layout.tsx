import { Nav } from "@/components/nav";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full min-h-screen">
      <Nav />
      <main className="min-w-0 flex-1 overflow-auto">{children}</main>
    </div>
  );
}
