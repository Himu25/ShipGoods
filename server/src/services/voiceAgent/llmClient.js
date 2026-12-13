import { AGENT_INSTRUCTIONS_HI, REFUSE_HI, looksLikeInjection, sanitizeAssistantText } from "./guardrails.js";
import { AGENT_TOOLS, executeAgentTool } from "./tools.js";
import { GENERIC_TROUBLE_REPLY_HI } from "./constants.js";

const MAX_TOOL_LOOPS = 4;
const REQUEST_TIMEOUT_MS = 20000;

// Sarvam's voice-tuned LLM is the primary brain (same vendor as the voice
// and the phone agent); Groq, when configured, is the backup for a Sarvam
// error or rate limit. Both speak the OpenAI chat-completions format.
function providers() {
  const list = [];
  if (process.env.SARVAM_API_KEY) {
    list.push({
      name: "sarvam",
      url: "https://api.sarvam.ai/v1/chat/completions",
      headers: { "api-subscription-key": process.env.SARVAM_API_KEY },
      model: process.env.SARVAM_LLM_MODEL || "sarvam-105b-conversations",
    });
  }
  if (process.env.GROQ_API_KEY && process.env.GROQ_MODEL) {
    list.push({
      name: "groq",
      url: "https://api.groq.com/openai/v1/chat/completions",
      headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      model: process.env.GROQ_MODEL,
    });
  }
  return list;
}

function toOpenAiTools() {
  return AGENT_TOOLS.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

async function callProvider(provider, messages, tools) {
  const res = await fetch(provider.url, {
    method: "POST",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { ...provider.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ model: provider.model, messages, tools, tool_choice: "auto" }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`${provider.name} chat-completions failed: ${res.status} ${body.slice(0, 300)}`);
  }
  return res.json();
}

/** Tries each configured provider in order; the first answer wins. */
async function callLlm(messages, tools) {
  const list = providers();
  if (!list.length) throw new Error("No LLM configured (SARVAM_API_KEY or GROQ_API_KEY + GROQ_MODEL)");
  let lastError;
  for (const provider of list) {
    try {
      return await callProvider(provider, messages, tools);
    } catch (err) {
      lastError = err;
      console.error(`voiceAgent LLM ${provider.name} failed:`, err.message);
    }
  }
  throw lastError;
}

/**
 * One turn of the trip-assistant conversation: guardrail check on the
 * incoming utterance, then the LLM (Sarvam, Groq as backup) + tool-call loop (tools go through
 * tools.js -> tripService.js, never touching Mongo/Redis directly from
 * here), then output sanitization.
 */
export async function runAgentTurn({ ctx, history, userText }) {
  if (looksLikeInjection(userText)) {
    return { reply: REFUSE_HI, toolCalls: [], refused: true };
  }

  const messages = [
    { role: "system", content: AGENT_INSTRUCTIONS_HI },
    ...history,
    { role: "user", content: userText },
  ];
  const tools = toOpenAiTools();
  const toolCalls = [];

  for (let i = 0; i < MAX_TOOL_LOOPS; i += 1) {
    const data = await callLlm(messages, tools);
    const choice = data.choices?.[0]?.message;
    if (!choice) throw new Error("LLM returned no message");

    if (!choice.tool_calls?.length) {
      const reply = sanitizeAssistantText(choice.content || "", REFUSE_HI);
      return { reply, toolCalls, refused: false };
    }

    // Only the fields the chat API takes back (Sarvam adds reasoning_content etc.).
    messages.push({ role: "assistant", content: choice.content ?? null, tool_calls: choice.tool_calls });
    for (const call of choice.tool_calls) {
      let args = {};
      try {
        args = call.function?.arguments ? JSON.parse(call.function.arguments) : {};
      } catch {
        args = {};
      }
      const name = call.function?.name;
      const executed = await executeAgentTool(name, args, ctx).catch(() => ({
        ok: false,
        result: { error: "tool_failed" },
      }));
      toolCalls.push({ name, args, result: executed.result, ok: executed.ok });
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(executed.result),
      });
    }
  }

  return {
    reply: GENERIC_TROUBLE_REPLY_HI,
    toolCalls,
    refused: false,
  };
}
