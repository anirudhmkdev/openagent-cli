export {};

let buffer = Buffer.alloc(0);
const send = (message: unknown) => {
  const body = JSON.stringify(message);
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
};
for await (const chunk of Bun.stdin.stream()) {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const end = buffer.indexOf("\r\n\r\n");
    if (end < 0) break;
    const length = Number(
      buffer
        .subarray(0, end)
        .toString()
        .match(/Content-Length:\s*(\d+)/i)?.[1],
    );
    if (buffer.length < end + 4 + length) break;
    const message = JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString());
    buffer = buffer.subarray(end + 4 + length);
    if (message.method === "initialize")
      send({ jsonrpc: "2.0", id: message.id, result: { capabilities: { textDocumentSync: 1 } } });
    if (message.method === "shutdown") send({ jsonrpc: "2.0", id: message.id, result: null });
    if (message.method === "exit") process.exit(0);
    if (message.method === "textDocument/didOpen") {
      const { uri, version } = message.params.textDocument;
      send({
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: { uri, version, diagnostics: [] },
      });
      setTimeout(
        () =>
          send({
            jsonrpc: "2.0",
            method: "textDocument/publishDiagnostics",
            params: {
              uri,
              version,
              diagnostics: [
                {
                  message: "semantic diagnostic after syntax phase",
                  severity: 1,
                  range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
                },
              ],
            },
          }),
        150,
      );
    }
  }
}
