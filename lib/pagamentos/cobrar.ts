/**
 * CRIAR A COBRANÇA na conta da empresa, em três fases (desenho §8.3): reserva
 * `criando` → gateway, fora de transação → `pendente` por compare-and-set.
 *
 * O gateway não aceita chave de idempotência e aceita referência repetida. Por
 * isso uma resposta que não chegou NUNCA é repetida: a linha fica `criando` e
 * `resolverCriando` a reencontra pela referência.
 *
 * O documento do pagador passa por aqui rumo ao gateway e não é gravado, nem
 * logado, nem auditado.
 */
import { randomBytes } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Actor } from "@/lib/api/handlers/types";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { ErroDoProvedor } from "@/lib/erro-do-provedor";
import { logger } from "@/lib/logger";
import { MOEDA_PADRAO } from "@/lib/money";

import { type Instrumento, nadaFoiCriado, type CobrancaLida, type MeiosDePagar } from "./adaptadores/porta";
import { novoTokenDoAviso } from "./assinatura";
import { lerAjustes } from "./ajustes";
import { avisarSobreCobranca } from "./avisos";
import { COLUNAS_DA_COBRANCA, PIX_DA_EMPRESA, TABELA_DE_COBRANCAS, FalhaDaCobranca, lerCobranca, mudarSe, pelaChaveDaEmpresa, type Cobranca } from "./cobranca";
import { aplicarLeitura, instrumentoDaCobranca } from "./conferir";
import { abrirConta, contaAtiva, type ContaAberta } from "./conta";
import { auditarCobranca, registrarNaLinhaDoTempo, tocarMensagens } from "./efeitos";
import { hojeNaEmpresa } from "./dia";
import { montarCodigoPix, type PixDaEmpresa } from "./pix-da-empresa";
import { negocioAbertoUnico } from "./registrar";
import { VALOR_MAXIMO_CENTS, type AoPagar, type OrigemDoRecebimento } from "./vocabulario";

/** Só Pix na Entrega 1. */
export const INSTRUMENTO_PADRAO = "pix_cobranca";
/** Aberta = `criando` ou `pendente`. Segura o clique repetido e a conversa que vira cobrança em série. */
export const MAXIMO_DE_ABERTAS_POR_CONTATO = 5;
/** Em 24 horas, contando as que já acabaram. */
export const MAXIMO_POR_CONTATO_NO_DIA = 10;
export const PRAZO_MAXIMO_EM_DIAS = 365;
/** Uma criação sem resposta só é dada como perdida depois disto: o gateway pode demorar a listá-la. */
export const CARENCIA_DO_CRIANDO_MS = 15 * 60_000;
/** Antes disto, quem criou ainda pode estar gravando: ninguém mais mexe na reserva. */
export const CARENCIA_PARA_ADOTAR_MS = 2 * 60_000;

export interface PedidoDaCobranca {
  organizationId: string;
  conversationId: string;
  contactId: string;
  /** `undefined` = o único negócio aberto do contato; `null` = nenhum. */
  leadId?: string | null;
  valorCents: number;
  descricao: string;
  /** `AAAA-MM-DD`, no fuso da empresa. */
  venceEm: string;
  /** Encerrar sozinha se não for paga até `venceEm`. */
  venceSozinha?: boolean;
  /** Ausente: fecha o negócio; na conta de teste, só registra. */
  aoPagar?: AoPagar;
  documento: string | null;
  /** Pela chave Pix da empresa, sem meio de pagamento: ninguém avisa que foi paga, uma pessoa confere. */
  pelaChaveDaEmpresa?: boolean;
  chaveDeIdempotencia: string;
  origem: OrigemDoRecebimento;
  /** O agente de IA que pediu. */
  criadoPorAgenteId?: string | null;
  propostaId?: string | null;
  /** A sugestão da IA que esta pessoa revisou: a MESMA linha vira a cobrança, com o que ela submeteu. */
  sugestao?: Cobranca | null;
  criadoPorUserId: string | null;
  ator: Actor;
  requestId: string;
}

