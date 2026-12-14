import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { UIMessage } from "ai"
import { MAX_CHAT_BODY_BYTES } from "./chat-admission"
import { compactChatHistory, MAX_SENT_CHAT_MESSAGES } from "./chat-history"
import { maximumWorksheet } from "./chat-test-fixtures"
import { solve } from "@/lib/game/solve"

describe("compactChatHistory", () => {
  it("removes deterministic solver output before a maximum worksheet's next turn", () => {
    const game = maximumWorksheet()
    const messages: UIMessage[] = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "Explain." }] },
      {
        id: "a1",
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
          { type: "text", text: "Synthetic answer." },
        ],
      },
      { id: "u2", role: "user", parts: [{ type: "text", text: "Continue." }] },
    ]

    const originalBytes = Buffer.byteLength(JSON.stringify({ game, messages }))
    const compacted = compactChatHistory(messages)
    const compactedBytes = Buffer.byteLength(JSON.stringify({ game, messages: compacted }))

    assert.ok(
      originalBytes > MAX_CHAT_BODY_BYTES,
      `expected uncompressed history above ${MAX_CHAT_BODY_BYTES} bytes, got ${originalBytes}`,
    )
    assert.ok(compactedBytes < MAX_CHAT_BODY_BYTES)
    assert.deepEqual(
      compacted.flatMap((message) => message.parts.map((part) => part.type)),
      ["text", "text", "text"],
    )
  })

  it("keeps only the most recent text-bearing messages", () => {
    const messages: UIMessage[] = Array.from({ length: 15 }, (_, index) => ({
      id: `u${index}`,
      role: "user" as const,
      parts: [{ type: "text" as const, text: `Message ${index}` }],
    }))

    const compacted = compactChatHistory(messages)
    assert.equal(compacted.length, MAX_SENT_CHAT_MESSAGES)
    assert.equal(compacted[0].id, "u5")
    assert.equal(compacted.at(-1)?.id, "u14")
  })

  it("keeps a contiguous suffix within the aggregate text budget", () => {
    const messages: UIMessage[] = [
      { id: "u0", role: "user", parts: [{ type: "text", text: "a".repeat(4_000) }] },
      { id: "a0", role: "assistant", parts: [{ type: "text", text: "b".repeat(8_000) }] },
      { id: "u1", role: "user", parts: [{ type: "text", text: "c".repeat(4_000) }] },
      { id: "a1", role: "assistant", parts: [{ type: "text", text: "d".repeat(8_000) }] },
      { id: "u2", role: "user", parts: [{ type: "text", text: "e".repeat(4_000) }] },
    ]

    assert.deepEqual(
      compactChatHistory(messages).map((message) => message.id),
      ["u1", "a1", "u2"],
    )
  })

  it("anchors a sliced alternating history on a user message", () => {
    const messages: UIMessage[] = Array.from({ length: 11 }, (_, index) => ({
      id: `m${index}`,
      role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
      parts: [{ type: "text" as const, text: `Message ${index}` }],
    }))

    const compacted = compactChatHistory(messages)
    assert.equal(compacted[0].role, "user")
    assert.equal(compacted[0].id, "m2")
    assert.equal(compacted.at(-1)?.id, "m10")
  })
})
