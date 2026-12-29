import { inLanguage } from "@shared/i18n/current";
import { loadLanguage } from "@shared/i18n/load";
import { computerResourcesSchema, panelComputerResources } from "@shared/resources";
import { expect, it } from "vitest";
import { ComputerResources } from "./computerResources";
import { DISK_FILE_SYSTEM_FOR_PATH, DISK_NAME_FOR_MOUNT } from "./diskVolumeProbe";
import type { VolumeRead, VolumeSpace } from "./diskVolumes";
import { DiskWatch } from "./diskWatch";
import { WorkDevices } from "./workDevices";

// Panels receive only this round’s known disks, never a path or a zero for missing space.
const gib = (value: number) => Math.round(value * 1024 ** 3);
const startup = { name: "Startup disk", freeBytes: gib(67), totalBytes: gib(926.4) };
const storage = { name: "Storage", freeBytes: gib(1555.5), totalBytes: gib(1862) };
const system: VolumeSpace = {
  device: 1n,
  mountIdentity: "a".repeat(64),
  volumeIdentity: "b".repeat(64),
  location: { kind: "app-data" },
  diskName: { kind: "startup" },
  freeBytes: startup.freeBytes,
  totalBytes: startup.totalBytes,
};
const external: VolumeSpace = {
  device: 2n,
  mountIdentity: "c".repeat(64),
  volumeIdentity: "d".repeat(64),
  location: { kind: "work-area" },
  diskName: { kind: "named", name: storage.name },
  freeBytes: storage.freeBytes,
  totalBytes: storage.totalBytes,
};

it("projects just the current startup and working-copy disks through the resource and panel contracts", async () => {
  await loadLanguage("de");
  const watch = new DiskWatch({ roots: [], tasks: () => [] });
  let sequence = 0;
  let space: VolumeRead | undefined;
  const receiver = new ComputerResources({
    work: new WorkDevices(),
    local: {
      read: async () => ({
        status: "sampled",
        epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
        sequence: ++sequence,
        sampleMs: 250,
        cpu: { logicalCpus: 14, idleFraction: 0.59 },
        memory: { totalBytes: gib(64), freeBytes: gib(20) },
        ...(space
          ? {
              disk: watch.observe(space, [], sequence * 2000, sequence, {
                processes: [],
                owners: new Map(),
              }),
            }
          : {}),
      }),
    },
  });
  async function check(expected: (typeof startup)[]) {
    const reading = await receiver.refresh(null);
    const view = computerResourcesSchema.parse({
      computers: [{ computerId: null, label: "Home", reading }],
    });
    const raw = view.computers[0]?.reading;
    expect(raw?.status).toBe("fresh");
    if (raw?.status === "fresh")
      expect(raw.disks).toStrictEqual(
        expected.length
          ? expected.map((disk) => (disk === startup ? { ...disk, startup: true } : disk))
          : undefined,
      );
    for (const [tag, name] of [
      ["en", "Startup disk"],
      ["de", "Startvolume"],
    ] as const) {
      const row = inLanguage(tag, () => panelComputerResources(view)).computers[0]?.reading;
      expect(row?.status).toBe("fresh");
      if (row?.status === "fresh")
        expect(row.disks).toStrictEqual(
          expected.length
            ? expected.map((disk) => (disk === startup ? { ...disk, name } : disk))
            : undefined,
        );
    }
  }
  try {
    // An older sampler has no disk field at all.
    await check([]);
    const namesake = { ...external, diskName: { kind: "named", name: "Startup disk" } } as const;
    for (const boot of [true, false]) {
      for (const other of [
        external,
        namesake,
        { ...external, diskName: { kind: "named", name: "/Volumes/Storage" } } as const,
        undefined,
      ]) {
        for (const copies of [0, 1, 2]) {
          space = {
            incomplete: !boot || !other,
            volumes: [...(boot ? [system] : []), ...(other ? [other] : [])],
            placed: Array.from({ length: other ? copies : 0 }, (_, index) => ({
              location: { kind: "task-root", root: "working-copy", taskId: `work-${index}` },
              mountIdentity: external.mountIdentity,
            })),
          };
          await check([
            ...(boot ? [startup] : []),
            ...(other === external && copies ? [storage] : []),
            ...(other === namesake && copies ? [{ ...storage, name: "Startup disk" }] : []),
          ]);
        }
      }
    }
  } finally {
    receiver.dispose();
  }
});

