export type ComputerOp = "computer.list" | "computer.click" | "computer.set-value";

export type ComputerResult = {
  text?: string;
  data?: Record<string, unknown>;
  refused?: string;
};

export type ComputerConnection = {
  call: (
    command: string,
    op: ComputerOp,
    input: Record<string, unknown>,
  ) => Promise<
    | { kind: "answer"; answer: ComputerResult }
    | { kind: "earlier"; answer: ComputerResult }
    | { kind: "running"; command: string }
    | { kind: "busy"; command: string }
  >;
};
