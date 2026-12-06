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
 * `limparRotulo` existe porque o texto sai por WhatsApp: quebra de linha em
 * `name` (colado de planilha) partiria a mensagem em duas e o limite de 4000
 * caracteres do canal é o teto que ninguém quer descobrir no envio. Também
 * recusa rótulo que é só pontuação — vazio disfarçado.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

export type TipoDeConfirmacao = "accepted" | "unavailable" | "malformed";

/** O mínimo para a pessoa reconhecer o caso sem abrir a tela. */
export type ContextoDaConfirmacao = {
  cliente: string | null;
  assunto: string | null;
};

export const CONTEXTO_VAZIO: ContextoDaConfirmacao = { cliente: null, assunto: null };

/** Cabe numa linha de WhatsApp sem virar parágrafo — nome de gente, não resumo. */
const LIMITE_DO_ROTULO = 48;

/**
 * Um rótulo pronto para entrar na frase: uma linha só, sem controle, sem
 * pontuação solta, e curto o bastante para não empurrar a frase para fora da
 * tela. `null` quando não sobra nada apresentável.
 */
export function limparRotulo(bruto: string | null | undefined): string | null {
  if (!bruto) return null;
  const umaLinha = bruto
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (umaLinha === "" || !/[\p{L}\p{N}]/u.test(umaLinha)) return null;
  if (umaLinha.length <= LIMITE_DO_ROTULO) return umaLinha;
  const corte = umaLinha.slice(0, LIMITE_DO_ROTULO);
  const ultimoEspaco = corte.lastIndexOf(" ");
  const base = (ultimoEspaco > LIMITE_DO_ROTULO / 2 ? corte.slice(0, ultimoEspaco) : corte).trimEnd();
  return `${base}…`;
}

const DECISAO = {
  clienteEAssunto: "Orientação registrada no caso de {cliente} — {assunto}. A IA continuará o atendimento.",
  soCliente: "Orientação registrada no caso de {cliente}. A IA continuará o atendimento.",
  soAssunto: "Orientação registrada no caso — {assunto}. A IA continuará o atendimento.",
} as const;

const PERGUNTA = {
  clienteEAssunto: "Pedido de informação registrado no caso de {cliente} — {assunto}. A IA vai perguntar ao cliente.",
  soCliente: "Pedido de informação registrado no caso de {cliente}. A IA vai perguntar ao cliente.",
  soAssunto: "Pedido de informação registrado no caso — {assunto}. A IA vai perguntar ao cliente.",
} as const;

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

  const cliente = limparRotulo(entrada.contexto?.cliente);
  const assunto = limparRotulo(entrada.contexto?.assunto);
  // Sem nada reconhecível, a frase de antes — a mesma que a equipe já conhece.
  if (!cliente && !assunto) {
    return traduzir("Recebido. A IA vai seguir com o cliente.", idioma);
  }

  const familia = entrada.pergunta ? PERGUNTA : DECISAO;
  const chave = cliente && assunto
    ? familia.clienteEAssunto
    : cliente
      ? familia.soCliente
      : familia.soAssunto;
  return traduzir(chave, idioma)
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
      .select("title, lead:crm_leads(title, contact_id)")
      .eq("organization_id", entrada.organizationId)
      .eq("id", entrada.caseId)
      .maybeSingle();
    if (error || !data) return CONTEXTO_VAZIO;
    const linha = data as {
      title?: string | null;
      lead?: { title?: string | null; contact_id?: string | null } | null;
    } | null;
    const assunto = limparRotulo(linha?.lead?.title) ?? limparRotulo(linha?.title);
    const contactId = linha?.lead?.contact_id ?? null;
    if (!contactId) return { cliente: null, assunto };
    const contato = await admin
      .from("contacts")
      .select("name, display_name")
      .eq("organization_id", entrada.organizationId)
      .eq("id", contactId)
      .maybeSingle();
    const cliente = limparRotulo(nomeDoContato((contato.data ?? null) as never));
    return { cliente, assunto };
  } catch {
    return CONTEXTO_VAZIO;
  }
}
