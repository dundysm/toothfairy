/** cents -> "$1,234.56" (negative shown as "-$12.00") */
export function money(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  return (
    sign +
    "$" +
    (Math.abs(cents) / 100).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

/** "12.5" / "$1,200" -> cents, or null if not a valid non-negative amount */
export function parseMoney(input: unknown): number | null {
  if (typeof input !== "string") return null;
  const s = input.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}
