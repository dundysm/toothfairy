import { bridgeDevice } from "@/server/bridge-auth";

/** The bridge agent checks its token and finds out which practice it belongs to. */
export async function GET(req: Request) {
  const dev = await bridgeDevice(req);
  if (!dev) return Response.json({ error: "Unknown or revoked token" }, { status: 401 });
  return Response.json({ ok: true, practice: dev.practice.name, device: dev.device.name });
}
