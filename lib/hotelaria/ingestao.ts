/**
 * A INGESTÃO: o caminho único por onde uma entrega de reservas (webhook, API,
 * sincronização, teste da tela) vira contato, reserva gravada, eventos de
 * automação, card no funil e linha do tempo. Igual para todo adaptador.
 *
 * Plano: T3 de docs/superpowers/plans/2026-12-03-hotelaria.md ("O algoritmo").
 *
 * ─── A ordem é o que impede a mensagem em dobro (R1) ────────────────────────
 * 1. Recibo `processado` com a mesma chave → `repetido`: nada é emitido (só o
 *    card é reconciliado, o que é idempotente).
 * 2–3. Lê a reserva gravada e decide a transição: evento atrasado →
 *    `desatualizado`, nada muda.
 * 4. Contato (ou nenhum, sem telefone e sem e-mail → aviso).
 * 5. `fn_hotelaria_gravar_reserva`: grava e emite os eventos NA MESMA
 *    transação, com troca condicionada pela `updated_at` lida no passo 2.
 * 6–7. Card e linha do tempo.
 * 8. Recibo `processado` POR ÚLTIMO. Um erro entre 5 e 8 deixa a entrega
 *    reprocessável, e na reentrega o passo 3 vê o status igual: sem evento.
 *
 * ─── O `p_esperado` é a string do banco, intacta (aviso 1 da T1) ───────────
 * `updated_at` tem microssegundos e o `Date` do JS só milissegundos. Passar a
 * versão por `new Date()` faria TODA atualização perder a troca condicionada
 * para sempre. A string que o PostgREST devolveu vai como veio.
 *
 * ─── O que não vai no evento ────────────────────────────────────────────────
 * Nome, telefone e e-mail. O evento é sobre o contato (`entity_id`), e o motor
 * hidrata o contato pela linha; um evento com PII seria uma cópia fora do
 * alcance da anonimização.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { HandlerCtx } from "@/lib/api/handlers/types";
import { encontrarOuCriarContato } from "@/lib/contacts/encontrar-ou-criar";
import { adaptadorDe } from "@/lib/hotelaria/adaptadores";
import type { ContextoDoAdaptador, ResultadoDoRecebimento } from "@/lib/hotelaria/adaptadores/porta";
import {
  abrirAvisoDeFalha,
  abrirAvisoSemContato,
  LIMITE_DE_FALHAS,
  resolverAvisoDeFalha,
} from "@/lib/hotelaria/avisos";
import {
  validarReserva,
  type AvisoDeCampo,
  type ErroDeCampo,
  type ReservaCanonica,
  type StatusCanonico,
} from "@/lib/hotelaria/contrato";
import { garantirNegocioDaReserva, tituloDoNegocio } from "@/lib/hotelaria/funil";
import {
  MAXIMO_DE_RESERVAS_POR_ENTREGA,
  type Mapeamento,
  type ResultadoDaTraducao,
} from "@/lib/hotelaria/mapeamento";
import { chaveDaEntrega, decidirTransicao, type DecisaoDeTransicao } from "@/lib/hotelaria/transicao";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { logger } from "@/lib/logger";

export type PropriedadeLida = {
  id: string;
  organization_id: string;
  nome: string;
  fuso: string;
  adaptador: string;
  mapeamento: Mapeamento;
  funil_id: string | null;
  etapa_por_status: Partial<Record<StatusCanonico, string>>;
  falhas_seguidas: number;
  capturando_amostra: boolean;
  channel_session_id: string | null;
};

export type OrigemDaEntrega = "webhook" | "api" | "sincronizacao" | "teste";
export type EstadoDoRecibo = "processado" | "repetido" | "desatualizado" | "recusado";

export interface ReciboDaEntrega {
  external_id: string | null;
  estado: EstadoDoRecibo;
  reserva_id: string | null;
}

export interface ResultadoDaEntrega {
  http: 200 | 422;
  recibos: ReciboDaEntrega[];
  erros?: ErroDeCampo[];
  avisos?: AvisoDeCampo[];
}

export interface EntradaDaEntrega {
  propriedade: PropriedadeLida;
  origem: OrigemDaEntrega;
  payload: unknown;
  /** `true` quando o payload já está no contrato (API REST, sincronização): uma reserva ou uma lista. */
  canonico?: boolean;
  requestId: string;
  /** Cabeçalhos da entrega (minúsculas), para o `receber` do adaptador. */
  cabecalhos?: Record<string, string>;
  /** Credenciais decifradas, `fetch` protegido e relógio, para o `receber` do adaptador. */
  contexto?: Partial<Pick<ContextoDoAdaptador, "credenciais" | "fetch" | "agora">>;
}

