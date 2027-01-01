/**
 * O LEMBRETE DA COBRANÇA (desenho §11.2): véspera e dia do vencimento, texto fixo
 * da empresa. É da cobrança, não de um fluxo: sobrevive à conversa encerrada e
 * convive com qualquer follow-up.
 *
 * A ordem é a segurança: relê no gateway, carimba, envia. Quem pagou há um minuto
 * não é cobrado, e uma rodada que morre no meio perde o lembrete em vez de mandar dois.
 * O Pix com a chave da empresa não entra: sem conferência, cobraria quem já pagou.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { partesNoFuso } from "@/lib/agenda/fuso";
import { idDaOcorrencia } from "@/lib/agendamento-mensagem/envio";
import { adiarAteAJanelaAbrir } from "@/lib/automation/janela-do-canal";
import { ensureConversation } from "@/lib/automation/start-conversation";
import { espacarEnvio } from "@/lib/automation/throttle";
import { idiomaDoAviso } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";
import { ehOperante } from "@/lib/organizacao/operante";

import { lerAjustes } from "./ajustes";
import { COLUNAS_DA_COBRANCA, TABELA_DE_COBRANCAS, FalhaDaCobranca, type Cobranca } from "./cobranca";
import { conferirCobranca } from "./conferir";
import type { ContaAberta } from "./conta";
import { mensagensDoLembrete, prepararEntrega } from "./entregar";

const HORA_MS = 3_600_000;
// ponytail: hora fixa; vira ajuste da empresa quando alguém pedir outra.
export const HORA_DO_LEMBRETE = 9;
/** Cobrança do mesmo dia: o lembrete espera isto depois do envio. */
export const DESCANSO_DEPOIS_DO_ENVIO_MS = 3 * HORA_MS;
/** Pago até isto depois do lembrete = os dois se cruzaram, e o cliente leu um lembrete à toa. */
export const CRUZOU_MS = 10 * 60_000;
const LEMBRETES_POR_RODADA = 20;

export type Lembrete = "vespera" | "dia";
const COLUNA = { vespera: "lembrete_vespera_em", dia: "lembrete_dia_em" } as const satisfies Record<Lembrete, keyof Cobranca>;

export const diaSeguinte = (dia: string) => new Date(Date.parse(`${dia}T00:00:00Z`) + 24 * HORA_MS).toISOString().slice(0, 10);

/** Qual lembrete está na hora. Pura: `hoje` e `hora` já vêm no fuso da empresa. */
export function lembreteDevido(
  c: Pick<Cobranca, "status" | "gateway_id" | "vence_em" | "enviado_em" | "lembrete_vespera_em" | "lembrete_dia_em">,
  agora: { ms: number; hoje: string; hora: number },
): Lembrete | null {
  if (c.status !== "pendente" || c.gateway_id === null || !c.vence_em || !c.enviado_em || agora.hora < HORA_DO_LEMBRETE) return null;
  const descansou = agora.ms - Date.parse(c.enviado_em) >= DESCANSO_DEPOIS_DO_ENVIO_MS;
  if (c.vence_em === agora.hoje) return c.lembrete_dia_em === null && descansou ? "dia" : null;
  // Enviada hoje para vencer amanhã: o lembrete é o de amanhã.
  const enviadaHaUmDia = agora.ms - Date.parse(c.enviado_em) >= 12 * HORA_MS;
  return c.vence_em === diaSeguinte(agora.hoje) && c.lembrete_vespera_em === null && enviadaHaUmDia ? "vespera" : null;
}

/** Quantos saíram. Uma cobrança com problema não segura as outras. */
export async function lembrarDaConta(admin: SupabaseClient, aberta: ContaAberta, hoje: string, requestId: string): Promise<number> {
  const org = aberta.linha.organization_id;
  const ajustes = await lerAjustes(admin, org);
  if (!ajustes.lembrar_cliente) return 0;
  const hora = await horaDaEmpresa(admin, org);
  if (hora === null || hora < HORA_DO_LEMBRETE) return 0;
  const { data, error } = await admin
    .from(TABELA_DE_COBRANCAS)
    .select(COLUNAS_DA_COBRANCA)
    .eq("organization_id", org)
    .eq("gateway_id", aberta.linha.id)
    .eq("status", "pendente")
    .or(`and(vence_em.eq.${hoje},lembrete_dia_em.is.null),and(vence_em.eq.${diaSeguinte(hoje)},lembrete_vespera_em.is.null)`)
    .not("enviado_em", "is", null)
    .order("vence_em", { ascending: true })
    .order("enviado_em", { ascending: true })
    .limit(200);
  if (error) throw new FalhaDaCobranca("lembretes ilegíveis", error.code);
  let sairam = 0;
  for (const c of (data ?? []) as unknown as Cobranca[]) {
    if (sairam >= LEMBRETES_POR_RODADA) break;
    const qual = lembreteDevido(c, { ms: Date.now(), hoje, hora });
    if (!qual) continue;
    try {
      const r = await lembrar(admin, c, qual, aberta, ajustes.texto_do_lembrete, requestId);
      if (r === "gateway_fora") break;
      if (r === "saiu") sairam++;
    } catch (e) {
      logger.warn("pagamentos.lembrete_falhou", { organization_id: org, cobranca_id: c.id, erro: e instanceof Error ? e.name : "desconhecido" });
    }
  }
  return sairam;
}

