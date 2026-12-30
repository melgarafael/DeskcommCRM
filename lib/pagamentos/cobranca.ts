/** A linha da cobrança como o serviço a lê, e o que sai dela para a tela. */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Modo } from "./adaptadores/porta";
import type { AoPagar, MotivoDeBaixa, MotivoDeConferencia, OrigemDoRecebimento, ProvaDoRecebimento, SituacaoDoRecebimento } from "./vocabulario";

export interface Cobranca {
  id: string;
  organization_id: string;
  conversation_id: string | null;
  contact_id: string | null;
  lead_id: string | null;
  provedor: string;
  /** Nulo = modo manual (sem credencial, sem conferência). */
  gateway_id: string | null;
  instrumento: string | null;
  referencia: string | null;
  provedor_ref: string | null;
  external_id: string | null;
  valor_cents: number;
  valor_pago_cents: number | null;
  valor_devolvido_cents: number | null;
  moeda: string;
  status: SituacaoDoRecebimento;
  conferir_motivo: MotivoDeConferencia | null;
  prova: ProvaDoRecebimento | null;
  ao_pagar: AoPagar;
  origem: OrigemDoRecebimento;
  descricao: string | null;
  link_url: string | null;
  pix_copia_e_cola: string | null;
  vence_em: string | null;
  /** Passou deste dia, a rodada encerra no gateway. Nulo = não vence sozinha. */
  valida_ate: string | null;
  baixa_motivo: MotivoDeBaixa | null;
  pago_em: string | null;
  enviado_em: string | null;
  conferida_em: string | null;
  cancelada_em: string | null;
  /** Reservados antes do envio: um lembrete de cada, no máximo. */
  lembrete_vespera_em: string | null;
  lembrete_dia_em: string | null;
  criado_por_user_id: string | null;
  /** O agente de IA que pediu. Sem pessoa ao lado, ela saiu sozinha. */
  criado_por_agente_id: string | null;
  /** A proposta aceita cujo total foi cobrado. */
  proposta_id: string | null;
  created_at: string;
  /** Da conta que criou; nulo no modo manual. */
  conta: { mode: Modo } | null;
}

export const TABELA_DE_COBRANCAS = "pagamento_recebimentos";

/** `provedor` e `instrumento` da cobrança feita com a chave Pix da empresa: sem conta, sem conferência. */
export const PIX_DA_EMPRESA = "pix_da_empresa";
export const pelaChaveDaEmpresa = (c: Pick<Cobranca, "instrumento">) => c.instrumento === PIX_DA_EMPRESA;
export const COLUNAS_DA_COBRANCA =
  "id, organization_id, conversation_id, contact_id, lead_id, provedor, gateway_id, instrumento, referencia, provedor_ref, external_id, valor_cents, valor_pago_cents, valor_devolvido_cents, moeda, status, conferir_motivo, prova, ao_pagar, origem, descricao, link_url, pix_copia_e_cola, vence_em, valida_ate, baixa_motivo, pago_em, enviado_em, conferida_em, cancelada_em, lembrete_vespera_em, lembrete_dia_em, criado_por_user_id, criado_por_agente_id, proposta_id, created_at, conta:organization_payment_gateways!pagamento_recebimentos_conta_fk(mode)";

/** O ponteiro que as mensagens da cobrança levam em `messages.metadata`. Só o servidor escreve. */
export { CHAVE_DA_COBRANCA } from "@/lib/messaging/ponteiro-da-cobranca";

export class FalhaDaCobranca extends Error {
  constructor(oque: string, codigo: string | undefined) {
    super(`${oque} (${codigo ?? "sem_codigo"})`);
    this.name = "FalhaDaCobranca";
  }
}

export async function lerCobranca(db: SupabaseClient, organizationId: string, id: string): Promise<Cobranca | null> {
  const { data, error } = await db
    .from(TABELA_DE_COBRANCAS)
    .select(COLUNAS_DA_COBRANCA)
    .eq("organization_id", organizationId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new FalhaDaCobranca("cobrança ilegível", error.code);
  return (data as unknown as Cobranca | null) ?? null;
}

/**
 * Compare-and-set: só muda se a linha ainda está como foi lida. `null` = outra
 * escrita chegou antes, e quem perdeu NÃO dispara efeito.
 */
export async function mudarSe(admin: SupabaseClient, antes: Cobranca, valores: Record<string, unknown>): Promise<Cobranca | null> {
  const base = admin
    .from(TABELA_DE_COBRANCAS)
    .update(valores)
    .eq("organization_id", antes.organization_id)
    .eq("id", antes.id)
    .eq("status", antes.status);
  const comPago = antes.valor_pago_cents === null ? base.is("valor_pago_cents", null) : base.eq("valor_pago_cents", antes.valor_pago_cents);
  const { data, error } = await (antes.valor_devolvido_cents === null
    ? comPago.is("valor_devolvido_cents", null)
    : comPago.eq("valor_devolvido_cents", antes.valor_devolvido_cents)
  )
    .select(COLUNAS_DA_COBRANCA)
    .maybeSingle();
  if (error) throw new FalhaDaCobranca("cobrança não gravada", error.code);
  return (data as unknown as Cobranca | null) ?? null;
}

/** O que a tela recebe: sem ids do gateway e sem a referência interna. */
export function cobrancaParaTela(c: Cobranca) {
  const aberta = c.status === "pendente";
  const pelaChave = pelaChaveDaEmpresa(c);
  return {
    id: c.id,
    conversation_id: c.conversation_id,
    contact_id: c.contact_id,
    lead_id: c.lead_id,
    valor_cents: c.valor_cents,
    valor_pago_cents: c.valor_pago_cents,
    valor_devolvido_cents: c.valor_devolvido_cents,
    moeda: c.moeda,
    status: c.status,
    conferir_motivo: c.conferir_motivo,
    prova: c.prova,
    ao_pagar: c.ao_pagar,
    origem: c.origem,
    descricao: c.descricao,
    link_url: aberta ? c.link_url : null,
    pix_copia_e_cola: aberta ? c.pix_copia_e_cola : null,
    vence_em: c.vence_em,
    valida_ate: c.valida_ate,
    pago_em: c.pago_em,
    enviado_em: c.enviado_em,
    conferida_em: c.conferida_em,
    cancelada_em: c.cancelada_em,
    /** O último lembrete que saiu para o cliente. */
    lembrado_em: c.lembrete_dia_em ?? c.lembrete_vespera_em,
    criado_por_user_id: c.criado_por_user_id,
    created_at: c.created_at,
    teste: c.conta?.mode === "teste",
    /** O modo manual não tem conta: não há o que cancelar no gateway. */
    cancelavel: (aberta && (c.gateway_id !== null || pelaChave)) || c.status === "sugerida",
    reenviavel: aberta && (c.gateway_id !== null || pelaChave) && c.conversation_id !== null,
    /** Ninguém avisa que pagou: uma pessoa olha o extrato e marca. */
    confirmacao_manual: pelaChave && c.status !== "sugerida",
    /** Nasceu sem negócio (nenhum aberto, ou mais de um). Já devolvida ou encerrada, não muda mais nada. */
    aceita_negocio: c.lead_id === null && c.contact_id !== null && ["pendente", "a_conferir", "paga"].includes(c.status),
    /** Quem gerencia pode dizer que recebeu. */
    aceita_baixa: aberta || c.status === "a_conferir",
  };
}
export type CobrancaNaTela = ReturnType<typeof cobrancaParaTela>;
