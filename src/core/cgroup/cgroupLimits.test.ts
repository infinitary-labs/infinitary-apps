import { describe, expect, it } from "vitest";
import {
  cpuLimitFromCfs,
  cpuLimitFromCpuMax,
  limitedProcessors,
  memoryLimitFromText,
  parseProcCgroup,
  readCgroupLimits,
  workingSetBytes,
} from "./cgroupLimits";

/** Files as a Kubernetes pod limited to 4 CPUs and 16 GiB shows them (cgroup v2, own cgroup namespace). */
const podV2: Record<string, string> = {
  "/proc/self/cgroup": "0::/\n",
  "/sys/fs/cgroup/cgroup.controllers": "cpuset cpu io memory hugetlb pids rdma misc\n",
  "/sys/fs/cgroup/cpu.max": "400000 100000\n",
  "/sys/fs/cgroup/memory.max": "17179869184\n",
  "/sys/fs/cgroup/memory.current": "6442450944\n",
  "/sys/fs/cgroup/memory.stat":
    "anon 4294967296\nfile 2147483648\nkernel_stack 1048576\nactive_file 536870912\ninactive_file 1073741824\nslab 8388608\n",
  "/sys/fs/cgroup/cpu.stat":
    "usage_usec 91000000\nuser_usec 60000000\nsystem_usec 31000000\nnr_periods 1200\nnr_throttled 3\nthrottled_usec 40000\n",
};

/** A pod with no limits: the same files with `max` where a cap would be. */
const unlimitedV2: Record<string, string> = {
  ...podV2,
  "/sys/fs/cgroup/cpu.max": "max 100000\n",
  "/sys/fs/cgroup/memory.max": "max\n",
};

/** A cgroup v1 container limited to 2.5 CPUs and 8 GiB, outside a cgroup namespace. */
const podV1: Record<string, string> = {
  "/proc/self/cgroup":
    "12:memory:/kubepods/burstable/pod1/abc\n4:cpu,cpuacct:/kubepods/burstable/pod1/abc\n1:name=systemd:/x\n",
  "/sys/fs/cgroup/cpu,cpuacct/kubepods/burstable/pod1/abc/cpu.cfs_quota_us": "250000\n",
  "/sys/fs/cgroup/cpu,cpuacct/kubepods/burstable/pod1/abc/cpu.cfs_period_us": "100000\n",
  "/sys/fs/cgroup/cpu,cpuacct/kubepods/burstable/pod1/abc/cpuacct.usage": "5000000000\n",
  "/sys/fs/cgroup/cpu,cpuacct/cpu.cfs_period_us": "100000\n",
  "/sys/fs/cgroup/cpu,cpuacct/cpu.cfs_quota_us": "-1\n",
  "/sys/fs/cgroup/memory/kubepods/burstable/pod1/abc/memory.limit_in_bytes": "8589934592\n",
  "/sys/fs/cgroup/memory/kubepods/burstable/pod1/abc/memory.usage_in_bytes": "3221225472\n",
  "/sys/fs/cgroup/memory/kubepods/burstable/pod1/abc/memory.stat":
    "cache 1073741824\ntotal_inactive_file 536870912\n",
  "/sys/fs/cgroup/memory/memory.limit_in_bytes": "9223372036854771712\n",
};

const reader = (files: Record<string, string>) => ({
  root: "/",
  read: (path: string) => files[path],
});

