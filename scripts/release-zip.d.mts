interface Reading {
  github: unknown;
  repo: { owner: string; repo: string };
  runId: number;
  pauseMs?: number;
  pause?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}
export declare const SIGNING_JOB: string;
export declare const ZIP_ARTIFACT: RegExp;
/** Waits for the signing job's checked zip in run `runId` and answers its artifact id. */
export declare function findSignedZip(options: Reading): Promise<number>;
export declare const OTHER_COPIES_JOB: string;
export declare const OTHER_COPIES_ARTIFACT: RegExp;
/** Waits for the hosted check's list of checked copies in run `runId` and answers its artifact id. */
export declare function findOtherCopies(options: Reading): Promise<number>;