/** O erro do recibo quando a troca condicionada perde duas vezes seguidas. */
export const ERRO_DE_CONFLITO = "conflito_de_gravacao";

export const ROTULO_DO_STATUS: Readonly<Record<StatusCanonico, string>> = {
  pendente: "Pendente",
  confirmada: "Confirmada",
  hospedada: "Hospedada",
  finalizada: "Finalizada",
  cancelada: "Cancelada",
  nao_compareceu: "Não compareceu",
};

/** Os status em que alguém precisa falar com o hóspede — sem contato, abre aviso. */
const PRECISA_DE_CONTATO: ReadonlySet<StatusCanonico> = new Set(["confirmada", "hospedada"]);

/** A reserva como está gravada. `updated_at` é a string do banco, intacta. */
interface ReservaGravada {
  id: string;
  status: StatusCanonico;
  chegada: string;
  saida: string;
  versao_externa: string | null;
  updated_at: string;
  contact_id: string | null;
  lead_id: string | null;
  checkin_em: string | null;
  checkout_em: string | null;
  cancelada_em: string | null;
}

const COLUNAS_DA_GRAVADA =
  "id, status, chegada, saida, versao_externa, updated_at, contact_id, lead_id, checkin_em, checkout_em, cancelada_em";

const semRede: typeof fetch = async () => {
  throw new Error("esta entrada não tem acesso à rede");
};

function falhaDeTraducao(campo: string, motivo: string): ResultadoDaTraducao {
  return { ok: false, erros: [{ indice: 0, campo, motivo }] };
}

/** Payload já no contrato: uma reserva ou uma lista delas. */
function validarCanonicas(payload: unknown): ResultadoDaTraducao {
  const itens = Array.isArray(payload) ? payload : [payload];
  if (itens.length > MAXIMO_DE_RESERVAS_POR_ENTREGA) {
    return falhaDeTraducao("lista", `mais de ${MAXIMO_DE_RESERVAS_POR_ENTREGA} reservas numa entrega`);
  }
  const reservas: ReservaCanonica[] = [];
  const erros: ErroDeCampo[] = [];
  itens.forEach((item, indice) => {
    const r = validarReserva(item, indice);
    if (r.ok) reservas.push(r.reserva);
    else erros.push(...r.erros);
  });
  return erros.length > 0 ? { ok: false, erros } : { ok: true, reservas, avisos: [] };
}

async function traduzirEntrega(entrada: EntradaDaEntrega): Promise<ResultadoDoRecebimento> {
  if (entrada.canonico) return validarCanonicas(entrada.payload);
  const { propriedade } = entrada;
  const adaptador = adaptadorDe(propriedade.adaptador);
  if (!adaptador?.receber) {
    return falhaDeTraducao("adaptador", "o adaptador desta propriedade não recebe reservas por webhook neste servidor");
  }
  const ctx: ContextoDoAdaptador = {
    credenciais: entrada.contexto?.credenciais ?? null,
    fetch: entrada.contexto?.fetch ?? semRede,
    agora: entrada.contexto?.agora ?? (() => new Date()),
    propriedadeId: propriedade.id,
    mapeamento: propriedade.mapeamento,
  };
  try {
    return await adaptador.receber(ctx, { corpo: entrada.payload, cabecalhos: entrada.cabecalhos ?? {} });
  } catch {
    // A porta promete não lançar; um adaptador que lança não derruba a entrada.
    return falhaDeTraducao("entrega", "entrega ilegível");
  }
}

// ─── Recibos ─────────────────────────────────────────────────────────────────

interface LinhaDoRecibo {
  estado: EstadoDoRecibo;
  chave: string | null;
  external_id: string | null;
  reserva_id: string | null;
  erro?: string | null;
}

