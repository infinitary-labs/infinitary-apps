import type { TaskRecord } from "../storage/taskRecords";

export function reviewCardBuilder(
  emitter: TaskRecord | undefined,
  actions: number,
): string | undefined {
  return emitter?.shape?.kind === "review" &&
    emitter.shape.kind_source === "host:review" &&
    emitter.parentId &&
    actions > 0
    ? emitter.parentId
    : undefined;
}

export function checkReviewBinding(
  builder: string | undefined,
  binding: { checks?: string[]; gaps?: string[] },
  requests: string[],
  current: TaskRecord,
): void {
  const onlyChecks = requests.every(
    (id) =>
      current.delivery?.liveValidation?.permissions.find((item) => item.request.id === id)?.request
        .kind === "check",
  );
  if (
    binding.checks?.length &&
    (!builder || binding.gaps?.length || new Set(requests).size !== requests.length || !onlyChecks)
  )
    // i18n-exempt: this refusal is served to the crewmate, not shown to the person.
    throw new Error("A review finding's checks must be distinct check requests on its builder.");
  if (builder && !onlyChecks)
    // i18n-exempt: this refusal is served to the crewmate, not shown to the person.
    throw new Error("A review finding can bind only check requests on its builder.");
}

export function refuseRebinding(
  builder: string | undefined,
  requests: string[],
  current: TaskRecord,
  cards: { get(id: string): { taskId?: string } | undefined },
): void {
  if (
    builder &&
    requests.some((id) => {
      const decision = current.delivery?.liveValidation?.permissions.find(
        (item) => item.request.id === id,
      )?.decision;
      return decision && cards.get(decision.card)?.taskId === builder;
    })
  )
    // i18n-exempt: this refusal is served to the crewmate, not shown to the person.
    throw new Error("A builder's open approval card already asks about one of these checks.");
}

export function validationRequestsOf(binding: {
  request: string;
  gaps?: string[];
  checks?: string[];
}): string[] {
  return [binding.request, ...(binding.gaps ?? []), ...(binding.checks ?? [])];
}
