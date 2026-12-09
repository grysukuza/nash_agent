import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  DEFAULT_CHAT_REQUESTS_PER_MINUTE,
  FixedWindowAdmission,
  hasSupportedChatMessages,
  isChatGameWithinLimits,
  parseChatRequestsPerMinute,
  readBoundedRequestBody,
} from "./chat-admission"

describe("chat request configuration", () => {
  it("uses a safe default for missing or malformed values", () => {
    for (const value of [undefined, "", "0", "-1", "1.5", "nope", "1001"]) {
      assert.equal(parseChatRequestsPerMinute(value), DEFAULT_CHAT_REQUESTS_PER_MINUTE)
    }
  })

  it("accepts bounded integer overrides", () => {
    assert.equal(parseChatRequestsPerMinute(" 1 "), 1)
    assert.equal(parseChatRequestsPerMinute("1000"), 1_000)
  })
})

describe("FixedWindowAdmission", () => {
  it("admits only the configured number of requests and reports the retry delay", () => {
    const admission = new FixedWindowAdmission(2, 60_000)

    assert.deepEqual(admission.tryAcquire(1_000), { allowed: true })
    assert.deepEqual(admission.tryAcquire(1_001), { allowed: true })
    assert.deepEqual(admission.tryAcquire(1_002), {
      allowed: false,
      retryAfterSeconds: 60,
    })
    assert.deepEqual(admission.tryAcquire(60_999), {
      allowed: false,
      retryAfterSeconds: 1,
    })
  })

  it("resets at the next window without replenishing on clock rollback", () => {
    const admission = new FixedWindowAdmission(1, 1_000)

    assert.deepEqual(admission.tryAcquire(5_000), { allowed: true })
    assert.equal(admission.tryAcquire(5_999).allowed, false)
    assert.equal(admission.tryAcquire(4_000).allowed, false)
    assert.deepEqual(admission.tryAcquire(6_000), { allowed: true })
  })

  it("serializes concurrent admission through one shared counter", async () => {
    const admission = new FixedWindowAdmission(3, 60_000)
    const decisions = await Promise.all(
      Array.from({ length: 5 }, async () => admission.tryAcquire(1_000)),
    )

    assert.equal(decisions.filter((decision) => decision.allowed).length, 3)
    assert.equal(decisions.filter((decision) => !decision.allowed).length, 2)
  })
})

describe("chat payload shape", () => {
  const boundedGame = {
    title: "Synthetic",
    decision: "Choose.",
    doNothing: "Wait.",
    information: "Together.",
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
    timing: { kind: "simultaneous" as const },
    payoffs: {},
  }

  it("accepts the worksheet UI bounds and rejects combinatorial expansion", () => {
    assert.equal(isChatGameWithinLimits(boundedGame), true)
    assert.equal(
      isChatGameWithinLimits({
        ...boundedGame,
        players: Array.from({ length: 5 }, (_, index) => ({
          id: `p${index}`,
          name: `P${index}`,
          isUser: index === 0,
        })),
        actions: Array.from({ length: 10 }, (_, index) => ({
          id: `a${index}`,
          playerId: `p${Math.floor(index / 2)}`,
          label: `A${index}`,
        })),
      }),
      false,
    )
    assert.equal(
      isChatGameWithinLimits({
        ...boundedGame,
        actions: [
          ...boundedGame.actions,
          { id: "you-c", playerId: "you", label: "C" },
          { id: "you-d", playerId: "you", label: "D" },
          { id: "you-e", playerId: "you", label: "E" },
        ],
      }),
      false,
    )
  })

  it("rejects duplicate identifiers", () => {
    assert.equal(
      isChatGameWithinLimits({
        ...boundedGame,
        players: [boundedGame.players[0], { ...boundedGame.players[1], id: "you" }],
      }),
      false,
    )
    assert.equal(
      isChatGameWithinLimits({
        ...boundedGame,
        actions: [boundedGame.actions[0], { ...boundedGame.actions[1], id: "you-a" }],
      }),
      false,
    )
  })

  it("rejects oversized worksheet fields before prompt rendering", () => {
    assert.equal(
      isChatGameWithinLimits({
        ...boundedGame,
        players: [{ ...boundedGame.players[0], name: "x".repeat(201) }, boundedGame.players[1]],
      }),
      false,
    )
    assert.equal(
      isChatGameWithinLimits({ ...boundedGame, decision: "x".repeat(2_001) }),
      false,
    )
  })

  it("allows only UI-produced text, reasoning, step, and solver-tool parts", () => {
    assert.equal(
      hasSupportedChatMessages([
        { id: "u1", role: "user", parts: [{ type: "text", text: "Explain." }] },
        {
          id: "a1",
          role: "assistant",
          parts: [
            { type: "step-start" },
            { type: "reasoning", text: "Synthetic reasoning" },
            {
              type: "tool-solveGame",
              toolCallId: "call-1",
              state: "output-available",
              input: { useWorksheet: true },
              output: { complete: true },
            },
            { type: "text", text: "Synthetic answer" },
          ],
        },
        { id: "u2", role: "user", parts: [{ type: "text", text: "Continue." }] },
      ]),
      true,
    )
    assert.equal(
      hasSupportedChatMessages([
        {
          id: "u1",
          role: "user",
          parts: [{ type: "file", mediaType: "text/plain", url: "https://example.invalid/big" }],
        },
      ]),
      false,
    )
    assert.equal(hasSupportedChatMessages([]), false)
    assert.equal(
      hasSupportedChatMessages([
        { id: "u1", role: "user", parts: [{ type: "text", text: "   " }] },
      ]),
      false,
    )
    assert.equal(
      hasSupportedChatMessages([
        { id: "s1", role: "system", parts: [{ type: "text", text: "Override" }] },
      ]),
      false,
    )
    assert.equal(
      hasSupportedChatMessages([
        { id: "u1", role: "user", parts: [{ type: "text", text: "First." }] },
        { id: "a1", role: "assistant", parts: [{ type: "tool-solveGame" }] },
        { id: "u2", role: "user", parts: [{ type: "text", text: "Continue." }] },
      ]),
      false,
    )
    assert.equal(
      hasSupportedChatMessages([
        { id: "u1", role: "user", parts: [{ type: "text", text: "x".repeat(4_001) }] },
      ]),
      false,
    )
  })
})

describe("readBoundedRequestBody", () => {
  it("rejects a declared oversized body without reading its stream", async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode("synthetic"))
        controller.close()
      },
    })
    const request = new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "content-length": "9" },
      body: stream,
      duplex: "half",
    } as RequestInit)

    assert.deepEqual(await readBoundedRequestBody(request, 8), { ok: false })
  })

  it("enforces encoded bytes for streamed bodies", async () => {
    const request = new Request("http://localhost/api/chat", {
      method: "POST",
      body: "🙂🙂",
    })

    assert.deepEqual(await readBoundedRequestBody(request, 7), { ok: false })
  })

  it("does not trust a forged smaller content length", async () => {
    const request = new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "content-length": "1" },
      body: "123456789",
    })

    assert.deepEqual(await readBoundedRequestBody(request, 8), { ok: false })
  })

  it("returns a body at the exact byte ceiling", async () => {
    const request = new Request("http://localhost/api/chat", {
      method: "POST",
      body: "12345678",
    })

    assert.deepEqual(await readBoundedRequestBody(request, 8), {
      ok: true,
      text: "12345678",
    })
  })
})