async function gravarRecibo(
  admin: SupabaseClient,
  entrada: EntradaDaEntrega,
  recibo: LinhaDoRecibo,
): Promise<{ ok: true } | { ok: false; codigo: string | undefined; mensagem: string }> {
  const { error } = await admin.from("hotelaria_recebimentos").insert({
    organization_id: entrada.propriedade.organization_id,
    propriedade_id: entrada.propriedade.id,
    origem: entrada.origem,
    chave: recibo.chave,
    estado: recibo.estado,
    erro: recibo.erro ? recibo.erro.slice(0, 4000) : null,
    external_id: recibo.external_id,
    reserva_id: recibo.reserva_id,
  });
  if (!error) return { ok: true };
  return { ok: false, codigo: (error as { code?: string }).code, mensagem: error.message };
}

/** Recibo que é rastro, não trava: falhar em gravá-lo vira log. */
async function gravarReciboDeRastro(admin: SupabaseClient, entrada: EntradaDaEntrega, recibo: LinhaDoRecibo) {
  const r = await gravarRecibo(admin, entrada, recibo);
  if (!r.ok) {
    logger.error("[hotelaria] recibo da entrega não foi gravado", {
      organization_id: entrada.propriedade.organization_id,
      propriedade_id: entrada.propriedade.id,
      estado: recibo.estado,
      erro: r.mensagem,
    });
  }
}

function recibo(estado: EstadoDoRecibo, external_id: string | null, reserva_id: string | null): ReciboDaEntrega {
  return { external_id, estado, reserva_id };
}

// ─── Uma reserva ─────────────────────────────────────────────────────────────

async function lerGravada(
  admin: SupabaseClient,
  propriedade: PropriedadeLida,
  externalId: string,
): Promise<ReservaGravada | null> {
  const { data, error } = await admin
    .from("hotelaria_reservas")
    .select(COLUNAS_DA_GRAVADA)
    .eq("organization_id", propriedade.organization_id)
    .eq("propriedade_id", propriedade.id)
    .eq("external_id", externalId)
    .maybeSingle();
  if (error) throw new Error(`hotelaria: leitura da reserva falhou: ${error.message}`);
  return (data as ReservaGravada | null) ?? null;
}

async function contatoDaReserva(
  admin: SupabaseClient,
  propriedade: PropriedadeLida,
  reserva: ReservaCanonica,
  atual: ReservaGravada | null,
): Promise<string | null> {
  if (atual?.contact_id) return atual.contact_id;
  const { telefone, email, nome } = reserva.hospede;
  if (!telefone && !email) return null;
  const contato = await encontrarOuCriarContato(admin, propriedade.organization_id, {
    nome,
    telefone: telefone ?? null,
    email: email ?? null,
    source: "hotelaria",
    sourceMetadata: { hotelaria_propriedade_id: propriedade.id },
  });
  // Com canal e sem contato é falha de cadastro (o helper já logou): gravar a
  // reserva sem contato perderia o evento de vez. Lançar deixa a entrega
  // reprocessável.
  if (!contato.id) throw new Error("hotelaria: o contato do hóspede não pôde ser resolvido");
  return contato.id;
}

/** O instante do fato, carimbado na primeira vez que o status é alcançado; os outros ficam como estão. */
function marcosDoStatus(status: StatusCanonico, atual: ReservaGravada | null, agora: string) {
  return {
    checkin_em: atual?.checkin_em ?? (status === "hospedada" || status === "finalizada" ? agora : null),
    checkout_em: atual?.checkout_em ?? (status === "finalizada" ? agora : null),
    cancelada_em: atual?.cancelada_em ?? (status === "cancelada" ? agora : null),
  };
}

function linhaDaReserva(reserva: ReservaCanonica, contactId: string | null, atual: ReservaGravada | null) {
  return {
    external_id: reserva.id_externo,
    contact_id: contactId,
    // A linha vai INTEIRA (chave ausente grava nulo): o card já ligado não pode se perder.
    lead_id: atual?.lead_id ?? null,
    status: reserva.status,
    chegada: reserva.chegada,
    saida: reserva.saida,
    adultos: reserva.adultos ?? null,
    criancas: reserva.criancas ?? null,
    quarto: reserva.quarto ?? null,
    tipo_de_quarto: reserva.tipo_de_quarto ?? null,
    valor_total_cents: reserva.valor_total_cents ?? null,
    valor_em_aberto_cents: reserva.valor_em_aberto_cents ?? null,
    currency: reserva.moeda ?? "BRL",
    canal: reserva.canal ?? null,
    observacoes: reserva.observacoes ?? null,
    versao_externa: reserva.atualizado_em ?? null,
    ...marcosDoStatus(reserva.status, atual, new Date().toISOString()),
  };
}

