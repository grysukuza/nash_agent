import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { simulateReadableStream, type UIMessage } from "ai"
import { MockLanguageModelV4 } from "ai/test"
import {
  MAX_CHAT_INSTRUCTIONS_BYTES,
  MAX_CHAT_OUTPUT_TOKENS,
  MAX_CHAT_PROVIDER_CALL_BYTES,
  MAX_CHAT_TOOL_OUTPUT_BYTES,
} from "./chat-admission"
import { handleChatPost } from "./chat-handler"
import { longIdentifierWorksheet, maximumWorksheet } from "./chat-test-fixtures"
import { instructionsFor } from "./prompt"
import { solutionSummaryForChat } from "./solution-summary"
import { solve } from "@/lib/game/solve"
import type { Game } from "@/lib/game/types"

const game: Game = {
  title: "Synthetic two-player game",
  decision: "Choose one action.",
  doNothing: "Wait.",
  information: "Simultaneous choices.",
  players: [
    { id: "you", name: "You", isUser: true },
    { id: "other", name: "Other", isUser: false },
  ],
  actions: [
    { id: "you-a", playerId: "you", label: "A" },
    { id: "you-b", playerId: "you", label: "B" },
    { id: "other-a", playerId: "other", label: "A" },
    { id: "other-b", playerId: "other", label: "B" },
  ],
  timing: { kind: "simultaneous" },
  payoffs: {
    "other:other-a|you:you-a": { you: 1, other: 1 },
    "other:other-b|you:you-a": { you: 0, other: 2 },
    "other:other-a|you:you-b": { you: 2, other: 0 },
    "other:other-b|you:you-b": { you: 1, other: 1 },
  },
}

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
}

function successfulModel() {
  return new MockLanguageModelV4({
    doStream: async (options) =>
      options.toolChoice?.type === "tool"
        ? {
            stream: simulateReadableStream({
              chunks: [
                {
                  type: "tool-call",
                  toolCallId: "call-synthetic",
                  toolName: "solveGame",
                  input: JSON.stringify({ useWorksheet: true }),
                },
                {
                  type: "finish",
                  finishReason: { unified: "tool-calls", raw: undefined },
                  usage,
                },
              ],
            }),
          }
        : {
            stream: simulateReadableStream({
              chunks: [
                { type: "text-start", id: "text-1" },
                { type: "text-delta", id: "text-1", delta: "Synthetic answer." },
                { type: "text-end", id: "text-1" },
                {
                  type: "finish",
                  finishReason: { unified: "stop", raw: undefined },
                  usage,
                },
              ],
            }),
          },
  })
}

function request(payload: unknown, headers: HeadersInit = {}) {
  return new Request("http://127.0.0.1:3000/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(payload),
  })
}

const userMessage = (text: string): UIMessage => ({
  id: `user-${text}`,
  role: "user",
  parts: [{ type: "text", text }],
})

