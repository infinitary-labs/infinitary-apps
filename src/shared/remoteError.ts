/** Only this opt-in type carries details across a link; arbitrary Error properties stay local. */
export class ErrorWithDetails extends Error {
  constructor(
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export type ErrorResult = { ok: false; error: string; errorDetails?: unknown };

export function errorResult(error: unknown): ErrorResult {
  return {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    ...(error instanceof ErrorWithDetails && error.details !== undefined
      ? { errorDetails: error.details }
      : {}),
  };
}

export function errorFromResult(result: { error: string; errorDetails?: unknown }): Error {
  return result.errorDetails === undefined
    ? new Error(result.error)
    : new ErrorWithDetails(result.error, result.errorDetails);
}