async function lembrar(admin: SupabaseClient, c: Cobranca, qual: Lembrete, aberta: ContaAberta, texto: string, requestId: string): Promise<"saiu" | "calou" | "gateway_fora"> {
  const org = c.organization_id;
  if (!c.conversation_id || c.contact_id === null) return "calou";
  const entrega = await prepararEntrega(admin, { organizationId: org, conversationId: c.conversation_id, userId: null });
  const canal = entrega?.channelSessionId;
  if (!entrega || !canal || entrega.impedimento || entrega.contactId !== c.contact_id) return "calou";
  // Fora do horário do canal a rodada seguinte tenta de novo: nada foi carimbado.
  if (await adiarAteAJanelaAbrir(admin, org, canal)) return "calou";

  const lida = await conferirCobranca(admin, c, aberta, requestId);
  if (!lida.ok) return lida.soEsta ? "calou" : "gateway_fora";
  if (!lida.emAberto) return "calou";

  const { data: carimbada, error } = await admin
    .from(TABELA_DE_COBRANCAS)
    .update({ [COLUNA[qual]]: new Date().toISOString() })
    .eq("organization_id", org)
    .eq("id", c.id)
    .eq("status", "pendente")
    .is(COLUNA[qual], null)
    .select("id")
    .maybeSingle();
  if (error) throw new FalhaDaCobranca("lembrete não carimbado", error.code);
  if (!carimbada) return "calou";

  const textos = mensagensDoLembrete(c, await idiomaDoAviso(admin, org), texto);
  if (textos.length === 0) return "calou";
  // Encerrada depois da cobrança: abre outro atendimento, como o lembrete de compromisso.
  const conversationId = await ensureConversation(admin, org, c.contact_id, canal);
  for (const [i, body] of textos.entries()) {
    await espacarEnvio(canal);
    await sendMessageHandler(
      admin,
      {
        organization_id: org,
        actor: { type: "webhook_source", id: c.id },
        requestId: `pagamento-lembrete:${c.id}`,
        internalMessageId: idDaOcorrencia(c.id, `lembrete-${qual}-${i}`),
        envioAgendadoIdempotente: true,
        cobrancaId: c.id,
      },
      { conversation_id: conversationId, type: "text", body },
    );
  }
  return "saiu";
}

/** `null` = empresa parada: a porta de saída recusaria depois do carimbo, e o lembrete se perderia. */
async function horaDaEmpresa(admin: SupabaseClient, organizationId: string): Promise<number | null> {
  const { data } = await admin.from("organizations").select("status, timezone").eq("id", organizationId).maybeSingle();
  const empresa = data as { status?: string | null; timezone?: string | null } | null;
  if (!ehOperante(empresa?.status)) return null;
  const fuso = empresa?.timezone || "America/Sao_Paulo";
  try {
    return partesNoFuso(new Date(), fuso).hora;
  } catch {
    return partesNoFuso(new Date(), "America/Sao_Paulo").hora;
  }
}

/** Dos lembretes dos últimos 90 dias: quantos saíram e quantos cruzaram com o pagamento. */
export async function contarLembretes(admin: SupabaseClient, organizationId: string): Promise<{ enviados: number; cruzaram: number }> {
  const { data, error } = await admin
    .from(TABELA_DE_COBRANCAS)
    .select("pago_em, lembrete_vespera_em, lembrete_dia_em")
    .eq("organization_id", organizationId)
    .or("lembrete_vespera_em.not.is.null,lembrete_dia_em.not.is.null")
    .gte("created_at", new Date(Date.now() - 90 * 24 * HORA_MS).toISOString())
    // ponytail: o PostgREST corta em 1.000; acima disso a conta vale para as mais novas.
    .order("created_at", { ascending: false })
    .limit(1000);
  if (error) throw new FalhaDaCobranca("lembretes ilegíveis", error.code);
  let enviados = 0;
  let cruzaram = 0;
  for (const c of (data ?? []) as Pick<Cobranca, "pago_em" | "lembrete_vespera_em" | "lembrete_dia_em">[]) {
    const quando = [c.lembrete_vespera_em, c.lembrete_dia_em].filter((l): l is string => l !== null);
    enviados += quando.length;
    if (c.pago_em !== null && quando.some((l) => Date.parse(c.pago_em!) - Date.parse(l) >= 0 && Date.parse(c.pago_em!) - Date.parse(l) <= CRUZOU_MS)) cruzaram++;
  }
  return { enviados, cruzaram };
}