// The watch can identify system roots and conventional volume labels without another read.
it("does not turn arbitrary mount folders or other drive letters into names", () => {
  const diskNameForMount = new Function(`return ${DISK_NAME_FOR_MOUNT}`)();
  const boot = { kind: "startup" };
  const named = { kind: "named", name: "Storage" };
  for (const [platform, drive, mount, expected] of [
    ["darwin", undefined, "/", boot],
    ["darwin", undefined, "/Users", boot],
    ["darwin", undefined, "/private", boot],
    ["darwin", undefined, "/System/Volumes/Data", boot],
    ["darwin", undefined, "/Volumes/Storage", named],
    ["darwin", undefined, "/Volumes/Storage/work", undefined],
    ["darwin", undefined, "/media/user/Storage", undefined],
    ["linux", undefined, "/", boot],
    ["linux", undefined, "/media/user/Storage", named],
    ["linux", undefined, "/run/media/user/Storage", named],
    ["linux", undefined, "/media/user", undefined],
    ["linux", undefined, "/mnt/private", undefined],
    ["linux", undefined, "/Volumes/Storage", undefined],
    ["win32", "C:", "c:\\", boot],
    ["win32", "C:", "D:\\", undefined],
    ["win32", undefined, "C:\\", undefined],
    ["win32", "C:", "C:\\work", undefined],
  ] as const)
    expect(diskNameForMount(platform, drive, mount), mount).toStrictEqual(expected);
});

// The approved rule for issue 1877. A file system is listed once. A disk with the app's data,
// its helper data or a working copy is listed. An unnamed one reads "Work disk". A path never goes to a panel.
const kinds = [
  { fs: "startup", device: 1n, diskName: { kind: "startup" }, fileSystem: undefined },
  // A btrfs /home subvolume: the startup disk again, under a device number of its own.
  { fs: "startup", device: 2n, diskName: { kind: "startup" }, fileSystem: undefined },
  // An ordinary file system mounted twice has one device number.
  { fs: "8:1", device: 3n, diskName: { kind: "named", name: "Storage" }, fileSystem: "8:1" },
  { fs: "8:1", device: 3n, diskName: undefined, fileSystem: "8:1" },
  // Btrfs subvolumes of one file system.
  { fs: "8:2", device: 4n, diskName: undefined, fileSystem: "8:2" },
  { fs: "8:2", device: 5n, diskName: undefined, fileSystem: "8:2" },
  // Windows and a Mac have only the device number to go by.
  { fs: "D", device: 6n, diskName: undefined, fileSystem: undefined },
  { fs: "D", device: 6n, diskName: undefined, fileSystem: undefined },
] as const;
const holdings = [undefined, "app-data", "helper-data", "working-copy"] as const;
type Mounted = { kind: number; holds: (typeof holdings)[number] };

function mixes(length: number, mix: Mounted[] = []): Mounted[][] {
  if (mix.length === length) return [mix];
  return [
    mix,
    ...kinds.flatMap((_, kind) =>
      mix.some((taken) => taken.kind === kind)
        ? []
        : holdings.flatMap((holds) => mixes(length, [...mix, { kind, holds }])),
    ),
  ];
}

it("lists each file system once, under no path, for every mix of up to three volumes", () => {
  const cases = new Map(mixes(3).map((mix) => [JSON.stringify(mix), mix]));
  // 1 empty, 8 x 4 singles, 56 x 16 pairs and 336 x 64 triples.
  expect(cases.size).toBe(1 + 32 + 896 + 21_504);
  for (const [key, mix] of cases) {
    const volumes = mix.map(({ kind }, index): VolumeSpace => {
      const { device, diskName, fileSystem } = kinds[kind] ?? kinds[0];
      return {
        ...system,
        device,
        mountIdentity: String(index).repeat(64),
        diskName,
        fileSystem,
        // Free space names the volume an entry came from.
        freeBytes: kind + 1,
      };
    });
    const placed = mix.flatMap(({ holds }, index) =>
      holds
        ? [
            {
              mountIdentity: String(index).repeat(64),
              location:
                holds === "working-copy"
                  ? ({ kind: "task-root", root: holds, taskId: "work" } as const)
                  : { kind: holds },
            },
          ]
        : [],
    );
    const { volumes: observed, incomplete } = new DiskWatch({ roots: [], tasks: () => [] }).observe(
      { incomplete: false, volumes, placed },
      [],
      0,
      1,
      { processes: [], owners: new Map() },
    );
    // A doubly mounted device still marks the reading incomplete for disk warnings.
    const devices = volumes.map(({ device }) => device);
    expect(incomplete, key).toBe(new Set(devices).size < devices.length);
    const listed = observed.flatMap(({ freeBytes, panelDisk, unnamedDisk }) =>
      panelDisk || unnamedDisk
        ? [
            {
              fs: kinds[freeBytes - 1]?.fs,
              name:
                panelDisk?.kind === "named" ? panelDisk.name : panelDisk ? "startup" : "unnamed",
            },
          ]
        : [],
    );
    const expected = new Map<string, string>();
    for (const { kind, holds } of mix) {
      const { fs, diskName } = kinds[kind] ?? kinds[0];
      if (diskName?.kind === "startup") expected.set(fs, "startup");
      else if (diskName && holds) expected.set(fs, diskName.name);
      else if (!diskName && holds && !expected.has(fs)) expected.set(fs, "unnamed");
    }
    expect(listed.map(({ fs, name }) => `${fs} ${name}`).sort(), key).toStrictEqual(
      [...expected].map(([fs, name]) => `${fs} ${name}`).sort(),
    );
  }
});

