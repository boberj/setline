import type { TrackView } from "../shared/types";
import { config } from "./config";
import { candidatePrompt, OUTPUT_SCHEMA, parseRows, SYSTEM_PROMPT, type RawRow, type ScreenshotImage } from "./screenshots";

/**
 * Screenshot reading with a vision model running locally in Ollama
 * (https://ollama.com). Free and private: the screenshots never leave your
 * computer. Configure with OLLAMA_URL and OLLAMA_MODEL in `.env`.
 *
 * Differences from the Claude reader, and why:
 * - One screenshot per request. Local models have smaller context windows, and
 *   each image already costs thousands of tokens.
 * - `format` passes our JSON schema to Ollama, which constrains generation so
 *   the answer always parses, even from a small model.
 * - Streaming is used even though we only need the final text: a slow
 *   computer can take minutes per screenshot, and a non-streamed request
 *   would hit Node's 5-minute wait-for-response-headers limit.
 */

export interface OllamaStatus {
  reachable: boolean;
  model: string;
  /** Whether OLLAMA_MODEL is among the models pulled into Ollama. */
  installed: boolean;
}

/** Quick check used by the UI: is Ollama running, and is the configured model pulled? */
export async function ollamaStatus(): Promise<OllamaStatus> {
  const status = { reachable: false, model: config.ollamaModel, installed: false };
  try {
    const res = await fetch(`${config.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return status;
    const json = (await res.json()) as { models?: { name: string }[] };
    status.reachable = true;
    // "qwen3-vl" and "qwen3-vl:latest" name the same model.
    const want = config.ollamaModel.includes(":") ? config.ollamaModel : `${config.ollamaModel}:latest`;
    status.installed = (json.models ?? []).some((m) => m.name === want);
  } catch {
    // Not running (connection refused) or too slow to answer: report unreachable.
  }
  return status;
}

export async function readWithOllama(images: ScreenshotImage[], candidates: TrackView[]): Promise<RawRow[]> {
  const rows: RawRow[] = [];
  for (const img of images) rows.push(...(await readOne(img, candidates)));
  return rows;
}

async function readOne(img: ScreenshotImage, candidates: TrackView[]): Promise<RawRow[]> {
  let res: Response;
  try {
    res = await fetch(`${config.ollamaUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: config.ollamaModel,
        stream: true,
        format: OUTPUT_SCHEMA,
        // temperature 0: we want the most literal reading, not creativity.
        // num_ctx: room for the image (thousands of tokens), the candidate list and the answer.
        options: { temperature: 0, num_ctx: 16384 },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: candidatePrompt(candidates), images: [img.data] },
        ],
      }),
    });
  } catch {
    throw new Error(
      `Can't reach Ollama at ${config.ollamaUrl}. Start the Ollama app (or run \`ollama serve\`), or fix OLLAMA_URL in .env.`,
    );
  }
  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    if (res.status === 404 || /not found/i.test(body?.error ?? "")) {
      throw new Error(`Ollama doesn't have the model "${config.ollamaModel}". Run: ollama pull ${config.ollamaModel}`);
    }
    throw new Error(`Ollama error ${res.status}: ${body?.error ?? res.statusText}`);
  }

  // The streamed body is NDJSON: one JSON object per line, each carrying the
  // next piece of the answer in message.content. Collect them all.
  let text = "";
  let buffer = "";
  const decoder = new TextDecoder();
  const handleLine = (line: string) => {
    if (!line.trim()) return;
    const chunk = JSON.parse(line) as { message?: { content?: string }; error?: string };
    if (chunk.error) throw new Error(`Ollama error: ${chunk.error}`);
    text += chunk.message?.content ?? "";
  };
  for await (const part of res.body) {
    buffer += decoder.decode(part as Uint8Array, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    lines.forEach(handleLine);
  }
  handleLine(buffer);
  return parseRows(text);
}
