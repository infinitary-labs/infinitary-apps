/** Every line a terminals' holder says to a caller holding its key. */
export function askHolder(record: { port: number; key: string }): Promise<string[]>;
