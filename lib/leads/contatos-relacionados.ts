/**
 * AS OUTRAS PESSOAS DO NEGÓCIO — leitor e escritor num lugar só (#1506 F3).
 *
 * O negócio guarda UM contato (`crm_leads.contact_id`) e as outras pessoas
 * viram texto na descrição. O schema já prevê o vínculo — `crm_lead_links` com
 * `target_kind='contact'` (Spec 02 §2.6) —, e este módulo é o vocabulário e as
 * defesas dele, compartilhados por TODO mundo que lê ou escreve o vínculo:
 *
 *  - a rota `/api/v1/leads/[id]/contatos-relacionados` (GET/POST/DELETE);
 *  - `crm_get_lead`, que passou a devolver `contatos_relacionados`;
 *  - `crm_link_contact_to_lead`, a ferramenta de vincular/desvincular.
 *
 * POR QUE UM MÓDULO, E NÃO LITERAIS EM CADA PONTA: `target_kind` é polimórfico
 * (CHECK de sete valores no baseline) e `link_kind` é a segunda chave do índice
 * único. Escrever os dois em cada leitor e cada escritor é como uma das pontas
 * diverge e a linha some da tela sem erro nenhum. Aqui eles existem UMA vez
 * (`ALVO_DE_CONTATO` / `VINCULO_DE_CONTATO`), e a ferramenta do MCP importa
 * estes, nunca copia a string.
 *
 * AS TRÊS DEFESAS (o comentário da rota as descreve em prosa; aqui elas vivem):
 *
 *  1. ORGANIZAÇÃO ALÉM DA RLS. `target_id` não é FK para `contacts` — é o preço
 *     do alvo polimórfico —, então um link forjado pode apontar para contato de
 *     outra organização. Toda consulta daqui filtra `organization_id` à mão e
 *     toda leitura confere a org do CONTATO, não só a do negócio. Vale no
 *     leitor e no escritor: a RLS do `crm_lead_links` só olha a org do NEGÓCIO.
 *  2. LÁPIDE DE FUSÃO APARECE PELO VENCEDOR. `is_merged_into` é o mapa que a
 *     fusão de contatos reponta; quem lê sobe a cadeia até o vencedor, senão a
 *     tela exibe um contato que a fusão aposentou.
 *  3. ANONIMIZADO APARECE COMO ANONIMIZADO. A cascata LGPD já redigiu nome e
 *     telefone; o leitor não mente sobre o estado e devolve o flag, e nunca
 *     mostra o número de um anonimizado — mesmo que a redação não tenha rodado.
 *
 * A TRILHA: `lead.participant_added` / `lead.participant_removed` no negócio, e
 * o papel vai só como "havia papel" (`com_papel`), nunca o texto livre — o
 * mesmo contrato que o teste da F2 prende.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { logger } from "@/lib/logger";

/**
 * O VOCABULÁRIO DESTE VÍNCULO, num lugar só.
 *
 * Os dois outros leitores do produto (`contacts/[id]/crm-summary` e
 * `leads/[id]/conversas-e-ligacoes`) importam daqui pela rota, que reexporta —
 * mudar o valor aqui muda as três pontas de uma vez.
 */
export const ALVO_DE_CONTATO = "contact" as const;
export const VINCULO_DE_CONTATO = "related" as const;

/** O que a tela (e o agente) recebem por pessoa. */
export interface ContatoRelacionado {
  contact_id: string;
  nome: string | null;
  papel: string | null;
  anonimizado: boolean;
  /**
   * O número da pessoa e a conversa mais recente dela (#3669): com o comprador
   * e o fixo da loja na mesma lista, o número É o que distingue um do outro, e
   * a conversa é o atalho que a vendedora procura. AUSENTES quando não há
   * (sem telefone, anonimizado, nenhuma conversa) — nunca uma string vazia que
   * a tela teria de adivinhar.
   */
  telefone?: string;
  conversa_id?: string;
}

/** Os códigos de recusa do vínculo. A rota traduz cada um em status HTTP. */
export type CodigoDeRecusaDoVinculo =
  | "negocio_nao_encontrado"
  | "contato_nao_encontrado"
  | "contato_e_o_principal"
  | "conflito"
  | "banco";

