import type { UIMessage } from "ai"
import {
  MAX_CHAT_BODY_BYTES,
  MAX_CHAT_PART_TEXT_CHARS,
  MAX_CHAT_TOTAL_TEXT_CHARS,
  MAX_CHAT_USER_TEXT_CHARS,
  MAX_GAME_CONTEXT_CHARS,
  MAX_GAME_NAME_CHARS,
} from "@/lib/ai/chat-limits"
import type { Game } from "@/lib/game/types"

export {
  MAX_CHAT_BODY_BYTES,
  MAX_CHAT_INSTRUCTIONS_BYTES,
  MAX_CHAT_MESSAGES,
  MAX_CHAT_OUTPUT_TOKENS,
  MAX_CHAT_PART_TEXT_CHARS,
  MAX_CHAT_PROVIDER_CALL_BYTES,
  MAX_CHAT_PROVIDER_CONTEXT_BYTES,
  MAX_CHAT_TOOL_OUTPUT_BYTES,
  MAX_CHAT_TOTAL_TEXT_CHARS,
  MAX_CHAT_USER_TEXT_CHARS,
} from "@/lib/ai/chat-limits"
export const DEFAULT_CHAT_REQUESTS_PER_MINUTE = 20

const MIN_CHAT_REQUESTS_PER_MINUTE = 1
const MAX_CHAT_REQUESTS_PER_MINUTE = 1_000
const CHAT_WINDOW_MS = 60_000
const MAX_MESSAGE_ID_CHARS = 128
const MAX_GAME_ID_CHARS = 128

export type AdmissionDecision =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number }

export function parseChatRequestsPerMinute(raw: string | undefined): number {
  const value = raw?.trim()
  if (!value || !/^[1-9]\d*$/.test(value)) return DEFAULT_CHAT_REQUESTS_PER_MINUTE

  const parsed = Number(value)
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < MIN_CHAT_REQUESTS_PER_MINUTE ||
    parsed > MAX_CHAT_REQUESTS_PER_MINUTE
  ) {
    return DEFAULT_CHAT_REQUESTS_PER_MINUTE
  }
  return parsed
}

export class FixedWindowAdmission {
  private windowStartedAt: number | null = null
  private used = 0

  constructor(
    private readonly limit: number,
    private readonly windowMs: number = CHAT_WINDOW_MS,
  ) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("limit must be a positive integer")
    if (!Number.isSafeInteger(windowMs) || windowMs < 1) {
      throw new Error("windowMs must be a positive integer")
    }
  }

  tryAcquire(now = performance.now()): AdmissionDecision {
    if (this.windowStartedAt === null) {
      this.windowStartedAt = now
      this.used = 0
    }

    // A wall-clock rollback must not replenish an exhausted window. The
    // production default is monotonic; explicit timestamps are clamped for
    // deterministic tests and callers.
    const effectiveNow = Math.max(now, this.windowStartedAt)
    if (effectiveNow - this.windowStartedAt >= this.windowMs) {
      this.windowStartedAt = effectiveNow
      this.used = 0
    }

    if (this.used >= this.limit) {
      const remainingMs = this.windowStartedAt + this.windowMs - effectiveNow
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1_000)) }
    }

    this.used += 1
    return { allowed: true }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function isChatGameWithinLimits(game: Game): boolean {
  if (game.players.length < 2 || game.players.length > 4) return false
  if (
    game.title.length > MAX_GAME_NAME_CHARS ||
    game.decision.length > MAX_GAME_CONTEXT_CHARS ||
    game.doNothing.length > MAX_GAME_CONTEXT_CHARS ||
    game.information.length > MAX_GAME_CONTEXT_CHARS
  ) {
    return false
  }

  if (
    game.players.some(
      (player) =>
        player.id.length === 0 ||
        player.id.length > MAX_GAME_ID_CHARS ||
        player.name.length > MAX_GAME_NAME_CHARS,
    ) ||
    game.actions.some(
      (action) =>
        action.id.length === 0 ||
        action.id.length > MAX_GAME_ID_CHARS ||
        action.playerId.length === 0 ||
        action.playerId.length > MAX_GAME_ID_CHARS ||
        action.label.length > MAX_GAME_NAME_CHARS,
    )
  ) {
    return false
  }

  const playerIds = new Set(game.players.map((player) => player.id))
  if (playerIds.size !== game.players.length) return false

  const actionIds = new Set(game.actions.map((action) => action.id))
  if (actionIds.size !== game.actions.length) return false

  for (const player of game.players) {
    const actionCount = game.actions.filter((action) => action.playerId === player.id).length
    if (actionCount < 2 || actionCount > 4) return false
  }

  const profileCount = game.players.reduce((count, player) => {
    const actionCount = game.actions.filter((action) => action.playerId === player.id).length
    return count * actionCount
  }, 1)
  if (profileCount > 256) return false

  return game.timing.kind !== "leader-follower" || playerIds.has(game.timing.leaderId)
}