describe("handleChatPost", () => {
  it("streams an ordinary multi-turn chat and bounds the provider request", async () => {
    const model = successfulModel()
    let admissions = 0
    const messages: UIMessage[] = [
      userMessage("Explain."),
      {
        id: "assistant-1",
        role: "assistant",
        parts: [
          { type: "step-start" },
          {
            type: "tool-solveGame",
            toolCallId: "call-1",
            state: "output-available",
            input: { useWorksheet: true },
            output: solve(game),
          },
          { type: "text", text: "The worksheet was checked." },
        ],
      },
      userMessage("Continue."),
    ]

    const response = await handleChatPost(request({ game, messages }), {
      model: () => model,
      admit: () => {
        admissions += 1
        return { allowed: true }
      },
    })
    const stream = await response.text()

    assert.equal(response.status, 200)
    assert.match(stream, /Synthetic answer/)
    assert.equal(admissions, 1)
    assert.equal(model.doStreamCalls.length, 2)
    assert.equal(model.doStreamCalls[0].maxOutputTokens, MAX_CHAT_OUTPUT_TOKENS)
    assert.deepEqual(model.doStreamCalls[0].toolChoice, {
      type: "tool",
      toolName: "solveGame",
    })
  })

  it("streams a complete 4-by-4 worksheet with ordinary 20-character labels", async () => {
    const model = successfulModel()
    const maximumGame = maximumWorksheet()
    const instructionBytes = new TextEncoder().encode(instructionsFor(maximumGame)).byteLength
    const rawSolution = solve(maximumGame)
    const summary = solutionSummaryForChat(rawSolution)
    const summaryBytes = new TextEncoder().encode(JSON.stringify(summary)).byteLength

    const response = await handleChatPost(
      request({ game: maximumGame, messages: [userMessage("Explain.")] }),
      { model: () => model, admit: () => ({ allowed: true }) },
    )
    const stream = await response.text()

    assert.ok(instructionBytes < MAX_CHAT_INSTRUCTIONS_BYTES)
    assert.ok(new TextEncoder().encode(JSON.stringify(rawSolution)).byteLength > MAX_CHAT_TOOL_OUTPUT_BYTES)
    assert.ok(summaryBytes <= MAX_CHAT_TOOL_OUTPUT_BYTES)
    assert.ok("pureEquilibria" in summary)
    assert.equal(summary.pureEquilibria.total, 256)
    assert.equal(summary.recommendation.yourActionIds.length, 4)
    assert.equal(summary.recommendation.reasoning.truncated, true)
    assert.equal(response.status, 200)
    assert.match(stream, /Synthetic answer/)
    assert.equal(model.doStreamCalls.length, 2)
    assert.ok(
      new TextEncoder().encode(JSON.stringify(model.doStreamCalls[1])).byteLength <=
        MAX_CHAT_PROVIDER_CALL_BYTES,
    )
  })

  it("bounds the second model step for a long-identifier degenerate game", async () => {
    const model = successfulModel()
    const stressGame = longIdentifierWorksheet()
    const rawSolutionBytes = new TextEncoder().encode(JSON.stringify(solve(stressGame))).byteLength

    const response = await handleChatPost(
      request({ game: stressGame, messages: [userMessage("Explain.")] }),
      { model: () => model, admit: () => ({ allowed: true }) },
    )
    const stream = await response.text()

    assert.ok(rawSolutionBytes > MAX_CHAT_PROVIDER_CALL_BYTES)
    assert.equal(response.status, 200)
    assert.match(stream, /Synthetic answer/)
    assert.equal(model.doStreamCalls.length, 2)
    for (const call of model.doStreamCalls) {
      assert.ok(
        new TextEncoder().encode(JSON.stringify(call)).byteLength <= MAX_CHAT_PROVIDER_CALL_BYTES,
      )
    }
  })

  it("rejects hostile payloads before admission or provider work", async () => {
    const model = successfulModel()
    let admissions = 0
    const oversizedFieldGame: Game = {
      ...game,
      players: [{ ...game.players[0], name: "n".repeat(201) }, game.players[1]],
    }
    const malformedHistory = [
      userMessage("First."),
      { id: "assistant-bad", role: "assistant", parts: [{ type: "tool-solveGame" }] },
      userMessage("Continue."),
    ]
    const remoteFile = [
      {
        id: "user-file",
        role: "user",
        parts: [
          { type: "text", text: "Read this." },
          { type: "file", mediaType: "text/plain", url: "https://example.invalid/large" },
        ],
      },
    ]
    const cases = [
      { payload: { game, messages: [userMessage("🙂".repeat(40_000))] }, status: 413 },
      { payload: { game: oversizedFieldGame, messages: [userMessage("Explain.")] }, status: 400 },
      { payload: { game, messages: malformedHistory }, status: 400 },
      { payload: { game, messages: remoteFile }, status: 400 },
    ]

    for (const candidate of cases) {
      const response = await handleChatPost(request(candidate.payload), {
        model: () => model,
        admit: () => {
          admissions += 1
          return { allowed: true }
        },
      })
      assert.equal(response.status, candidate.status)
    }

    const hostileOrigin = await handleChatPost(
      request({ game, messages: [userMessage("Explain.")] }, { origin: "https://hostile.example" }),
      {
        model: () => model,
        admit: () => {
          admissions += 1
          return { allowed: true }
        },
      },
    )
    assert.equal(hostileOrigin.status, 403)
    assert.equal(admissions, 0)
    assert.equal(model.doStreamCalls.length, 0)
  })

  it("returns 429 with Retry-After after the aggregate allowance", async () => {
    const model = successfulModel()
    let used = 0
    const admit = () => {
      used += 1
      return used <= 2
        ? ({ allowed: true } as const)
        : ({ allowed: false, retryAfterSeconds: 37 } as const)
    }

    for (const text of ["First.", "Second."]) {
      const response = await handleChatPost(request({ game, messages: [userMessage(text)] }), {
        model: () => model,
        admit,
      })
      assert.equal(response.status, 200)
      await response.text()
    }
    const denied = await handleChatPost(
      request({ game, messages: [userMessage("Third.")] }),
      { model: () => model, admit },
    )

    assert.equal(denied.status, 429)
    assert.equal(denied.headers.get("retry-after"), "37")
    assert.equal(model.doStreamCalls.length, 4)
  })
})