describe("a container's limits from its cgroup files", () => {
  it("reads 4 CPUs and 16 GiB from a cgroup v2 pod, with usage as the working set", () => {
    expect(readCgroupLimits(reader(podV2))).toEqual({
      cpuLimit: 4,
      cpuLevels: [{ limit: 4, usageUsec: 91_000_000 }],
      memoryLimitBytes: 16 * 1024 ** 3,
      memoryRoomBytes: 16 * 1024 ** 3 - (6 * 1024 ** 3 - 1024 ** 3),
    });
  });

  it("reads nothing from a pod that sets no limit", () => {
    expect(readCgroupLimits(reader(unlimitedV2))).toBeUndefined();
  });

  it("reads nothing where there is no cgroup, as on a Mac", () => {
    expect(readCgroupLimits(reader({}))).toBeUndefined();
  });

  it("reads a cgroup v1 container's quota and cap at its own path, ignoring the unlimited root", () => {
    expect(readCgroupLimits(reader(podV1))).toEqual({
      cpuLimit: 2.5,
      cpuLevels: [{ limit: 2.5, usageUsec: 5_000_000 }],
      memoryLimitBytes: 8 * 1024 ** 3,
      memoryRoomBytes: 8 * 1024 ** 3 - (3 * 1024 ** 3 - 536870912),
    });
  });

  it("takes an ancestor's cap on a nested cgroup v2 group", () => {
    const nested = {
      ...unlimitedV2,
      "/proc/self/cgroup": "0::/kubepods/pod1/abc\n",
      "/sys/fs/cgroup/kubepods/pod1/memory.max": "4294967296\n",
      "/sys/fs/cgroup/kubepods/pod1/abc/memory.max": "max\n",
    };
    expect(readCgroupLimits(reader(nested))?.memoryLimitBytes).toBe(4 * 1024 ** 3);
  });

  it("counts a parent's cap against the parent's usage, which its sibling groups fill", () => {
    const GIB = 1024 ** 3;
    const shared = {
      ...unlimitedV2,
      "/proc/self/cgroup": "0::/kubepods/pod1/abc\n",
      "/sys/fs/cgroup/kubepods/pod1/memory.max": `${4 * GIB}\n`,
      "/sys/fs/cgroup/kubepods/pod1/memory.current": `${3.5 * GIB}\n`,
      "/sys/fs/cgroup/kubepods/pod1/cpu.max": "200000 100000\n",
      "/sys/fs/cgroup/kubepods/pod1/cpu.stat": "usage_usec 70000000\n",
      "/sys/fs/cgroup/kubepods/pod1/abc/memory.current": `${0.5 * GIB}\n`,
      "/sys/fs/cgroup/kubepods/pod1/abc/cpu.stat": "usage_usec 1000000\n",
    };
    const limits = readCgroupLimits(reader(shared));
    expect(limits?.memoryRoomBytes).toBe(0.5 * GIB);
    expect(limits?.cpuLevels).toEqual([{ limit: 2, usageUsec: 70_000_000 }]);
  });
});

describe("the parts of a reading", () => {
  it("parses cpu.max, whose quota may be max", () => {
    expect(cpuLimitFromCpuMax("150000 100000\n")).toBe(1.5);
    expect(cpuLimitFromCpuMax("max 100000\n")).toBeUndefined();
    expect(cpuLimitFromCpuMax(undefined)).toBeUndefined();
  });

  it("treats a v1 quota of -1 and a v1 cap near 2^63 as no limit", () => {
    expect(cpuLimitFromCfs("-1\n", "100000\n")).toBeUndefined();
    expect(memoryLimitFromText("9223372036854771712\n")).toBeUndefined();
    expect(memoryLimitFromText("max\n")).toBeUndefined();
  });

  it("subtracts inactive file cache from usage and never goes below zero", () => {
    expect(workingSetBytes("100\n", "inactive_file 300\n", "inactive_file")).toBe(0);
    expect(workingSetBytes("0\n", undefined, "inactive_file")).toBe(0);
    expect(workingSetBytes(undefined, "inactive_file 1\n", "inactive_file")).toBeUndefined();
  });

  it("splits /proc/self/cgroup into v2 and v1 paths", () => {
    expect(parseProcCgroup("0::/a/b\n").v2).toBe("/a/b");
    expect([...parseProcCgroup("4:cpu,cpuacct:/x\n").v1]).toEqual([
      ["cpu", "/x"],
      ["cpuacct", "/x"],
    ]);
  });

  it("limits processors to the whole CPUs of the quota, at least one, never above the count", () => {
    expect(limitedProcessors(48, { cpuLimit: 4 })).toBe(4);
    expect(limitedProcessors(48, { cpuLimit: 0.5 })).toBe(1);
    expect(limitedProcessors(2, { cpuLimit: 4 })).toBe(2);
    expect(limitedProcessors(48, undefined)).toBe(48);
  });
});