export function hasSupportedChatMessages(messages: unknown[]): messages is UIMessage[] {
  if (messages.length === 0) return false
  let totalTextChars = 0

  const supported = messages.every((message) => {
    if (
      !isRecord(message) ||
      typeof message.id !== "string" ||
      message.id.length === 0 ||
      message.id.length > MAX_MESSAGE_ID_CHARS ||
      !Array.isArray(message.parts)
    ) {
      return false
    }

    if (message.role === "user") {
      return message.parts.every(
        (part) => {
          if (!isRecord(part) || part.type !== "text" || typeof part.text !== "string") {
            return false
          }
          if (part.text.length > MAX_CHAT_USER_TEXT_CHARS) return false
          totalTextChars += part.text.length
          return totalTextChars <= MAX_CHAT_TOTAL_TEXT_CHARS
        },
      )
    }

    if (message.role !== "assistant") return false
    return message.parts.every((part) => {
      if (!isRecord(part) || typeof part.type !== "string") return false
      if (part.type === "step-start") return true
      if (part.type === "text" || part.type === "reasoning") {
        if (typeof part.text !== "string" || part.text.length > MAX_CHAT_PART_TEXT_CHARS) {
          return false
        }
        totalTextChars += part.text.length
        return totalTextChars <= MAX_CHAT_TOTAL_TEXT_CHARS
      }
      return (
        part.type === "tool-solveGame" &&
        part.state === "output-available" &&
        typeof part.toolCallId === "string" &&
        part.toolCallId.length > 0 &&
        part.toolCallId.length <= MAX_MESSAGE_ID_CHARS &&
        isRecord(part.input) &&
        part.input.useWorksheet === true &&
        "output" in part
      )
    })
  })

  if (!supported) return false
  const lastMessage = messages.at(-1)
  return (
    isRecord(lastMessage) &&
    lastMessage.role === "user" &&
    Array.isArray(lastMessage.parts) &&
    lastMessage.parts.some(
      (part) =>
        isRecord(part) &&
        part.type === "text" &&
        typeof part.text === "string" &&
        part.text.trim() !== "",
    )
  )
}

type BoundedBody =
  | { ok: true; text: string }
  | { ok: false }

export async function readBoundedRequestBody(
  request: Request,
  maxBytes = MAX_CHAT_BODY_BYTES,
): Promise<BoundedBody> {
  const declaredLength = request.headers.get("content-length")
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength)
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) return { ok: false }
  }

  if (!request.body) return { ok: true, text: "" }

  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let bytesRead = 0
  let text = ""

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytesRead += value.byteLength
      if (bytesRead > maxBytes) {
        try {
          await reader.cancel()
        } catch {
          // The request is already rejected; cancellation is best-effort cleanup.
        }
        return { ok: false }
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    return { ok: true, text }
  } finally {
    reader.releaseLock()
  }
}

const admissionGlobal = globalThis as typeof globalThis & {
  __nashChatAdmission?: FixedWindowAdmission
  __nashChatAdmissionLimit?: number
}

export function admitChatRequest(): AdmissionDecision {
  const configuredLimit = parseChatRequestsPerMinute(process.env.NASH_CHAT_REQUESTS_PER_MINUTE)
  if (
    !admissionGlobal.__nashChatAdmission ||
    admissionGlobal.__nashChatAdmissionLimit !== configuredLimit
  ) {
    admissionGlobal.__nashChatAdmission = new FixedWindowAdmission(configuredLimit)
    admissionGlobal.__nashChatAdmissionLimit = configuredLimit
  }
  return admissionGlobal.__nashChatAdmission!.tryAcquire()
}

