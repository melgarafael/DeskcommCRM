/**
 * O AVISO POR CONTA (desenho §8.4). O gateway diz "algo mudou"; quem prova é a
 * leitura com a credencial da conta. Na ordem: corpo com teto, conta pelo
 * localizador, segredo, módulo da empresa, pista, cobrança NOSSA, repetição,
 * leitura com prazo curto.
 *
 * Aviso autenticado sempre recebe 200: depois de falhas seguidas o Asaas para a
 * fila da conta inteira. O que não deu para ler agora vira `pagamento.sinal`, e o
 * que nem isso alcançar é da conferência periódica. O corpo nunca é guardado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { NextRequest } from "next/server";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { comIdempotencia } from "@/lib/api/idempotency";
import { fail, ok } from "@/lib/api/wrappers";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";

import { adaptadorDeRecebimento } from "./adaptadores";
import type { PistaDoAviso } from "./adaptadores/porta";
import { COLUNAS_DA_COBRANCA, TABELA_DE_COBRANCAS, FalhaDaCobranca, type Cobranca } from "./cobranca";
import { conferirCobranca } from "./conferir";
import { abrirConta, carimbarAviso, contaPeloLocalizador, segredoDoAviso, type ContaAberta, type LinhaDaConta } from "./conta";
import { LIMITE_DO_CORPO } from "./vocabulario";

const RECUSAS_POR_MINUTO = 120;
/** Leituras no gateway por conta. O que passar daqui espera a conferência periódica. */
export const LEITURAS_POR_MINUTO = 60;
const PRAZO_DA_LEITURA_MS = 5_000;

/** A mesma conta, sem segunda tentativa e com prazo: o gateway está esperando a nossa resposta. */
export function comPrazo(aberta: ContaAberta, ms: number): ContaAberta {
  const buscar = aberta.ctx.fetch ?? fetch;
  const prazo = AbortSignal.timeout(ms);
  return {
    ...aberta,
    ctx: { ...aberta.ctx, fetch: (url, init) => buscar(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, prazo]) : prazo }) },
  };
}

/** A pista casa com uma cobrança DESTA conta? A conta da empresa tem vendas que o CRM não criou. */
async function cobrancaDaPista(admin: SupabaseClient, conta: LinhaDaConta, pista: PistaDoAviso): Promise<Cobranca | null> {
  // Pela referência quando o aviso ganha da gravação do `provedor_ref`.
  for (const [coluna, valor] of [["provedor_ref", pista.provedorRef], ["referencia", pista.referencia]] as const) {
    if (!valor) continue;
    const { data, error } = await admin
      .from(TABELA_DE_COBRANCAS)
      .select(COLUNAS_DA_COBRANCA)
      .eq("organization_id", conta.organization_id)
      .eq("gateway_id", conta.id)
      .eq(coluna, valor)
      .maybeSingle();
    if (error) throw new FalhaDaCobranca("cobrança ilegível pela pista", error.code);
    if (data) return data as unknown as Cobranca;
  }
  return null;
}

export async function emitirSinal(admin: SupabaseClient, c: Pick<Cobranca, "id" | "organization_id">): Promise<void> {
  const { error } = await admin.rpc("emit_event", {
    p_event_type: "pagamento.sinal",
    p_entity_kind: "organization",
    p_entity_id: c.organization_id,
    p_payload: { recebimento_id: c.id },
    p_metadata: { origem: "webhook_pagamento" },
    p_organization_id: c.organization_id,
  });
  if (error) throw new FalhaDaCobranca("sinal não emitido", error.code);
}

export async function receberAvisoDaConta(
  req: NextRequest,
  admin: SupabaseClient,
  p: { provedor: string; localizador: string; requestId: string },
): Promise<Response> {
  const { provedor, requestId } = p;
  const adaptador = adaptadorDeRecebimento(provedor);
  if (!adaptador) return fail("not_found", "Not found", 404, { requestId });
  const recebido = await lerCorpoComTeto(req, LIMITE_DO_CORPO, { requestId, acimaDoTeto: "Aviso grande demais." });
  if (!recebido.ok) return recebido.response;

  let conta: LinhaDaConta | null;
  try {
    conta = p.localizador.length <= 64 ? await contaPeloLocalizador(admin, provedor, p.localizador) : null;
  } catch {
    // Não autenticado ainda: o banco não respondeu, e a reentrega resolve.
    return fail("internal_error", "Não foi possível ler a conta.", 500, { requestId });
  }
  const segredo = conta && segredoDoAviso(conta);
  const pista = segredo ? adaptador.verificarAviso(await recebido.corpo.text(), req.headers, segredo) : null;
  if (!conta || !pista) {
    const taxa = await checkRateLimit(`pagamento-webhook-recusado:${ipDoCliente(req.headers) ?? "sem-proxy"}`, RECUSAS_POR_MINUTO, 60);
    if (!taxa.allowed) {
      return fail("rate_limited", "Muitos avisos recusados seguidos.", 429, { requestId, headers: { "Retry-After": "60" } });
    }
    logger.warn("pagamentos.aviso_recusado", { provedor, motivo: !conta ? "conta_desconhecida" : segredo ? "segredo_invalido" : "sem_segredo" });
    return fail("unauthorized", "Aviso não reconhecido.", 401, { requestId });
  }

  try {
    if (!(await moduloLigado(admin, "link_de_pagamento", conta.organization_id))) return ok({ ignorado: "modulo_desligado" }, { requestId });
    await carimbarAviso(admin, conta);
    const cobranca = await cobrancaDaPista(admin, conta, pista);
    if (!cobranca) return ok({ ignorado: "cobranca_de_fora" }, { requestId });
    const executar = async () => ({ resposta: { recebido: true, lida: await lerOuSinalizar(admin, conta, cobranca, requestId) }, status: 200 });
    // Sem id do evento não há como reconhecer a repetição: ler de novo é inofensivo.
    const r = pista.eventoId
      ? await comIdempotencia({
          organizationId: conta.organization_id,
          endpoint: `webhooks/pagamento/${conta.id}`,
          chave: pista.eventoId,
          corpo: { cobranca: cobranca.id },
          executar,
        })
      : { tipo: "executou" as const, ...(await executar()) };
    return ok(r.tipo === "executou" ? r.resposta : { duplicado: true }, { requestId });
  } catch (e) {
    logger.error("pagamentos.aviso_nao_processado", { organization_id: conta.organization_id, provedor, erro: e instanceof Error ? e.message : "desconhecido" });
    return ok({ recebido: true, lida: false }, { requestId });
  }
}

async function lerOuSinalizar(admin: SupabaseClient, conta: LinhaDaConta, c: Cobranca, requestId: string): Promise<boolean> {
  const taxa = await checkRateLimit(`pagamento-leituras:${conta.id}`, LEITURAS_POR_MINUTO, 60);
  if (!taxa.allowed) return false;
  // Ainda `criando`: a requisição que a criou pode estar gravando agora.
  if (c.status !== "criando") {
    const aberta = abrirConta(conta);
    const r = await conferirCobranca(admin, c, aberta && comPrazo(aberta, PRAZO_DA_LEITURA_MS), requestId);
    if (r.ok) return true;
    if (!r.transitorio) return false;
  }
  await emitirSinal(admin, c);
  return false;
}
