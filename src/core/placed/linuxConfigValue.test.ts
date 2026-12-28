import { beforeEach, describe, expect, it, vi } from "vitest";

const programOutput = vi.fn();
vi.mock("../programThread", () => ({ programOutput }));

describe("the Linux configuration read", () => {
  beforeEach(() => {
    vi.resetModules();
    programOutput.mockReset();
  });

  it("asks the program thread for getconf and keeps a good answer", async () => {
    programOutput.mockResolvedValue("4096\n");
    const { linuxConfigValue } = await import("./processResources");
    expect(await linuxConfigValue("PAGESIZE")).toBe(4096);
    expect(await linuxConfigValue("PAGESIZE")).toBe(4096);
    expect(programOutput).toHaveBeenCalledTimes(1);
    expect(programOutput.mock.calls[0]?.[0]).toMatchObject({ file: "getconf", args: ["PAGESIZE"] });
  });

  it("asks again after a failed or non-positive answer", async () => {
    programOutput.mockRejectedValueOnce(new Error("no getconf")).mockResolvedValueOnce("0\n");
    programOutput.mockResolvedValue("100\n");
    const { linuxConfigValue } = await import("./processResources");
    expect(await linuxConfigValue("CLK_TCK")).toBeUndefined();
    expect(await linuxConfigValue("CLK_TCK")).toBeUndefined();
    expect(await linuxConfigValue("CLK_TCK")).toBe(100);
  });
});