it("words an unnamed disk in each viewer's language, never as a new panelDisk kind", async () => {
  await loadLanguage("de");
  const watch = new DiskWatch({ roots: [], tasks: () => [] });
  const disk = watch.observe(
    {
      incomplete: false,
      volumes: [{ ...external, diskName: undefined }],
      placed: [{ mountIdentity: external.mountIdentity, location: { kind: "app-data" } }],
    },
    [],
    0,
    1,
    { processes: [], owners: new Map() },
  );
  // An older main computer refuses a whole reading over a `panelDisk` kind it does not know.
  expect(disk.volumes[0]).not.toHaveProperty("panelDisk");
  expect(disk.volumes[0]).toMatchObject({ unnamedDisk: true });
  const receiver = new ComputerResources({
    work: new WorkDevices(),
    local: {
      read: async () => ({
        status: "sampled",
        epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
        sequence: 1,
        sampleMs: 250,
        cpu: { logicalCpus: 14, idleFraction: 0.59 },
        memory: { totalBytes: gib(64), freeBytes: gib(20) },
        disk,
      }),
    },
  });
  try {
    const view = computerResourcesSchema.parse({
      computers: [{ computerId: null, label: "Home", reading: await receiver.refresh(null) }],
    });
    const bytes = { freeBytes: storage.freeBytes, totalBytes: storage.totalBytes };
    expect(view.computers[0]?.reading).toMatchObject({
      disks: [{ unnamed: true, name: "Work disk", ...bytes }],
    });
    const worded = inLanguage("de", () => panelComputerResources(view)).computers[0]?.reading;
    expect(worded?.status === "fresh" && worded.disks).toStrictEqual([
      { name: "Arbeitsvolume", ...bytes },
    ]);
  } finally {
    receiver.dispose();
  }
});

// Real /proc/self/mountinfo lines from an Omarchy btrfs install and its own /boot partition.
// The rest come from WSL 2 (checkpoint-restore/criu issue 2076) and tmpfs mounts stacked privately.
it("tells which file system holds a path from Linux's mount list", () => {
  const fileSystemFor = new Function(`return ${DISK_FILE_SYSTEM_FOR_PATH}`)();
  const btrfs = [
    "35 2 0:32 /@ / rw,noatime shared:1 - btrfs /dev/mapper/omarchy_root rw,compress=zstd:1,ssd,space_cache=v2,subvolid=256,subvol=/@",
    "60 35 0:32 /@home /home rw,noatime shared:154 - btrfs /dev/mapper/omarchy_root rw,compress=zstd:1,ssd,space_cache=v2,subvolid=257,subvol=/@home",
    "212 35 259:5 / /boot rw,relatime shared:213 - vfat /dev/nvme0n1p6 rw,fmask=0077,dmask=0077,codepage=437,iocharset=ascii,shortname=mixed,utf8,errors=remount-ro",
  ].join("\n");
  const wsl = [
    "60 44 8:32 / / rw,relatime - ext4 /dev/sdc rw,discard,errors=remount-ro,data=ordered",
    "131 60 0:59 / /mnt/c rw,noatime - 9p drvfs rw,dirsync,aname=drvfs;path=C:\\;uid=1000;gid=1000;symlinkroot=/mnt/,mmap,access=client,msize=262144,trans=virtio",
  ].join("\n");
  const stacked = [
    btrfs,
    "776 611 0:75 / /mnt rw,relatime - tmpfs first rw,uid=1000,gid=1000,inode64,huge=advise",
    "777 776 0:77 / /mnt/Team\\040Disk rw,relatime - tmpfs second rw,uid=1000,gid=1000,inode64,huge=advise",
    "778 777 0:99 / /mnt/Team\\040Disk rw,relatime - tmpfs third rw,uid=1000,gid=1000,inode64,huge=advise",
  ].join("\n");
  for (const [list, path, fileSystem, startup] of [
    [btrfs, "/var/lib", "0:32", true],
    [btrfs, "/home/user/.config/infinitary", "0:32", true],
    [btrfs, "/boot", "259:5", false],
    [btrfs, "/bootstrap", "0:32", true],
    [wsl, "/home/user", "8:32", true],
    [wsl, "/mnt/c/work", "0:59", false],
    [stacked, "/mnt/notes", "0:75", false],
    [stacked, "/mnt/Team Disk/work", "0:99", false],
  ] as const)
    expect(fileSystemFor(list, path), path).toStrictEqual({ fileSystem, startup });
  // Without the root's line nothing says which disk is the startup one.
  expect(fileSystemFor("", "/home/user")).toBeUndefined();
});