/**
 * A recusa do LEITOR, com o código que a rota converte em 404/500.
 *
 * A leitura devolve o array direto e sinaliza a falha por exceção porque é isso
 * que ela sempre fez: o `responder` da rota devolvia `fail(...)` no meio de
 * várias consultas. A exceção carrega o código e a mensagem do PostgREST; a
 * rota mantém os mesmos status e o mesmo payload de antes.
 */
export class ErroDeContatoRelacionado extends Error {
  constructor(
    readonly codigo: CodigoDeRecusaDoVinculo,
    mensagem: string,
  ) {
    super(mensagem);
    this.name = "ErroDeContatoRelacionado";
  }
}

/** O resultado de uma escrita: sucesso com a âncora, ou recusa nomeada. */
export type ResultadoDoVinculo =
  | { ok: true; contact_id: string; papel: string | null; removido: boolean }
  | { ok: false; codigo: CodigoDeRecusaDoVinculo; mensagem: string };

export interface ContextoDaLeitura {
  /** `null` só no caminho de sessão da rota, onde a RLS prova a organização. */
  organizationId: string | null;
  leadId: string;
}

export interface ContextoDaEscrita {
  organizationId: string;
  leadId: string;
  contactId: string;
  /** Texto livre, já validado pelo chamador (teto 40). Ausente = sem papel. */
  papel?: string | null;
  requestId: string;
  /** Quem responde pela escrita — usuário da sessão/token, nunca o agente. */
  actorUserId: string | null;
  actorApiTokenId: string | null;
  revisado?: { id: string; papel: string | null } | null;
}

interface LinhaDeContato {
  id: string;
  organization_id: string;
  name: string | null;
  display_name: string | null;
  is_merged_into: string | null;
  is_anonymized: boolean;
  phone_number?: string | null;
}

/**
 * `metadata.papel` é texto livre, com teto de 40 (o mesmo da rota); aqui só
 * lemos o que veio.
 */
function papelDo(metadata: unknown): string | null {
  const bruto = (metadata as { papel?: unknown } | null | undefined)?.papel;
  return typeof bruto === "string" && bruto.trim() !== "" ? bruto.trim() : null;
}

/**
 * O NEGÓCIO DO CALLER — a organização da linha prova o acesso, nunca o body.
 *
 * Devolve resultado em vez de exceção: quem chama precisa distinguir "não
 * existe/não é seu" (404) de "o banco falhou" (500), e um `throw` obrigaria
 * cada escritor a repetir o mesmo try/catch.
 */
type NegocioDoCaller =
  | { ok: true; lead: { id: string; organization_id: string; contact_id: string | null } | null }
  | { ok: false; message: string };