export type MotivoDaRecusaDaCobranca =
  | "sem_conta"
  | "sem_chave_pix"
  | "conta_nao_abre"
  | "valor_invalido"
  | "valor_abaixo_do_minimo"
  | "prazo_invalido"
  | "contato_indisponivel"
  | "negocio_invalido"
  | "sugestao_ja_decidida"
  | "proposta_ja_cobrada"
  | "limite_de_abertas"
  | "limite_do_dia"
  | "falta_documento"
  | "documento_invalido"
  | "chave_recusada"
  | "gateway_fora"
  | "gateway_recusou";

export type ResultadoDaCobranca =
  | { ok: true; cobranca: Cobranca; repetida: boolean }
  /** O gateway não respondeu: a linha existe como `criando`, e quem a resolve é a conferência. */
  | { ok: false; motivo: "ainda_criando"; cobranca: Cobranca }
  | { ok: false; motivo: MotivoDaRecusaDaCobranca; detalhe?: { minimo_cents?: number; codigo?: string } };

export function prazoValido(venceEm: string, hoje: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(venceEm)) return false;
  const dia = Date.parse(`${venceEm}T00:00:00Z`);
  // `2026-02-31` vira março no Date: a volta tem de bater.
  if (Number.isNaN(dia) || new Date(dia).toISOString().slice(0, 10) !== venceEm) return false;
  const dias = (dia - Date.parse(`${hoje}T00:00:00Z`)) / 86_400_000;
  return dias >= 0 && dias <= PRAZO_MAXIMO_EM_DIAS;
}

async function daChave(admin: SupabaseClient, p: PedidoDaCobranca): Promise<Cobranca | null> {
  const { data, error } = await admin
    .from(TABELA_DE_COBRANCAS)
    .select(COLUNAS_DA_COBRANCA)
    .eq("organization_id", p.organizationId)
    .eq("chave_de_idempotencia", p.chaveDeIdempotencia)
    .maybeSingle();
  if (error) throw new FalhaDaCobranca("cobrança ilegível pela chave", error.code);
  return (data as unknown as Cobranca | null) ?? null;
}

const repeticao = (c: Cobranca): ResultadoDaCobranca =>
  c.status === "criando"
    ? { ok: false, motivo: "ainda_criando", cobranca: c }
    : c.provedor_ref === null && !pelaChaveDaEmpresa(c)
      ? { ok: false, motivo: "gateway_recusou" }
      : { ok: true, cobranca: c, repetida: true };