function payloadDoEvento(propriedade: PropriedadeLida, reserva: ReservaCanonica, reservaId: string | null) {
  // A ordem e o conjunto das chaves são o contrato com o motor (e o teste o
  // prende). `reserva_id` é carimbado pelo banco com o id da linha gravada.
  return {
    reserva_id: reservaId,
    propriedade_id: propriedade.id,
    status: reserva.status,
    chegada: reserva.chegada,
    saida: reserva.saida,
    quarto: reserva.quarto ?? null,
    tipo_de_quarto: reserva.tipo_de_quarto ?? null,
  };
}

function ddmm(data: string): string {
  return `${data.slice(8, 10)}/${data.slice(5, 7)}`;
}

async function registrarNaLinhaDoTempo(
  admin: SupabaseClient,
  ctx: HandlerCtx,
  propriedade: PropriedadeLida,
  alvo: { leadId: string; contactId: string | null; reservaId: string },
  reserva: ReservaCanonica,
  atual: ReservaGravada | null,
  decisao: Extract<DecisaoDeTransicao, { aplicar: true }>,
) {
  // O `reason` aparece na tela e no export LGPD: sem nome, telefone nem e-mail.
  const base = {
    organizationId: propriedade.organization_id,
    leadId: alvo.leadId,
    contactId: alvo.contactId,
    sourceModule: "hotelaria",
    sourceId: alvo.reservaId,
    actor: ctx.actor,
    payload: {
      reserva_id: alvo.reservaId,
      propriedade_id: propriedade.id,
      status: reserva.status,
      chegada: reserva.chegada,
      saida: reserva.saida,
    },
  };
  const linhas: Array<Parameters<typeof emitLeadActivity>[1]> = [];
  if (atual === null) {
    linhas.push({
      ...base,
      type: "hotelaria_reserva_recebida",
      reason: `Reserva ${reserva.id_externo} de ${propriedade.nome}: ${ddmm(reserva.chegada)}–${ddmm(reserva.saida)}`,
    });
  } else {
    if (decisao.statusMudou) {
      linhas.push({
        ...base,
        type: "hotelaria_status_mudou",
        reason: `${ROTULO_DO_STATUS[atual.status]} → ${ROTULO_DO_STATUS[reserva.status]}`,
      });
    }
    if (decisao.datasMudaram) {
      linhas.push({
        ...base,
        type: "hotelaria_datas_mudaram",
        reason: `${ddmm(atual.chegada)}–${ddmm(atual.saida)} → ${ddmm(reserva.chegada)}–${ddmm(reserva.saida)}`,
      });
    }
  }
  for (const linha of linhas) {
    const r = await emitLeadActivity(admin, linha);
    if (!r.ok) {
      logger.warn("[hotelaria] linha do tempo da reserva não foi gravada", {
        organization_id: propriedade.organization_id,
        tipo: linha.type,
        erro: r.error,
      });
    }
  }
}

