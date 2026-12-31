/**
 * A CONFIRMAÇÃO DO COMANDO DIZ DE QUE CASO ESTÁ FALANDO (issue #5511, item 3).
 *
 * ─── O defeito que este arquivo fecha ───────────────────────────────────────
 *
 * A resposta sai de um número interno que atende VÁRIOS casos ao mesmo tempo.
 * Até aqui, a confirmação era uma frase fixa — "Recebido. A IA vai seguir com o
 * cliente." — igual para todo mundo: quem respondeu de um celular, no meio de
 * duas conversas e três casos, não tinha como saber QUAL orientação o CRM
 * acabara de registrar. A conferência só era possível voltando para a tela.
 *
 * A frase nova nomeia o contexto MÍNIMO para reconhecer o caso: o cliente (pelo
 * nome de gente, nunca por identificador técnico) e o assunto (o título do
 * negócio; o título do caso quando não há negócio). Nada de resumo, nada de
 * copiar conversa — é uma confirmação de recebimento, não um relatório.
 *
 * ─── O QUE `accepted` QUER DIZER, e o que a frase NÃO pode prometer ─────────
 *
 * `accepted` é o retorno da RPC: a ORIENTAÇÃO foi registrada. Não é prova de
 * que a resposta chegou ao cliente — quem entrega é a retomada da IA, depois,
 * e ela pode falhar. Por isso a frase diz "A IA continuará o atendimento", no
 * futuro, e não "o cliente foi avisado". Em PERGUNTAR, o texto correspondente
 * — "A IA vai perguntar ao cliente" — também descreve o que vai acontecer.
 *
 * ─── DEGRADAÇÃO, SEMPRE ────────────────────────────────────────────────────
 *
 * Contexto é enfeite útil, nunca pré-requisito: leitura que falha (PostgREST
 * fora do ar, schema velho, embed que a versão não conhece) ou rótulo que não
 * passa na limpeza devolvem `null` e a confirmação volta à frase genérica. Uma
 * confirmação feia é melhor do que confirmação nenhuma — o pacing já pode ter
 * consumido a vez, e reenviar não é opção.
 *
 * Cliente e assunto passam pela MESMA limpeza do aviso de caso
 * (`sanitizarTextoDoLead`, com o primeiro nome por `primeiroNome`): os dois
 * textos que saem do caso para o WhatsApp seguem uma régua só. O teto aqui é
 * mais curto — uma confirmação cabe numa linha.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { nomeDoContato, type ContatoNomeavel } from "@/lib/contacts/rotulo-do-contato";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

import { sanitizarTextoDoLead } from "./sanitizar-texto-do-lead";
import { primeiroNome } from "./texto-do-aviso";

export type TipoDeConfirmacao = "accepted" | "unavailable" | "malformed";

/** O mínimo para a pessoa reconhecer o caso sem abrir a tela. */
export type ContextoDaConfirmacao = {
  cliente: string | null;
  assunto: string | null;
};

export const CONTEXTO_VAZIO: ContextoDaConfirmacao = { cliente: null, assunto: null };

/** Cabe numa linha de WhatsApp sem virar parágrafo — nome de gente, não resumo. */
const LIMITE_DO_ROTULO = 48;

/** O rótulo que entra na frase, pela régua do aviso. `null` quando nada sobra. */
function rotulo(bruto: string | null | undefined): string | null {
  return sanitizarTextoDoLead(bruto, LIMITE_DO_ROTULO);
}

/**
 * A frase que vai no WhatsApp. Pura de propósito: quem testa a redação não
 * precisa de banco, transporte nem pacing.
 *
 * `pergunta` separa "orientação registrada" de "pedido de informação": são
 * ações diferentes da IA, e a pessoa que respondeu precisa saber qual delas
 * ficou registrada.
 */
export function fraseDaConfirmacao(entrada: {
  tipo: TipoDeConfirmacao;
  pergunta?: boolean;
  idioma: Idioma;
  contexto?: ContextoDaConfirmacao | null;
}): string {
  const { tipo, idioma } = entrada;
  if (tipo === "unavailable") {
    return traduzir("Não consegui: esse caso já foi respondido ou não existe.", idioma);
  }
  if (tipo === "malformed") {
    return traduzir("Formato: RESPONDER <id> <orientação> ou PERGUNTAR <id> <pergunta>.", idioma);
  }

  const cliente = rotulo(entrada.contexto?.cliente);
  const assunto = rotulo(entrada.contexto?.assunto);
  // Sem nada reconhecível, a frase de antes — a mesma que a equipe já conhece.
  if (!cliente && !assunto) {
    return traduzir("Recebido. A IA vai seguir com o cliente.", idioma);
  }

  // Um literal por ramo: o guarda de i18n só enxerga chave escrita na chamada.
  const frase = entrada.pergunta
    ? cliente && assunto
      ? traduzir("Pedido de informação registrado no caso de {cliente} — {assunto}. A IA vai perguntar ao cliente.", idioma)
      : cliente
        ? traduzir("Pedido de informação registrado no caso de {cliente}. A IA vai perguntar ao cliente.", idioma)
        : traduzir("Pedido de informação registrado no caso — {assunto}. A IA vai perguntar ao cliente.", idioma)
    : cliente && assunto
      ? traduzir("Orientação registrada no caso de {cliente} — {assunto}. A IA continuará o atendimento.", idioma)
      : cliente
        ? traduzir("Orientação registrada no caso de {cliente}. A IA continuará o atendimento.", idioma)
        : traduzir("Orientação registrada no caso — {assunto}. A IA continuará o atendimento.", idioma);
  return frase
    .replace("{cliente}", () => cliente ?? "")
    .replace("{assunto}", () => assunto ?? "");
}

/**
 * O contexto do caso para a confirmação. Duas leituras pequenas, só depois da
 * RPC aceitar, e nenhuma delas pode atrapalhar a confirmação: qualquer erro
 * devolve `CONTEXTO_VAZIO` e a frase genérica assume.
 *
 * `lead:crm_leads(...)` traz o negócio (assunto preferido) e o contato dono;
 * o nome vem de `contacts` pela mesma regra da tela (`nomeDoContato`), que
 * recusa `@lid`, "Contato 5511…" e outros resíduos técnicos.
 */
export async function lerContextoDoCaso(
  admin: SupabaseClient,
  entrada: { organizationId: string; caseId: string },
): Promise<ContextoDaConfirmacao> {
  try {
    const { data, error } = await admin
      .from("agent_cases")
      .select("title, source, lead:crm_leads(title, contact_id)")
      .eq("organization_id", entrada.organizationId)
      .eq("id", entrada.caseId)
      .maybeSingle();
    if (error || !data) return CONTEXTO_VAZIO;
    const linha = data as {
      title?: string | null;
      source?: string | null;
      lead?: { title?: string | null; contact_id?: string | null } | null;
    } | null;
    // O título do caso de fail-safe é fixo e genérico — o aviso também o ignora.
    const tituloDoCaso = linha?.source === "guardrail_autofallback" ? null : linha?.title;
    const assunto = rotulo(linha?.lead?.title) ?? rotulo(tituloDoCaso);
    const contactId = linha?.lead?.contact_id ?? null;
    if (!contactId) return { cliente: null, assunto };
    const contato = await admin
      .from("contacts")
      .select("name, display_name")
      .eq("organization_id", entrada.organizationId)
      .eq("id", contactId)
      .maybeSingle();
    const cliente = rotulo(primeiroNome(nomeDoContato((contato.data ?? null) as ContatoNomeavel | null)));
    return { cliente, assunto };
  } catch {
    return CONTEXTO_VAZIO;
  }
}