export async function criarCobranca(admin: SupabaseClient, p: PedidoDaCobranca): Promise<ResultadoDaCobranca> {
  const jaFeita = await daChave(admin, p);
  if (jaFeita) return repeticao(jaFeita);

  // ── 1. Pré-voo: nada foi gravado, e recusa aqui não gasta reserva ─────────
  const via = p.pelaChaveDaEmpresa ? await viaDaChave(admin, p.organizationId) : await viaDaConta(admin, p.organizationId);
  if (via.motivo !== undefined) return { ok: false, motivo: via.motivo };

  if (!Number.isInteger(p.valorCents) || p.valorCents <= 0 || p.valorCents > VALOR_MAXIMO_CENTS) return { ok: false, motivo: "valor_invalido" };
  if (via.conta && p.valorCents < via.conta.instrumento.minimoCents) {
    return { ok: false, motivo: "valor_abaixo_do_minimo", detalhe: { minimo_cents: via.conta.instrumento.minimoCents } };
  }
  if (!prazoValido(p.venceEm, await hojeNaEmpresa(admin, p.organizationId))) return { ok: false, motivo: "prazo_invalido" };

  const { data: contatoLido, error: erroDoContato } = await admin
    .from("contacts")
    .select("id, name, display_name, phone_number, is_anonymized")
    .eq("organization_id", p.organizationId)
    .eq("id", p.contactId)
    .maybeSingle();
  if (erroDoContato) throw new FalhaDaCobranca("contato ilegível", erroDoContato.code);
  const contato = contatoLido as { name: string | null; display_name: string | null; phone_number: string | null; is_anonymized: boolean } | null;
  if (!contato || contato.is_anonymized) return { ok: false, motivo: "contato_indisponivel" };

  let leadId = p.leadId;
  if (leadId === undefined) {
    leadId = await negocioAbertoUnico(admin, p.organizationId, p.contactId);
  } else if (leadId !== null) {
    const { data, error } = await admin
      .from("crm_leads")
      .select("id")
      .eq("organization_id", p.organizationId)
      .eq("contact_id", p.contactId)
      .eq("id", leadId)
      .eq("status", "open")
      .maybeSingle();
    if (error) throw new FalhaDaCobranca("negócio ilegível", error.code);
    if (!data) return { ok: false, motivo: "negocio_invalido" };
  }

  // ponytail: contar e inserir não é atômico; dois cliques no mesmo instante passam de 5 para 6.
  const { count, error: erroDaConta } = await admin
    .from(TABELA_DE_COBRANCAS)
    .select("id", { count: "exact", head: true })
    .eq("organization_id", p.organizationId)
    .eq("contact_id", p.contactId)
    // O modo manual fica de fora: ali o CRM não criou cobrança nenhuma.
    .not("instrumento", "is", null)
    .in("status", ["criando", "pendente"]);
  if (erroDaConta) throw new FalhaDaCobranca("cobranças abertas ilegíveis", erroDaConta.code);
  if ((count ?? 0) >= MAXIMO_DE_ABERTAS_POR_CONTATO) return { ok: false, motivo: "limite_de_abertas" };
  const { count: doDia, error: erroDoDia } = await admin
    .from(TABELA_DE_COBRANCAS)
    .select("id", { count: "exact", head: true })
    .eq("organization_id", p.organizationId)
    .eq("contact_id", p.contactId)
    .or(`provedor_ref.not.is.null,provedor.eq.${PIX_DA_EMPRESA}`)
    .gte("created_at", new Date(Date.now() - 86_400_000).toISOString());
  if (erroDoDia) throw new FalhaDaCobranca("cobranças do dia ilegíveis", erroDoDia.code);
  if ((doDia ?? 0) >= MAXIMO_POR_CONTATO_NO_DIA) return { ok: false, motivo: "limite_do_dia" };

  const pagador = { contatoRef: p.contactId, nome: nomeDoContato(contato) ?? "Cliente", documento: p.documento, telefone: contato.phone_number };
  try {
    const falta = via.conta ? await via.conta.instrumento.faltaDoPagador(via.conta.aberta.ctx, pagador) : null;
    if (falta) return { ok: false, motivo: falta === "documento" ? "falta_documento" : "documento_invalido" };
  } catch (e) {
    return recusaDoGateway(e, p.organizationId);
  }

  const referencia = randomBytes(10).toString("hex").toUpperCase();
  const comum = {
    lead_id: leadId,
    ...(via.conta
      ? { provedor: via.conta.aberta.linha.provider, gateway_id: via.conta.aberta.linha.id, instrumento: INSTRUMENTO_PADRAO, status: "criando" }
      : // Não há gateway a esperar: nasce pronta. E não vence sozinha, porque ninguém saberia se foi paga.
        { provedor: PIX_DA_EMPRESA, gateway_id: null, instrumento: PIX_DA_EMPRESA, status: "pendente", pix_copia_e_cola: montarCodigoPix(via.pix, p.valorCents, referencia) }),
    referencia,
    valor_cents: p.valorCents,
    moeda: MOEDA_PADRAO,
    descricao: p.descricao,
    vence_em: p.venceEm,
    ...(p.venceSozinha && via.conta ? { valida_ate: p.venceEm } : {}),
    criado_por_user_id: p.criadoPorUserId,
    chave_de_idempotencia: p.chaveDeIdempotencia,
    ao_pagar: p.aoPagar ?? (via.conta?.aberta.linha.mode === "teste" ? "so_registrar" : "ganhar_negocio"),
  };
  const { data: reservada, error: erroDaReserva } = p.sugestao
    ? await admin
        .from(TABELA_DE_COBRANCAS)
        // `created_at` recomeça: é dele que sai a carência da criação sem resposta.
        .update({ ...comum, created_at: new Date().toISOString() })
        .eq("organization_id", p.organizationId)
        .eq("id", p.sugestao.id)
        .eq("status", "sugerida")
        .select(COLUNAS_DA_COBRANCA)
        .maybeSingle()
    : await admin
        .from(TABELA_DE_COBRANCAS)
        .insert({
          ...comum,
          organization_id: p.organizationId,
          conversation_id: p.conversationId,
          contact_id: p.contactId,
          // A coluna é obrigatória e só o modo manual a usa: o texto do segredo não é guardado em lugar nenhum.
          aviso_token_hash: novoTokenDoAviso().hash,
          origem: p.origem,
          criado_por_agente_id: p.criadoPorAgenteId ?? null,
          proposta_id: p.propostaId ?? null,
        })
        .select(COLUNAS_DA_COBRANCA)
        .single();
  if (erroDaReserva) {
    // O mesmo pedido, ao mesmo tempo: quem reservou primeiro é quem cria.
    const outra = erroDaReserva.code === "23505" ? await daChave(admin, p) : null;
    if (outra) return repeticao(outra);
    // Não foi a chave: a proposta já tem outra cobrança aberta (índice único).
    if (erroDaReserva.code === "23505") return { ok: false, motivo: "proposta_ja_cobrada" };
    throw new FalhaDaCobranca("cobrança não reservada", erroDaReserva.code);
  }
  // Só a promoção volta vazia: outra pessoa decidiu esta sugestão primeiro.
  if (!reservada) return { ok: false, motivo: "sugestao_ja_decidida" };
  const reserva = reservada as unknown as Cobranca;
  if (!via.conta) return contarCriacao(admin, reserva, p);
  const { aberta, instrumento } = via.conta;

  // ── 2. O gateway ──────────────────────────────────────────────────────────
  let criada: CobrancaLida & MeiosDePagar;
  try {
    criada = await instrumento.criarCobranca(aberta.ctx, {
      pagador,
      valorCents: p.valorCents,
      venceNoDia: p.venceEm,
      descricao: p.descricao,
      referencia: reserva.referencia!,
    });
  } catch (e) {
    if (!nadaFoiCriado(e)) {
      logger.warn("pagamentos.criacao_sem_resposta", { cobranca_id: reserva.id, codigo: e instanceof ErroDoProvedor ? e.codigo : "inesperado" });
      return { ok: false, motivo: "ainda_criando", cobranca: reserva };
    }
    // A sugestão recusada pelo gateway volta a ser sugestão: a pessoa corrige e tenta de novo.
    // Nos dois casos a chave do pedido é solta: nada existe lá, e repetir o pedido tenta de verdade.
    const chave_de_idempotencia = `recusada:${reserva.id}:${reserva.referencia}`;
    await mudarSe(admin, reserva, p.sugestao ? { status: "sugerida", gateway_id: null, chave_de_idempotencia } : { status: "cancelada", cancelada_em: new Date().toISOString(), chave_de_idempotencia });
    return recusaDoGateway(e, p.organizationId);
  }

  // ── 3. Gravação ───────────────────────────────────────────────────────────
  const pendente = await adotar(admin, reserva, criada);
  if (pendente === null) {
    // A conferência a reencontrou antes desta gravação: ela já contou a história.
    const relida = await lerCobranca(admin, p.organizationId, reserva.id);
    return relida ? repeticao(relida) : { ok: false, motivo: "ainda_criando", cobranca: reserva };
  }
  return contarCriacao(admin, pendente, p);
}