async function processarReserva(
  admin: SupabaseClient,
  entrada: EntradaDaEntrega,
  ctx: HandlerCtx,
  reserva: ReservaCanonica,
): Promise<ReciboDaEntrega> {
  const { propriedade } = entrada;
  const orgId = propriedade.organization_id;
  const externo = reserva.id_externo;
  const titulo = tituloDoNegocio(reserva.hospede.nome, reserva.chegada, reserva.saida);

  // 1 · a mesma entrega já foi processada: nada é emitido; só o card é reconciliado.
  const chave = chaveDaEntrega(reserva);
  const { data: jaVista, error: erroDaChave } = await admin
    .from("hotelaria_recebimentos")
    .select("id")
    .eq("organization_id", orgId)
    .eq("propriedade_id", propriedade.id)
    .eq("chave", chave)
    .eq("estado", "processado")
    .limit(1);
  if (erroDaChave) throw new Error(`hotelaria: leitura do recibo falhou: ${erroDaChave.message}`);
  if (Array.isArray(jaVista) && jaVista.length > 0) {
    const gravada = await lerGravada(admin, propriedade, externo);
    if (gravada) {
      await garantirNegocioDaReserva(admin, ctx, propriedade, {
        id: gravada.id,
        lead_id: gravada.lead_id,
        contact_id: gravada.contact_id,
        status: gravada.status,
        titulo,
      });
    }
    await gravarReciboDeRastro(admin, entrada, { estado: "repetido", chave, external_id: externo, reserva_id: gravada?.id ?? null });
    return recibo("repetido", externo, gravada?.id ?? null);
  }

  // 2–5 · ler, decidir, contato e gravar — com UMA releitura se a troca perder.
  let gravou: { reservaId: string; atual: ReservaGravada | null; contactId: string | null; decisao: Extract<DecisaoDeTransicao, { aplicar: true }> } | null = null;
  for (let tentativa = 0; tentativa < 2 && !gravou; tentativa++) {
    const atual = await lerGravada(admin, propriedade, externo);
    const decisao = decidirTransicao(atual, reserva);
    if (!decisao.aplicar) {
      await gravarReciboDeRastro(admin, entrada, {
        estado: "desatualizado",
        chave,
        external_id: externo,
        reserva_id: atual?.id ?? null,
        erro: decisao.motivo,
      });
      return recibo("desatualizado", externo, atual?.id ?? null);
    }

    const contactId = await contatoDaReserva(admin, propriedade, reserva, atual);
    // Sem contato não há a quem escrever: o evento é sobre o contato.
    const eventos = contactId
      ? decisao.eventos.map((tipo) => ({ tipo, contact_id: contactId, payload: payloadDoEvento(propriedade, reserva, atual?.id ?? null) }))
      : [];
    const { data, error } = await admin.rpc("fn_hotelaria_gravar_reserva", {
      p_org: orgId,
      p_propriedade: propriedade.id,
      p_reserva: linhaDaReserva(reserva, contactId, atual),
      // A string do banco, intacta — nunca `new Date(...)` (aviso 1 da T1).
      p_esperado: atual?.updated_at ?? null,
      p_eventos: eventos,
    });
    if (error) throw new Error(`hotelaria: gravação da reserva falhou: ${error.message}`);
    const resposta = (data ?? {}) as { conflito?: boolean; reserva_id?: string };
    if (resposta.conflito || !resposta.reserva_id) continue;
    gravou = { reservaId: resposta.reserva_id, atual, contactId, decisao };
  }

  if (!gravou) {
    // Outro processo gravou a mesma reserva duas vezes no meio: não é falha
    // do hotel (não soma em `falhas_seguidas`), e a próxima entrega acerta.
    await gravarReciboDeRastro(admin, entrada, { estado: "recusado", chave: null, external_id: externo, reserva_id: null, erro: ERRO_DE_CONFLITO });
    return recibo("recusado", externo, null);
  }

  const { reservaId, atual, contactId, decisao } = gravou;
  if (!contactId && PRECISA_DE_CONTATO.has(reserva.status)) {
    await abrirAvisoSemContato(admin, orgId, reservaId, `${reserva.hospede.nome} (reserva ${externo})`);
  }

  // 6 · o card.
  const leadId = await garantirNegocioDaReserva(admin, ctx, propriedade, {
    id: reservaId,
    lead_id: atual?.lead_id ?? null,
    contact_id: contactId,
    status: reserva.status,
    titulo,
  });

  // 7 · a linha do tempo do card.
  if (leadId) {
    await registrarNaLinhaDoTempo(admin, ctx, propriedade, { leadId, contactId, reservaId }, reserva, atual, decisao);
  }

  // 8 · o recibo, por último.
  const r = await gravarRecibo(admin, entrada, { estado: "processado", chave, external_id: externo, reserva_id: reservaId });
  if (!r.ok) {
    // Outra entrega idêntica processou junto e gravou o recibo antes.
    if (r.codigo === "23505") return recibo("repetido", externo, reservaId);
    throw new Error(`hotelaria: recibo da reserva não foi gravado: ${r.mensagem}`);
  }
  return recibo("processado", externo, reservaId);
}

// ─── A entrega ───────────────────────────────────────────────────────────────

function textoDosErros(erros: ErroDeCampo[]): string {
  return erros.map((e) => `${e.campo}: ${e.motivo}`).join("; ");
}

