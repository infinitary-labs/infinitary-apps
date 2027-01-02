import type { CoreInvokeChannel, InvokeRequest, InvokeResponse } from "@shared/ipc";
import type { CoreServices } from "../coreServices";

type BackupHandlers = {
  [C in Extract<CoreInvokeChannel, `inf:backup:${string}`>]: (
    ...args: InvokeRequest<C>
  ) => Promise<InvokeResponse<C>> | InvokeResponse<C>;
};

/** The panels backup's channels; the core dispatcher validates each request first. */
export function backupHandlers(services: Pick<CoreServices, "backup">): BackupHandlers {
  const { backup } = services;
  return {
    "inf:backup:view": () => backup.view(),
    "inf:backup:repositories": () => backup.repositories(),
    "inf:backup:installs": ({ repository }) => backup.installs(repository),
    "inf:backup:attach": (ask) => backup.attach(ask),
    "inf:backup:retry": () => backup.retry(),
    "inf:backup:stop": () => backup.stop(),
    "inf:backup:restore": (ask) => backup.restore(ask),
  };
}
