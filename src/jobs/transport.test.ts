import { describe, expect, it, vi } from "vitest";
import { providerSignature, signatureValid, twilioConfig, twilioTransport } from "./transport";

describe("SMS provider", () => {
  it("signs webhooks over the URL plus sorted parameters, and rejects tampering", () => {
    const url = "https://app.example.com/api/sms/inbound";
    const params: [string, string][] = [["To", "+19195550100"], ["From", "+19195550148"], ["Body", "C"], ["MessageSid", "SM123"]];
    const sig = providerSignature("token", url, params);
    // order the provider sends them in doesn't matter
    expect(signatureValid("token", url, [...params].reverse(), sig)).toBe(true);
    expect(signatureValid("token", url, params.map(([k, v]) => [k, k === "Body" ? "STOP" : v]), sig)).toBe(false);
    expect(signatureValid("other", url, params, sig)).toBe(false);
    expect(signatureValid("token", url + "?x=1", params, sig)).toBe(false);
    expect(signatureValid("token", url, params, null)).toBe(false);
  });

  it("matches the provider's documented signature example", () => {
    const params: [string, string][] = [["CallSid", "CA1234567890ABCDE"], ["Caller", "+14158675310"], ["Digits", "1234"], ["From", "+14158675310"], ["To", "+18005551212"]];
    expect(providerSignature("12345", "https://mycompany.com/myapp.php?foo=1&bar=2", params)).toBe("GvWf1cFY/Q7PnoempGyD5oXAezc=");
  });

  it("is configured only with an account and token", () => {
    expect(twilioConfig({})).toBeNull();
    expect(twilioConfig({ TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t", TOOTHFAIRY_PUBLIC_URL: "https://x.test/" })).toMatchObject({ statusCallback: "https://x.test/api/sms/status" });
  });

  it("sends through the REST API and reports opted-out numbers", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ sid: "SM9", status: "queued" }), { status: 201 }));
    const t = twilioTransport({ accountSid: "AC1", authToken: "tok" }, fetchMock as unknown as typeof fetch);
    expect(await t.send({ channel: "sms", to: "+19195550148", body: "Hi", from: "+19195550100" })).toEqual({ ok: true, transport: "twilio", externalId: "SM9" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json");
    expect((init.headers as Record<string, string>).Authorization).toBe("Basic " + Buffer.from("AC1:tok").toString("base64"));
    expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({ To: "+19195550148", Body: "Hi", From: "+19195550100" });

    const stopped = twilioTransport({ accountSid: "AC1", authToken: "tok" }, (async () =>
      new Response(JSON.stringify({ code: 21610, message: "Attempt to send to unsubscribed recipient" }), { status: 400 })) as unknown as typeof fetch);
    expect(await stopped.send({ channel: "sms", to: "+19195550148", body: "Hi", from: "+19195550100" })).toMatchObject({ ok: false, optedOut: true });

    const noFrom = twilioTransport({ accountSid: "AC1", authToken: "tok" }, fetchMock as unknown as typeof fetch);
    expect(await noFrom.send({ channel: "sms", to: "+19195550148", body: "Hi" })).toMatchObject({ ok: false, error: expect.stringContaining("texting number") });
  });
});