async function registrarFalha(admin: SupabaseClient, entrada: EntradaDaEntrega, erros: ErroDeCampo[]) {
  const { propriedade } = entrada;
  // Um recibo por reserva recusada (por `indice`), não um por campo.
  const porIndice = new Map<number, ErroDeCampo[]>();
  for (const e of erros) porIndice.set(e.indice, [...(porIndice.get(e.indice) ?? []), e]);
  for (const doItem of porIndice.values()) {
    await gravarReciboDeRastro(admin, entrada, {
      estado: "recusado",
      chave: null,
      external_id: null,
      reserva_id: null,
      erro: textoDosErros(doItem),
    });
  }

  const falhas = propriedade.falhas_seguidas + 1;
  const motivo = textoDosErros(erros).slice(0, 1000);
  const { error } = await admin
    .from("hotelaria_propriedades")
    .update({ falhas_seguidas: falhas, ultimo_erro: motivo, ultimo_erro_em: new Date().toISOString() })
    .eq("organization_id", propriedade.organization_id)
    .eq("id", propriedade.id);
  if (error) {
    logger.error("[hotelaria] falha da entrega não foi registrada na propriedade", {
      organization_id: propriedade.organization_id,
      erro: error.message,
    });
  }
  // Na travessia exata do limite: um aviso por sequência de falhas, não um por entrega.
  if (falhas === LIMITE_DE_FALHAS) await abrirAvisoDeFalha(admin, propriedade, motivo);
  return [...porIndice.keys()].map(() => recibo("recusado", null, null));
}

async function registrarSucesso(admin: SupabaseClient, propriedade: PropriedadeLida) {
  const { error } = await admin
    .from("hotelaria_propriedades")
    .update({ falhas_seguidas: 0, ultimo_recebimento_em: new Date().toISOString() })
    .eq("organization_id", propriedade.organization_id)
    .eq("id", propriedade.id);
  if (error) {
    logger.error("[hotelaria] recebimento não foi registrado na propriedade", {
      organization_id: propriedade.organization_id,
      erro: error.message,
    });
  }
  await resolverAvisoDeFalha(admin, propriedade);
}

/**
 * Uma entrega recusada ANTES da tradução (o corpo nem é JSON): o mesmo registro
 * de falha da tradução recusada — recibo `recusado`, `falhas_seguidas` e o aviso
 * na travessia do limite —, para quem configura ver o motivo no mesmo lugar.
 */
export async function registrarEntregaRecusada(
  admin: SupabaseClient,
  entrada: EntradaDaEntrega,
  erros: ErroDeCampo[],
): Promise<ResultadoDaEntrega> {
  const recibos = await registrarFalha(admin, entrada, erros);
  return { http: 422, recibos, erros };
}

/**
 * Processa uma entrega inteira. Nunca grava nada fora da organização da
 * propriedade, que quem chama resolveu de fonte confiável (token do caminho,
 * Bearer ou sessão) — nunca do corpo. Lança só em erro de banco no meio da
 * gravação: a entrega fica reprocessável e a reentrega não duplica evento.
 */
export async function processarEntrega(
  admin: SupabaseClient,
  entrada: EntradaDaEntrega,
): Promise<ResultadoDaEntrega> {
  const traducao = await traduzirEntrega(entrada);
  if ("ignorar" in traducao) return { http: 200, recibos: [] };
  if (!traducao.ok) {
    const recibos = await registrarFalha(admin, entrada, traducao.erros);
    return { http: 422, recibos, erros: traducao.erros };
  }

  const ctx: HandlerCtx = {
    organization_id: entrada.propriedade.organization_id,
    // Quem age é a integração do hotel, não uma pessoa: o mesmo ator da captação por integração.
    actor: { type: "webhook_source", id: entrada.propriedade.id },
    requestId: entrada.requestId,
  };
  const recibos: ReciboDaEntrega[] = [];
  for (const reserva of traducao.reservas) {
    recibos.push(await processarReserva(admin, entrada, ctx, reserva));
  }
  if (recibos.some((r) => r.estado !== "recusado")) await registrarSucesso(admin, entrada.propriedade);
  return { http: 200, recibos, ...(traducao.avisos.length > 0 ? { avisos: traducao.avisos } : {}) };
}
