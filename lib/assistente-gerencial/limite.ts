import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";

export async function limiteDeMensagens(
  orgId: string,
  userId: string,
  superficie: "conversa" | "fluxo" | "automacao",
) {
  if (superficie !== "conversa") {
    const editor = await checkRateLimit(`assistente:${superficie}:${orgId}:${userId}`, 4, 60);
    if (!editor.allowed) return editor;
  }
  return checkRateLimit(`assistente:conversa:${orgId}:${userId}`, 8, 60);
}
