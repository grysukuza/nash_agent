import {
  convertToModelMessages,
  isStepCount,
  safeValidateUIMessages,
  ToolLoopAgent,
  tool,
  type LanguageModel,
} from "ai"
import { z } from "zod"
import {
  admitChatRequest,
  hasSupportedChatMessages,
  isChatGameWithinLimits,
  MAX_CHAT_BODY_BYTES,
  MAX_CHAT_INSTRUCTIONS_BYTES,
  MAX_CHAT_MESSAGES,
  MAX_CHAT_OUTPUT_TOKENS,
  MAX_CHAT_PROVIDER_CALL_BYTES,
  MAX_CHAT_PROVIDER_CONTEXT_BYTES,
  readBoundedRequestBody,
  type AdmissionDecision,
} from "@/lib/ai/chat-admission"
import { compactChatHistory } from "@/lib/ai/chat-history"
import { instructionsFor } from "@/lib/ai/prompt"
import { languageModel } from "@/lib/ai/provider"
import { solutionSummaryForChat } from "@/lib/ai/solution-summary"
import { solve } from "@/lib/game/solve"
import { coerceGame } from "@/lib/game/types"

type ChatHandlerDependencies = {
  model?: () => LanguageModel | null
  admit?: () => AdmissionDecision
}

function boundedLanguageModel(model: LanguageModel): LanguageModel {
  return new Proxy(model as object, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver)
      if ((property === "doStream" || property === "doGenerate") && typeof value === "function") {
        return (options: unknown) => {
          const bytes = new TextEncoder().encode(JSON.stringify(options)).byteLength
          if (bytes > MAX_CHAT_PROVIDER_CALL_BYTES) {
            throw new Error("The model request exceeded the local provider-call budget.")
          }
          return Reflect.apply(value, target, [options])
        }
      }
      return value
    },
  }) as LanguageModel
}

export async function handleChatPost(
  request: Request,
  dependencies: ChatHandlerDependencies = {},
) {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase()
  if (contentType !== "application/json") {
    return Response.json({ error: "Expected application/json." }, { status: 415 })
  }

  const origin = request.headers.get("origin")
  if (origin) {
    let hostname = ""
    try {
      hostname = new URL(origin).hostname
    } catch {
      return Response.json({ error: "Invalid request origin." }, { status: 403 })
    }
    if (!new Set(["localhost", "127.0.0.1", "::1", "[::1]"]).has(hostname)) {
      return Response.json({ error: "Chat is available only from the local app." }, { status: 403 })
    }
  }

  const boundedBody = await readBoundedRequestBody(request)
  if (!boundedBody.ok) {
    return Response.json(
      { error: `Chat requests must be at most ${MAX_CHAT_BODY_BYTES} bytes.` },
      { status: 413 },
    )
  }

  let body: unknown
  try {
    body = JSON.parse(boundedBody.text)
  } catch {
    return Response.json({ error: "Expected a JSON body." }, { status: 400 })
  }
  if (typeof body !== "object" || body === null) {
    return Response.json({ error: "Expected a JSON body." }, { status: 400 })
  }

  const game = coerceGame((body as { game?: unknown }).game)
  if (!game) return Response.json({ error: "The worksheet could not be read." }, { status: 400 })
  if (!isChatGameWithinLimits(game)) {
    return Response.json({ error: "The worksheet exceeds the supported game size." }, { status: 400 })
  }

  const instructions = instructionsFor(game)
  if (new TextEncoder().encode(instructions).byteLength > MAX_CHAT_INSTRUCTIONS_BYTES) {
    return Response.json(
      { error: "The worksheet is too verbose to chat about safely." },
      { status: 400 },
    )
  }

  const messages = (body as { messages?: unknown }).messages
  if (!Array.isArray(messages)) {
    return Response.json({ error: "Messages are missing." }, { status: 400 })
  }
  if (messages.length > MAX_CHAT_MESSAGES) {
    return Response.json(
      { error: `Chat history must contain at most ${MAX_CHAT_MESSAGES} messages.` },
      { status: 413 },
    )
  }
  if (!hasSupportedChatMessages(messages)) {
    return Response.json({ error: "Messages contain unsupported content." }, { status: 400 })
  }

  let chatSolution: ReturnType<typeof solutionSummaryForChat> | undefined
  const getChatSolution = () => {
    chatSolution ??= solutionSummaryForChat(solve(game))
    return chatSolution
  }
  const tools = {
    solveGame: tool({
      description:
        "Compute dominated strategies, best responses, Nash equilibria, and the recommended action from the worksheet that was posted with this request. Call this before stating any equilibrium or recommendation. It ignores any payoffs you might invent.",
      inputSchema: z.object({
        useWorksheet: z.literal(true).describe("Confirm that the posted worksheet is the game to solve."),
      }),
      execute: async () => getChatSolution(),
    }),
  }

  const validation = await safeValidateUIMessages({ messages, tools })
  if (!validation.success) {
    return Response.json({ error: "Messages could not be read." }, { status: 400 })
  }

  let modelMessages
  try {
    modelMessages = await convertToModelMessages(compactChatHistory(validation.data), { tools })
  } catch {
    return Response.json({ error: "Messages could not be read." }, { status: 400 })
  }

  const model = (dependencies.model ?? languageModel)()
  if (!model) {
    return Response.json(
      { error: "Add OPENAI_API_KEY or ANTHROPIC_API_KEY to .env.local and restart the server." },
      { status: 503 },
    )
  }

  const admission = (dependencies.admit ?? admitChatRequest)()
  if (!admission.allowed) {
    return Response.json(
      { error: "The local chat request limit has been reached. Try again shortly." },
      {
        status: 429,
        headers: { "Retry-After": String(admission.retryAfterSeconds) },
      },
    )
  }

  const providerContextBytes = new TextEncoder().encode(
    JSON.stringify({ instructions, messages: modelMessages, toolOutput: getChatSolution() }),
  ).byteLength
  if (providerContextBytes > MAX_CHAT_PROVIDER_CONTEXT_BYTES) {
    return Response.json(
      { error: "The worksheet and chat history exceed the safe model context size." },
      { status: 400 },
    )
  }

  const agent = new ToolLoopAgent({
    model: boundedLanguageModel(model),
    maxOutputTokens: MAX_CHAT_OUTPUT_TOKENS,
    maxRetries: 0,
    instructions,
    tools,
    stopWhen: isStepCount(2),
    prepareStep: ({ stepNumber }) =>
      stepNumber === 0
        ? { toolChoice: { type: "tool", toolName: "solveGame" } }
        : { toolChoice: "none" },
  })

  const result = await agent.stream({ messages: modelMessages })
  return result.toUIMessageStreamResponse()
}
