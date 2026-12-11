// Stands in for the Resend client in tests: records every message instead of
// sending it. Matches the shape apps/api's EmailService passes to emails.send.

export type SentEmail = {
  from: string;
  to: string[];
  subject: string;
  html?: string;
  text?: string;
  replyTo?: string[];
  tags?: { name: string; value: string }[];
};

export class FakeResend {
  sent: SentEmail[] = [];
  private nextId = 1;

  readonly emails = {
    send: async (msg: SentEmail): Promise<{ data: { id: string }; error: null }> => {
      this.sent.push(msg);
      return { data: { id: `fake_${this.nextId++}` }, error: null };
    },
  };

  lastTo(address: string): SentEmail | undefined {
    return [...this.sent].reverse().find((m) => m.to.includes(address));
  }

  /** The first 6-digit code in the latest message to address (text, else html). */
  lastCodeTo(address: string): string | undefined {
    const m = this.lastTo(address);
    return (m?.text ?? m?.html ?? "").match(/\b\d{6}\b/)?.[0];
  }

  reset(): void {
    this.sent = [];
    this.nextId = 1;
  }
}
