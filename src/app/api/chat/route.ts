import { handleChatPost } from "@/lib/ai/chat-handler"
import { configuredProvider } from "@/lib/ai/provider"

export async function GET() {
  const provider = configuredProvider()
  return Response.json({ configured: provider !== null, provider })
}

export async function POST(request: Request) {
  return handleChatPost(request)
}
