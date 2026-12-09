import { describe, expect, it } from "@jest/globals";
import { FakeResend } from "./resend";

const msg = (to: string, subject = "Hi") => ({ from: "noreply@x.test", to: [to], subject });

describe("FakeResend", () => {
  it("records each send and returns a Resend-shaped success", async () => {
    const resend = new FakeResend();

    const result = await resend.emails.send(msg("a@x.test"));

    expect(result).toEqual({ data: { id: "fake_1" }, error: null });
    expect(resend.sent).toEqual([msg("a@x.test")]);
  });

  it("gives each send a new id", async () => {
    const resend = new FakeResend();
    await resend.emails.send(msg("a@x.test"));
    const second = await resend.emails.send(msg("b@x.test"));
    expect(second.data.id).toBe("fake_2");
  });

  it("lastTo returns the latest message for an address", async () => {
    const resend = new FakeResend();
    await resend.emails.send(msg("a@x.test", "first"));
    await resend.emails.send(msg("b@x.test", "other"));
    await resend.emails.send(msg("a@x.test", "second"));

    expect(resend.lastTo("a@x.test")?.subject).toBe("second");
    expect(resend.lastTo("nobody@x.test")).toBeUndefined();
  });

  it("reset clears recorded messages and restarts ids", async () => {
    const resend = new FakeResend();
    await resend.emails.send(msg("a@x.test"));

    resend.reset();

    expect(resend.sent).toEqual([]);
    expect((await resend.emails.send(msg("a@x.test"))).data.id).toBe("fake_1");
  });
});
