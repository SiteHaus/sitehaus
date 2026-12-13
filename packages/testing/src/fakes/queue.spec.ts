import { describe, expect, it } from "@jest/globals";
import { FakeQueue } from "./queue";

describe("FakeQueue", () => {
  it("records jobs in order and clears on reset", async () => {
    const q = new FakeQueue();
    await q.add("a", { n: 1 });
    await q.add("b", { n: 2 }, { attempts: 3 });
    expect(q.jobs).toEqual([
      { name: "a", data: { n: 1 } },
      { name: "b", data: { n: 2 } },
    ]);
    q.reset();
    expect(q.jobs).toEqual([]);
  });
});