async function negocioDoCaller(
  supabase: SupabaseClient,
  leadId: string,
  organizationId: string,
): Promise<NegocioDoCaller> {
  const { data, error } = await supabase
    .from("crm_leads")
    .select("id, organization_id, contact_id")
    .eq("id", leadId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (error) return { ok: false, message: error.message };
  return {
    ok: true,
    lead:
      (data as { id: string; organization_id: string; contact_id: string | null } | null) ?? null,
  };
}

/**
 * O LEITOR — as pessoas do negócio, com nome, papel, estado LGPD, telefone e a
 * conversa mais recente.
 *
 * As consultas são as mesmas da rota (e é isso que faz o teste da F2 continuar
 * verde sem tocar em asserção): o lead pela org do caller, os links do negócio
 * na org, os contatos na org, a cadeia de lápides até o vencedor, e as
 * conversas numa consulta só — esta última best-effort, porque falhar nela não
 * derruba a lista de pessoas.
 */
export async function lerContatosRelacionados(
  supabase: SupabaseClient,
  { organizationId, leadId }: ContextoDaLeitura,
): Promise<ContatoRelacionado[]> {
  // O lead vem pela RLS do caller — é ele que prova a org, nunca o body.
  // No ramo do token, o client é admin: filtra explicitamente pela org do token.
  let leadQuery = supabase.from("crm_leads").select("id, organization_id").eq("id", leadId);
  if (organizationId) leadQuery = leadQuery.eq("organization_id", organizationId);
  const { data: lead, error: leadErr } = await leadQuery.maybeSingle();
  if (leadErr) throw new ErroDeContatoRelacionado("banco", leadErr.message);
  if (!lead) throw new ErroDeContatoRelacionado("negocio_nao_encontrado", "Negócio não encontrado.");
  const orgId = (lead as { organization_id: string }).organization_id;

  // Filtro de tenant EXPLÍCITO na tabela (doutrina multi-tenancy da CLAUDE.md),
  // não só RLS: o lead prova a org na linha acima, e o vínculo é da mesma org.
  // A checagem de org dos CONTATOS continua embaixo, porque `target_id` não é FK
  // e nenhuma consulta por id resolve sozinha de quem é o dono da linha.
  const { data: links, error: linksErr } = await supabase
    .from("crm_lead_links")
    .select("target_id, metadata")
    .eq("lead_id", leadId)
    .eq("organization_id", orgId)
    .eq("target_kind", ALVO_DE_CONTATO)
    .eq("link_kind", VINCULO_DE_CONTATO)
    // Ordem explícita: sem ela, a ordem da lista e o papel que vence na
    // deduplicação ficariam por conta da ordem física da tabela.
    .order("created_at", { ascending: true });
  if (linksErr) throw new ErroDeContatoRelacionado("banco", linksErr.message);

  const linhasDeLink = (links ?? []) as unknown as { target_id: string; metadata: unknown }[];
  const alvos = [...new Set(linhasDeLink.map((l) => l.target_id))];
  if (alvos.length === 0) return [];

  const { data: contatos, error: contatosErr } = await supabase
    .from("contacts")
    .select("id, organization_id, name, display_name, is_merged_into, is_anonymized, phone_number")
    .eq("organization_id", orgId)
    .in("id", alvos);
  if (contatosErr) throw new ErroDeContatoRelacionado("banco", contatosErr.message);

  const porId = new Map<string, LinhaDeContato>();
  for (const c of (contatos ?? []) as unknown as LinhaDeContato[]) porId.set(c.id, c);

  // Sobe a cadeia de lápides até o ponteiro parar. 5 voltas de teto: fusão
  // encadeada não deveria existir, mas o laço não pode ser infinito — e se o
  // vencedor não vier do banco (linha inexistente), o `break` abaixo segura.
  for (let volta = 0; volta < 5; volta++) {
    const ponteiros = [
      ...new Set(
        [...porId.values()]
          .map((c) => c.is_merged_into)
          .filter((id): id is string => !!id && !porId.has(id)),
      ),
    ];
    if (ponteiros.length === 0) break;
    const { data: vencedores, error: vencedoresErr } = await supabase
      .from("contacts")
      .select("id, organization_id, name, display_name, is_merged_into, is_anonymized, phone_number")
      .eq("organization_id", orgId)
      .in("id", ponteiros);
    if (vencedoresErr) throw new ErroDeContatoRelacionado("banco", vencedoresErr.message);
    const novos = (vencedores ?? []) as unknown as LinhaDeContato[];
    if (novos.length === 0) break;
    for (const v of novos) porId.set(v.id, v);
  }

  const resultado: ContatoRelacionado[] = [];
  const vistos = new Set<string>();
  for (const link of linhasDeLink) {
    let contato = porId.get(link.target_id) ?? null;
    const seguidos = new Set<string>();
    while (contato?.is_merged_into && !seguidos.has(contato.id)) {
      seguidos.add(contato.id);
      contato = porId.get(contato.is_merged_into) ?? null;
    }
    if (!contato) continue; // alvo apagado e sem vencedor resolvível: sem tela.
    // DEFESA EM PROFUNDIDADE ALÉM DA RLS — `target_id` não é FK. Um link
    // forjado de outra org não passa daqui mesmo que a RLS falhe.
    if (contato.organization_id !== orgId) continue;
    if (vistos.has(contato.id)) continue;
    vistos.add(contato.id);
    const anonimizado = contato.is_anonymized === true;
    resultado.push({
      contact_id: contato.id,
      nome: nomeDoContato(contato),
      papel: papelDo(link.metadata),
      anonimizado,
      // A cascata LGPD já redigiu o número do anonimizado; o leitor não o
      // mostra nem assim, para não depender da redação ter rodado.
      ...(!anonimizado && contato.phone_number ? { telefone: contato.phone_number } : {}),
    });
  }

  // A CONVERSA de cada pessoa, a mais recente (mesma ordem do quadro, rota
  // `pipelines/[id]/board`). Uma consulta para a lista inteira, com o filtro de
  // organização explícito. Falhar aqui não derruba a lista: as pessoas e os
  // números continuam sendo a resposta, só sem o atalho — e o motivo vai para o
  // log, não some.
  if (resultado.length > 0) {
    const { data: conversas, error: conversasErr } = await supabase
      .from("conversations")
      .select("id, contact_id, last_message_at")
      .eq("organization_id", orgId)
      .in(
        "contact_id",
        resultado.map((p) => p.contact_id),
      )
      .order("last_message_at", { ascending: false, nullsFirst: false });
    if (conversasErr) {
      logger.warn("contatos-relacionados: conversas não lidas", {
        error: conversasErr.message,
      });
    } else {
      const conversaDe = new Map<string, string>();
      for (const c of (conversas ?? []) as unknown as { id: string; contact_id: string }[]) {
        if (!conversaDe.has(c.contact_id)) conversaDe.set(c.contact_id, c.id);
      }
      for (const pessoa of resultado) {
        const conversa = conversaDe.get(pessoa.contact_id);
        if (conversa) pessoa.conversa_id = conversa;
      }
    }
  }

  return resultado;
}

/**
 * LIGA um contato ao negócio, com papel.
 *
 * O principal não entra: ele já é a pessoa do card e do cabeçalho do dossiê;
 * deixá-lo aqui o exibiria duas vezes na mesma tela. O contato é conferido na
 * ORGANIZAÇÃO (defesa 1, do lado da escrita) e o vínculo é UPSERT no índice
 * único `uniq_crm_lead_links_lead_target_link`: o segundo POST do mesmo contato
 * é "dar papel", não uma segunda linha. A corrida que ainda estourar o índice
 * vira `conflito` — nunca um 500 cru, que faria o agente achar que a ferramenta
 * quebrou.
 */
export async function ligarContatoAoNegocio(
  supabase: SupabaseClient,
  {
    organizationId,
    leadId,
    contactId,
    papel,
    revisado,
    requestId,
    actorUserId,
    actorApiTokenId,
  }: ContextoDaEscrita,
): Promise<ResultadoDoVinculo> {
  const busca = await negocioDoCaller(supabase, leadId, organizationId);
  if (!busca.ok) return { ok: false, codigo: "banco", mensagem: busca.message };
  const lead = busca.lead;
  if (!lead) {
    return { ok: false, codigo: "negocio_nao_encontrado", mensagem: "Negócio não encontrado." };
  }

  // O PRINCIPAL NÃO É PARTICIPANTE (defesa de produto, não de tenant).
  if (lead.contact_id === contactId) {
    return {
      ok: false,
      codigo: "contato_e_o_principal",
      mensagem: "Este contato já é o contato principal do negócio.",
    };
  }

  // DEFESA EM PROFUNDIDADE ALÉM DA RLS, do lado da ESCRITA. `target_id` não é
  // FK para `contacts`: o id sozinho não diz de quem é a linha. A RLS do
  // `crm_lead_links` só confere a organização do NEGÓCIO (a do caller), então
  // sem esta consulta um vínculo com o id de um contato de OUTRA organização
  // GRAVARIA — e a sujeira ficaria no banco, invisível para quem a criou.
  const { data: contato, error: contatoErr } = await supabase
    .from("contacts")
    .select("id, organization_id")
    .eq("id", contactId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  if (contatoErr) return { ok: false, codigo: "banco", mensagem: contatoErr.message };
  if (!contato) {
    return { ok: false, codigo: "contato_nao_encontrado", mensagem: "Contato não encontrado." };
  }

  const registro = {
      organization_id: organizationId,
      lead_id: leadId,
      target_kind: ALVO_DE_CONTATO,
      target_id: contactId,
      link_kind: VINCULO_DE_CONTATO,
      // `metadata` é NOT NULL com default `{}`: papel em branco é objeto vazio,
      // nunca null.
      metadata: papel ? { papel } : {},
      // Quem deu o papel — o último a escrever, que é quem responde por ele.
      created_by_user_id: actorUserId,
    };
  const links = supabase.from("crm_lead_links");
  const gravar = async () => {
    if (revisado === undefined) return links.upsert(registro, { onConflict: "lead_id,target_kind,target_id,link_kind" });
    if (!revisado) return links.insert(registro);
    const alterar = links.update({metadata: registro.metadata, created_by_user_id: actorUserId})
      .eq("organization_id",organizationId).eq("id",revisado.id).eq("lead_id",leadId)
      .eq("target_kind",ALVO_DE_CONTATO).eq("link_kind",VINCULO_DE_CONTATO).eq("target_id",contactId);
    if(revisado.papel === null) alterar.is("metadata->>papel",null);
    else alterar.eq("metadata->>papel",revisado.papel);
    const {data,error} = await alterar.select("id");
    return {error: error ?? (data?.length ? null : {code:"23505",message:"Vínculo alterado."})};
  };
  const { error: upsertErr } = await gravar();
  if (upsertErr) {
    // 23505 = unique_violation: a corrida que o upsert não conseguiu resolver.
    // Conflito é resposta honesta; 500 faria o chamador achar que a ferramenta
    // quebrou (e repetir a chamada à toa).
    const conflito = (upsertErr as { code?: string }).code === "23505";
    return {
      ok: false,
      codigo: conflito ? "conflito" : "banco",
      mensagem: conflito
        ? "Este contato já está vinculado ao negócio."
        : upsertErr.message,
    };
  }

  // O papel é texto livre: a trilha guarda só SE havia papel, nunca o texto.
  await audit({
    action: "lead.participant_added",
    actorUserId,
    actorApiTokenId,
    organizationId,
    resourceType: "crm_lead",
    resourceId: leadId,
    requestId,
    metadata: { contact_id: contactId, com_papel: !!papel },
  });

  return { ok: true, contact_id: contactId, papel: papel || null, removido: false };
}

/**
 * DESLIGA o vínculo do negócio.
 *
 * O filtro de organização é EXPLÍCITO: apaga o vínculo do negócio que o caller
 * provou — nunca "todo vínculo com este contato". DELETE de vínculo que não
 * existe não é mutação: não audita, e a resposta não afirma uma remoção que não
 * houve.
 */
export async function desligarContatoDoNegocio(
  supabase: SupabaseClient,
  { organizationId, leadId, contactId, requestId, actorUserId, actorApiTokenId, revisado }: ContextoDaEscrita,
): Promise<ResultadoDoVinculo> {
  const busca = await negocioDoCaller(supabase, leadId, organizationId);
  if (!busca.ok) return { ok: false, codigo: "banco", mensagem: busca.message };
  if (!busca.lead) {
    return { ok: false, codigo: "negocio_nao_encontrado", mensagem: "Negócio não encontrado." };
  }

  const remover = supabase
    .from("crm_lead_links")
    .delete()
    .eq("lead_id", leadId)
    .eq("organization_id", organizationId)
    .eq("target_kind", ALVO_DE_CONTATO)
    .eq("link_kind", VINCULO_DE_CONTATO)
    .eq("target_id", contactId);
  if(revisado) {
    remover.eq("id",revisado.id);
    if(revisado.papel === null) remover.is("metadata->>papel",null);
    else remover.eq("metadata->>papel",revisado.papel);
  }
  const { data: apagadas, error: delErr } = await remover.select("target_id");
  if (delErr) return { ok: false, codigo: "banco", mensagem: delErr.message };

  const removido = (apagadas ?? []).length > 0;
  if (removido) {
    await audit({
      action: "lead.participant_removed",
      actorUserId,
      actorApiTokenId,
      organizationId,
      resourceType: "crm_lead",
      resourceId: leadId,
      requestId,
      metadata: { contact_id: contactId },
    });
  }

  return { ok: true, contact_id: contactId, papel: null, removido };
}
