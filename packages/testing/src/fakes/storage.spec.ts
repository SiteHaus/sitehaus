import { describe, expect, it } from "@jest/globals";
import { FakeStorage } from "./storage";

describe("FakeStorage", () => {
  it("stores, signs, reports and deletes objects", async () => {
    const s = new FakeStorage();
    expect(
      await s.upload({ key: "a/b.png", body: Buffer.from("x"), contentType: "image/png" }),
    ).toEqual({
      key: "a/b.png",
    });
    expect(await s.exists("a/b.png")).toBe(true);
    expect(await s.getSignedUrl("a/b.png")).toBe("https://storage.test/a/b.png");
    await s.delete("a/b.png");
    expect(await s.exists("a/b.png")).toBe(false);
    expect(s.deleted).toEqual(["a/b.png"]);
    s.reset();
    expect(s.deleted).toEqual([]);
  });
});
