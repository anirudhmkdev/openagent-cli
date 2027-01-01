export function streamResponse(
  content: string | { name: string; input: unknown; id?: string },
  finishReason?: string,
) {
  const isTool = typeof content !== "string";
  const delta = isTool
    ? {
        tool_calls: [
          {
            index: 0,
            id: content.id ?? crypto.randomUUID(),
            type: "function",
            function: { name: content.name, arguments: JSON.stringify(content.input) },
          },
        ],
      }
    : { content };
  const base = { id: crypto.randomUUID(), object: "chat.completion.chunk", created: 1, model: "fixture" };
  return new Response(
    `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: finishReason ?? (isTool ? "tool_calls" : "stop") }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
}
