/**
 * The lines macOS's privacy log prints for one request for a device, made up
 * with the shape of real ones (docs/macos-privacy.md): the fields, their
 * order and the system daemon that asks for the program are the log's; every
 * name, path and number is invented.
 */
export type CaptureRequest = {
  request: string;
  service?: string;
  preflight?: boolean;
  responsible: number;
  accessing: number;
  program: string;
};

const logged = (eventMessage: string) =>
  JSON.stringify({ subsystem: "com.apple.TCC", category: "access", eventMessage });

const process = (pid: number, path: string) =>
  `TCCDProcess: identifier=${path.split("/").at(-1)}, pid=${pid}, auid=501, euid=501, binary_path=${path}`;

export function captureContext(request: CaptureRequest): string {
  const { service = "kTCCServiceMicrophone", preflight = false } = request;
  return logged(
    `AUTHREQ_CTX: msgID=${request.request}, function=TCCAccessRequest, service=${service}, preflight=${preflight ? "yes" : "no"}, query=1, client_dict=(null), daemon_dict=<private>`,
  );
}

export function captureAttribution(request: CaptureRequest): string {
  return logged(
    `AUTHREQ_ATTRIBUTION: msgID=${request.request}, attribution={responsible={${process(request.responsible, "/Applications/Example.app/Contents/MacOS/Example")}}, accessing={${process(request.accessing, request.program)}}, requesting={${process(210, "/usr/sbin/exampled")}}, },`,
  );
}

/** macOS's `authValue`: 0 refused, 1 not decided, 2 allowed. */
export function captureResult(request: string, authValue: 0 | 1 | 2): string {
  return logged(
    `AUTHREQ_RESULT: msgID=${request}, authValue=${authValue}, authReason=2, authVersion=1, desired_auth=0, error=(null),`,
  );
}
