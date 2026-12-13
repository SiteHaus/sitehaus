// Stands in for a BullMQ Queue in integration tests: records add() calls
// instead of writing jobs to Redis.

export class FakeQueue {
  jobs: { name: string; data: unknown }[] = [];
  private nextId = 1;

  async add(name: string, data: unknown, _opts?: unknown): Promise<{ id: string }> {
    this.jobs.push({ name, data });
    return { id: String(this.nextId++) };
  }

  reset(): void {
    this.jobs = [];
  }
}
