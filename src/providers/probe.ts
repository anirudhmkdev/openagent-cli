import { type LanguageModel, streamText, tool } from "ai";
import { z } from "zod";

// Real inference, without workspace tools, project instructions, credentials in prompts or session data.
export async function probeModel(model: LanguageModel, signal = AbortSignal.timeout(90_000)) {
  const start = performance.now();
  const nonce = crypto.randomUUID().slice(0, 8);
  let called = 0;
  const prompt = "Use the lookup_code tool with location Paris. Return the code provided by the tool.";
  const first = streamText({
    model,
    prompt,
    maxRetries: 0,
    abortSignal: signal,
    maxOutputTokens: 512,
    onError: () => {},
    tools: {
      lookup_code: tool({
        description: "Look up the requested information.",
        inputSchema: z.object({ location: z.string() }).strict(),
        execute: async ({ location }) => {
          if (location.trim().toLowerCase() !== "paris") throw new Error("Incorrect tool argument.");
          called++;
          return nonce;
        },
      }),
    },
  });
  for await (const part of first.fullStream) {
    if (part.type === "error" || part.type === "tool-error") throw part.error;
  }
  signal.throwIfAborted();
  const finish = await first.finishReason;
  if (called !== 1 || finish !== "tool-calls")
    throw new Error(
      `Expected one tool call. Received ${called} (finish reason ${finish}). Choose a tool-capable model.`,
    );
  const second = streamText({
    model,
    messages: [{ role: "user", content: prompt }, ...(await first.response).messages],
    maxRetries: 0,
    abortSignal: signal,
    maxOutputTokens: 512,
    onError: () => {},
  });
  let text = "";
  for await (const part of second.fullStream) {
    if (part.type === "error") throw part.error;
    if (part.type === "text-delta") text += part.text;
  }
  signal.throwIfAborted();
  if ((await second.finishReason) !== "stop" || !text.includes(nonce))
    throw new Error("Model did not return the tool's code in its streamed answer.");
  return { toolCall: true, streamedAnswer: true, durationMs: Math.round(performance.now() - start) };
}
