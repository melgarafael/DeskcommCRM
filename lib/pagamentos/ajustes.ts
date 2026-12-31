/**
 * OS AJUSTES DA EMPRESA para cobrar: moram em `organizations.settings.pagamentos`,
 * com este schema como única leitura. Ilegível ou ausente cai no padrão: o ajuste
 * não pode derrubar um pagamento.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { createAdminClient } from "@/lib/supabase/admin";

import { pixDaEmpresaSchema } from "./pix-da-empresa";

const ajustes = z.object({
  /** Dias que o cliente tem para pagar o que a IA cobrou. 0 = no mesmo dia. */
  prazo_dias: z.number().int().min(0).max(30).catch(1),
  /** O cliente recebe uma mensagem quando o pagamento é conferido (decisão 3 do dono: nasce ligado). */
  avisar_cliente: z.boolean().catch(true),
  /** Vazio = o texto do sistema, no idioma da empresa. `{valor}` e `{descricao}` são trocados. */
  texto_do_aviso: z.string().trim().max(500).catch(""),
  /** Lembrar na véspera e no dia do vencimento. Nasce desligado: é mensagem que o cliente não pediu. */
  lembrar_cliente: z.boolean().catch(false),
  /** Vazio = o texto do sistema. `{valor}`, `{descricao}` e `{dia}` são trocados; link e código entram sozinhos. */
  texto_do_lembrete: z.string().trim().max(500).catch(""),
  /** Para onde vai o Pix sem meio de pagamento. Só a rota própria grava: é o destino do dinheiro. */
  pix: pixDaEmpresaSchema.nullable().catch(null),
});
export type AjustesDePagamento = z.infer<typeof ajustes>;

export const mudancaDosAjustes = z.strictObject({
  prazo_dias: z.number().int().min(0).max(30).optional(),
  avisar_cliente: z.boolean().optional(),
  texto_do_aviso: z.string().trim().max(500).optional(),
  lembrar_cliente: z.boolean().optional(),
  texto_do_lembrete: z.string().trim().max(500).optional(),
});

export const TEXTO_PADRAO_DO_AVISO = "Recebemos seu pagamento de {valor}. Obrigado!";
export const TEXTO_PADRAO_DO_LEMBRETE = "Passando para lembrar: {descricao}, {valor}, vence em {dia}.";

export function interpretarAjustes(settings: unknown): AjustesDePagamento {
  const bruto = settings && typeof settings === "object" ? (settings as Record<string, unknown>).pagamentos : null;
  return ajustes.parse(bruto && typeof bruto === "object" && !Array.isArray(bruto) ? bruto : {});
}

export async function lerAjustes(admin: SupabaseClient, organizationId: string): Promise<AjustesDePagamento> {
  const { data } = await admin.from("organizations").select("settings").eq("id", organizationId).maybeSingle();
  return interpretarAjustes((data as { settings?: unknown } | null)?.settings);
}

/** `settings` é compartilhado: lê, mescla e grava. `null` = não gravou. */
// ponytail: ler e gravar não é atômico, como nas outras chaves de `settings`; dois administradores no mesmo instante, vale o último.
export async function gravarAjustes(admin: ReturnType<typeof createAdminClient>, organizationId: string, mudanca: Partial<AjustesDePagamento>): Promise<AjustesDePagamento | null> {
  const { data, error } = await admin.from("organizations").select("settings").eq("id", organizationId).maybeSingle();
  if (error || !data) return null;
  const settings = ((data as { settings?: unknown }).settings ?? {}) as Record<string, unknown>;
  const pagamentos = { ...interpretarAjustes(settings), ...mudanca };
  const { data: gravado, error: erroDaEscrita } = await admin
    .from("organizations")
    .update({ settings: { ...settings, pagamentos } })
    .eq("id", organizationId)
    .select("id")
    .maybeSingle();
  return erroDaEscrita || !gravado ? null : pagamentos;
}