async function contarCriacao(admin: SupabaseClient, c: Cobranca, p: PedidoDaCobranca): Promise<ResultadoDaCobranca> {
  await registrarNaLinhaDoTempo(admin, c, "charge_created", p.ator);
  await auditarCobranca("pagamento.cobranca_criada", c, { userId: p.criadoPorUserId, requestId: p.requestId }, { origem: p.origem });
  return { ok: true, cobranca: c, repetida: false };
}

type SemVia = { motivo: MotivoDaRecusaDaCobranca };

async function viaDaConta(admin: SupabaseClient, organizationId: string): Promise<SemVia | { motivo?: undefined; conta: { aberta: ContaAberta; instrumento: Instrumento } }> {
  const linha = await contaAtiva(admin, organizationId);
  if (!linha) return { motivo: "sem_conta" };
  const aberta = abrirConta(linha);
  const instrumento = aberta?.adaptador.instrumentos[INSTRUMENTO_PADRAO];
  return aberta && instrumento ? { conta: { aberta, instrumento } } : { motivo: "conta_nao_abre" };
}

async function viaDaChave(admin: SupabaseClient, organizationId: string): Promise<SemVia | { motivo?: undefined; conta: null; pix: PixDaEmpresa }> {
  const { pix } = await lerAjustes(admin, organizationId);
  return pix ? { conta: null, pix } : { motivo: "sem_chave_pix" };
}

