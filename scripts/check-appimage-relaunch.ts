import { startAppImageAfterExit } from "../src/main/appImageRestart.ts";

// The check's driver. It starts the replaced file through the production
// helper, then exits, so the helper's wait sees this process end.
const target = process.argv[2];
const proof = process.argv[3];
if (!target || !proof) {
  console.error("usage: check-appimage-relaunch.ts <AppImage> <proof-file>");
  process.exit(2);
}

const oldMount = "/tmp/old-appimage-mount";
startAppImageAfterExit({
  target,
  args: [],
  pid: process.pid,
  env: {
    APPDIR: oldMount,
    APPIMAGE: `${oldMount}/old.AppImage`,
    ARGV0: "old",
    OWD: oldMount,
    PATH: `${oldMount}/usr/bin:/usr/bin:/bin`,
    LD_LIBRARY_PATH: `${oldMount}/usr/lib:/usr/lib`,
    INFINITARY_APPIMAGE_PROOF: proof,
    HOME: process.env.HOME ?? "/tmp",
  },
});
process.exit(0);
