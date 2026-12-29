# Work disks

A computer's fresh reading lists the disks its work is on (`docs/helper.md`, "Shared live readings").
This page owns which volumes `disks` holds (`panelMarks`, `src/core/placed/diskWatch.ts`).

- The startup disk.
- A disk holding the app's data, its helper data or an open task's working copy.
  It reads under its name, or as “Work disk” where it has none.

Each file system appears once.
A named disk comes first where one file system is also mounted elsewhere.
Where mounts share a `stat` device number, disk warnings cannot tell their writers apart, so the reading is incomplete.
Panels still get the free space: the entry reads `unknown`, and its growth list is empty.

On Linux, the thread that reads a volume also reads `/proc/self/mountinfo` (`DISK_FILE_SYSTEM_FOR_PATH`, `src/core/placed/diskVolumeProbe.ts`).
A mount with the `major:minor` of `/`, such as a btrfs `/home` subvolume, is the startup disk, and two mounts that share one `major:minor` are one file system.
`stat` cannot tell, since each btrfs subvolume has a device number of its own.
An unreadable list leaves a disk as its mount names it.

A disk with no name is marked by `unnamedDisk` beside `panelDisk`, never by a `panelDisk` kind.
An older home ignores the mark: it drops that disk and keeps the reading.
