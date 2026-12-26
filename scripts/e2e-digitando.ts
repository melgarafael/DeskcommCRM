/**
 * Acende o "digitando…" numa conversa pela função que o motor do agente chama.
 *
 * Existe para `tests/e2e/chat-no-site-continuidade.spec.ts`. Roda FORA do processo do Playwright:
 * é outro processo que sinaliza, como o worker faz, e o carregador do Playwright no Linux não
 * resolve o atalho `@/` de um módulo importado no meio do teste.
 *
 * Run: npx tsx scripts/e2e-digitando.ts <organization_id> <conversation_id>
 */
import { createClient } from "@supabase/supabase-js";

import { sinalizarDigitando } from "../lib/messaging/presenca";
import { anunciarDestino, credenciaisSupabaseDeTeste } from "./lib/env-de-teste";

async function main(): Promise<void> {
  const [organizationId, conversationId] = process.argv.slice(2);
  if (!organizationId || !conversationId) {
    throw new Error("uso: e2e-digitando.ts <organization_id> <conversation_id>");
  }
  const credenciais = credenciaisSupabaseDeTeste();
  anunciarDestino("e2e-digitando", credenciais);
  const db = createClient(credenciais.url, credenciais.serviceRole, { auth: { persistSession: false } });
  await sinalizarDigitando(db, { organizationId, conversationId });
}

main().then(
  // O cliente do Realtime segura o processo aberto.
  () => process.exit(0),
  (erro: unknown) => {
    console.error(erro);
    process.exit(1);
  },
);
