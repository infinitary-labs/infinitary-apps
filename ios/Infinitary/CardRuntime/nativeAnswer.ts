/**
 * The value in native code's answer to an ask. The iPhone hands a page the computer's JSON as text, which the page parses
 * in its own process: WebKit copies every member of an object on the app's main thread, and a whole board held it for
 * most of a second. Android's whole answer already crosses as text, written off the UI thread.
 */
export async function nativeAnswer(answer: Promise<unknown>): Promise<unknown> {
  const held = (await answer) as { json: string } | { value: unknown };
  return "json" in held ? JSON.parse(held.json) : held.value;
}
