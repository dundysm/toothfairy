/** Password policy — shared by server validation and client hints. */
export const PASSWORD_MIN = 12;

export function passwordProblem(pw: string, context: { email?: string; name?: string } = {}): string | null {
  if (pw.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters`;
  if (pw.length > 200) return "Too long";
  const lower = pw.toLowerCase();
  const local = context.email?.split("@")[0].toLowerCase();
  if (local && local.length >= 3 && lower.includes(local)) return "Don't include your email name";
  if (/^(.)\1+$/.test(pw)) return "Too repetitive";
  if (["password", "toothfairy", "dentrix", "123456", "qwerty"].some((w) => lower.startsWith(w) && pw.length < 16)) return "Too easy to guess";
  return null;
}
