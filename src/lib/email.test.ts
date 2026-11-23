import { describe, expect, it } from "vitest";
import { bodyHtml, buttonLabel, emailBlocker, formatFrom, maskEmail, renderEmail } from "./email";

const practice = { name: "Smile & Co Dental", address1: "12 Oak St", city: "Raleigh", state: "NC", zip: "27601", phone: "(919) 555-0100" };

describe("patient email rendering", () => {
  it("escapes the text, keeps paragraphs, and turns a trailing link into a button", () => {
    const html = bodyHtml("Hi <Ana>,\n\nPlease confirm here: https://x.test/c/abc123\n\nCall us & we'll help.\nThanks");
    expect(html).toContain("Hi &lt;Ana&gt;,");
    expect(html).toContain("Please confirm here:</p>");
    expect(html).toContain('href="https://x.test/c/abc123"');
    expect(html).toContain(">Confirm my visit</a>");
    expect(html).toContain("Call us &amp; we&#39;ll help.<br>Thanks");
    expect(html).not.toContain("<Ana>");
  });

  it("links a URL in the middle of a sentence instead of making a button", () => {
    const html = bodyHtml("Fill these in at https://x.test/forms/tok before Tuesday, please.");
    expect(html).toContain('<a href="https://x.test/forms/tok" style="color:#5b45c7">https://x.test/forms/tok</a> before Tuesday');
    expect(html).not.toContain("Fill in my forms");
  });

  it("picks button words from the link", () => {
    expect(buttonLabel("View your statement", "https://x.test/s/t")).toBe("View my statement");
    expect(buttonLabel("Your forms", "https://x.test/forms/t")).toBe("Fill in my forms");
    expect(buttonLabel("Details", "https://x.test/other")).toBe("Open");
  });

  it("adds the practice footer and unsubscribe link to both parts", () => {
    const r = renderEmail({ practice, subject: "Hello <there>", body: "Hi Ana,\n\nSee you soon.", unsubscribeUrl: "https://x.test/u/tok" });
    expect(r.html).toContain("<title>Hello &lt;there&gt;</title>");
    expect(r.html).toContain("Smile &amp; Co Dental");
    expect(r.html).toContain("12 Oak St, Raleigh, NC 27601 · (919) 555-0100");
    expect(r.html).toContain('href="https://x.test/u/tok"');
    expect(r.text).toBe("Hi Ana,\n\nSee you soon.\n\n--\nSmile & Co Dental\n12 Oak St, Raleigh, NC 27601 · (919) 555-0100\nYou're getting this because you're a patient of Smile & Co Dental.\nUnsubscribe: https://x.test/u/tok");
    const noLink = renderEmail({ practice, subject: "s", body: "b", unsubscribeUrl: null });
    expect(noLink.html).not.toContain("Unsubscribe");
    expect(noLink.text).not.toContain("Unsubscribe");
  });

  it("formats the From header and masks addresses on public pages", () => {
    expect(formatFrom("Smile Dental", "hi@smile.test")).toBe("Smile Dental <hi@smile.test>");
    expect(formatFrom("Smile & Co, PLLC", "hi@smile.test")).toBe('"Smile & Co, PLLC" <hi@smile.test>');
    expect(formatFrom('Evil"\r\nBcc: x', "hi@smile.test")).toBe('"EvilBcc: x" <hi@smile.test>');
    expect(formatFrom("", "hi@smile.test")).toBe("hi@smile.test");
    expect(maskEmail("maria.lopez@gmail.com")).toBe("m******@gmail.com");
    expect(maskEmail("al@x.io")).toBe("a**@x.io");
  });

  it("says why a patient can't be emailed", () => {
    expect(emailBlocker({ email: null, emailOk: true }, null)).toBe("no email on file");
    expect(emailBlocker({ email: "a@b.co", emailOk: true }, { reason: "bounce" })).toBe("email bounced");
    expect(emailBlocker({ email: "a@b.co", emailOk: false }, null)).toBe("opted out of email");
    expect(emailBlocker({ email: "a@b.co", emailOk: true }, null)).toBeNull();
  });
});
