import type { UIMessage } from "ai"
import { MAX_CHAT_TOTAL_TEXT_CHARS } from "@/lib/ai/chat-limits"

export const MAX_SENT_CHAT_MESSAGES = 10

type TextPart = Extract<UIMessage["parts"][number], { type: "text" }>

/**
 * Solver output is deterministic for the attached worksheet and is recomputed
 * on every turn. Keep the visible conversation text, but do not resend bulky
 * tool output or internal stream markers to the server or model.
 */
export function compactChatHistory(messages: UIMessage[]): UIMessage[] {
  const textOnly = messages
    .map((message) => ({
      ...message,
      parts: message.parts.filter((part): part is TextPart => part.type === "text"),
    }))
    .filter((message) => message.parts.length > 0)
    .slice(-MAX_SENT_CHAT_MESSAGES)

  const selected: UIMessage[] = []
  let textChars = 0
  for (let index = textOnly.length - 1; index >= 0; index -= 1) {
    const message = textOnly[index]
    const messageChars = message.parts.reduce((count, part) => count + part.text.length, 0)
    if (textChars + messageChars > MAX_CHAT_TOTAL_TEXT_CHARS) break
    selected.push(message)
    textChars += messageChars
  }
  const suffix = selected.reverse()
  const firstUser = suffix.findIndex((message) => message.role === "user")
  return firstUser === -1 ? [] : suffix.slice(firstUser)
}
