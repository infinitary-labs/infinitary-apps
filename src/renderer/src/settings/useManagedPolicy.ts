import type { ManagedPolicy } from "@shared/managedPolicy";
import { useEffect, useState } from "react";

/** The first mate's computer's policy, read once and followed on every push; null before the read. */
export function useManagedPolicy(): ManagedPolicy | null {
  return useManagedPolicyRead().policy;
}

export function useManagedPolicyRead() {
  const [read, setRead] = useState<{ policy: ManagedPolicy | null; failed: boolean }>({
    policy: null,
    failed: false,
  });

  useEffect(() => {
    let live = true;
    // A push can overtake the read's answer, which is then the older of the
    // two (docs/connection.md, "Pacing and liveness"), so it never replaces one.
    let pushed = false;
    void window.infinitary.policy
      .get()
      .then((read) => {
        if (live && !pushed) setRead({ policy: read, failed: false });
      })
      .catch(() => {
        if (live && !pushed) setRead({ policy: null, failed: true });
      });
    const stop = window.infinitary.policy.onChange((next) => {
      pushed = true;
      setRead({ policy: next, failed: false });
    });
    return () => {
      live = false;
      stop();
    };
  }, []);

  return read;
}
