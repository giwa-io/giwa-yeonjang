import { describe, it, expect } from "vitest";

describe("@giwa-io/core", () => {
  it("should be importable", async () => {
    const mod = await import("@giwa-io/core");
    expect(mod).toBeDefined();
  });
});

