// A program that read a terminals' holder's key, and asks it what runs there
// without the app's own code: what one of the crew's programs could do.
// `node holderCaller.mjs <record>` prints each line it heard.
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect } from "node:net";

/** Every line the holder of `record` says to a caller holding its key. */
export function askHolder({ port, key }) {
  return new Promise((resolve) => {
    let said = "";
    let proved = false;
    const socket = connect(port, "127.0.0.1");
    socket.on("error", () => {});
    socket.on("close", () => resolve(said.trim().split("\n")));
    socket.on("data", (data) => {
      said += data;
      const lines = said.split("\n");
      if (!proved && lines.length > 1) {
        proved = true;
        const proof = createHmac("sha256", key)
          .update(`service\n${JSON.parse(lines[0]).nonce}\nmine`)
          .digest("base64url");
        socket.write(`${JSON.stringify({ nonce: "mine", proof, pid: process.pid })}\n`);
      }
      // Asked only once it is let in, and it hangs up on what it was told.
      if (lines.length === 3) socket.write(`${JSON.stringify({ ask: 1, what: "list" })}\n`);
      if (lines.length > 3) socket.destroy();
    });
  });
}

if (process.argv[2])
  console.log((await askHolder(JSON.parse(readFileSync(process.argv[2], "utf8")))).join("\n"));