function recusaDoGateway(e: unknown, organizationId: string): ResultadoDaCobranca {
  if (!(e instanceof ErroDoProvedor)) throw e;
  logger.warn("pagamentos.gateway_recusou", { organization_id: organizationId, status: e.status, codigo: e.codigo });
  if (e.codigo === "documento_obrigatorio") return { ok: false, motivo: "falta_documento" };
  if (e.codigo === "documento_invalido" || e.codigo === "invalid_cpfCnpj") return { ok: false, motivo: "documento_invalido" };
  if (e.status === 401 || e.codigo === "sem_chave") return { ok: false, motivo: "chave_recusada", detalhe: { codigo: e.codigo } };
  if (e.transitorio) return { ok: false, motivo: "gateway_fora" };
  // Sempre com código: sem ele, `gateway_recusou` quer dizer que a conferência encerrou a que ficou sem resposta.
  return { ok: false, motivo: "gateway_recusou", detalhe: { codigo: e.codigo || "recusado" } };
}

const adotar = (admin: SupabaseClient, reserva: Cobranca, criada: CobrancaLida & MeiosDePagar) =>
  mudarSe(admin, reserva, {
    status: "pendente",
    provedor_ref: criada.provedorRef,
    link_url: criada.linkUrl,
    pix_copia_e_cola: criada.pixCopiaECola,
    conferida_em: new Date().toISOString(),
  });

/**
 * A criação que ficou sem resposta. Achou uma → adota; achou várias → adota a
 * mais antiga e apaga as outras; não achou depois da carência → cancela.
 * `true` = a linha saiu de `criando`.
 */
export async function resolverCriando(admin: SupabaseClient, reserva: Cobranca, aberta: ContaAberta, requestId: string): Promise<boolean> {
  const instrumento = instrumentoDaCobranca(aberta, reserva);
  if (!instrumento || reserva.referencia === null) return false;
  try {
    const achadas = await instrumento.buscarPorReferencia(aberta.ctx, reserva.referencia);
    const vivas = achadas.filter((a) => a.situacao !== "cancelada");
    const adotada = vivas.find((a) => a.situacao === "paga") ?? vivas[0];
    if (!adotada) {
      if (Date.now() - Date.parse(reserva.created_at) < CARENCIA_DO_CRIANDO_MS) return false;
      const encerrada = await mudarSe(admin, reserva, { status: "cancelada", cancelada_em: new Date().toISOString() });
      if (encerrada) await avisarSobreCobranca(admin, reserva.organization_id, reserva.id, { titulo: "Uma cobrança não foi criada", corpo: "O meio de pagamento não respondeu, e a cobrança não existe lá. Nada foi enviado ao cliente. Antes de criar de novo, veja na conversa se já saiu outra.", teste: reserva.conta?.mode === "teste" });
      return encerrada !== null;
    }
    const meios = await instrumento.lerMeiosDePagar(aberta.ctx, adotada.provedorRef);
    const pendente = await adotar(admin, reserva, { ...adotada, ...meios });
    if (!pendente) return false;
    for (const sobra of vivas.filter((a) => a.provedorRef !== adotada.provedorRef)) {
      await instrumento.cancelarCobranca(aberta.ctx, sobra.provedorRef);
    }
    await registrarNaLinhaDoTempo(admin, pendente, "charge_created", { type: "webhook_source", id: "pagamentos" });
    await auditarCobranca("pagamento.cobranca_criada", pendente, { userId: null, requestId }, { origem: pendente.origem, reencontrada: true });
    // Quem clicou já saiu da tela: a cobrança pronta precisa de alguém para enviá-la.
    await avisarSobreCobranca(admin, pendente.organization_id, pendente.id, { titulo: "Uma cobrança ficou pronta e não foi enviada", corpo: "O meio de pagamento demorou a responder. Ela já existe: copie o link ou o código e mande ao cliente.", teste: pendente.conta?.mode === "teste" });
    await aplicarLeitura(admin, pendente, adotada, requestId);
    await tocarMensagens(admin, pendente);
    return true;
  } catch (e) {
    if (!(e instanceof ErroDoProvedor)) throw e;
    logger.warn("pagamentos.criando_nao_resolvida", { cobranca_id: reserva.id, status: e.status, codigo: e.codigo });
    return false;
  }
}
