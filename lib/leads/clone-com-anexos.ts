/**
 * A CRIAÇÃO DO CARD NO OUTRO FUNIL — com os anexos (#4544).
 *
 * Trocar de funil são DUAS operações no produto: criar a linha nova em
 * `crm_leads` (via `createLeadHandler`, a mesma porta de toda criação) e copiar
 * o que estava pendurado no card de origem. Até aqui os três chamadores faziam
 * só a primeira — o `/clone` da tela, a continuação do `lead.won` e a
 * transferência do `lead.tag_added` — e cada um tinha a sua própria cópia do
 * `createLeadHandler(...montaPayloadDoClone(...))`.
 *
 * Três cópias da mesma chamada é como o defeito volta na próxima: quem
 * acrescentar um quarto caminho de troca de funil não vai lembrar do anexo.
 * Esta função é o passo único: cria o clone e copia os anexos na ORDEM certa —
 * o anexo precisa do id do card novo, que só existe depois do INSERT.
 *
 * ── O CARD NASCE COM OS ANEXOS, OU NÃO NASCE (#4544, fatia 3) ───────────────
 *
 * Copiar DEPOIS do INSERT deixava um estado intermediário visível: o card
 * existia, o Storage recusava um arquivo e o pós-venda abria o card sem o
 * voucher — a queixa da issue, só que mais discreta. Por isso, no caminho da
 * automação, o id do card é gerado ANTES, os objetos são copiados para o
 * caminho dele e a linha do negócio e as linhas dos anexos entram na MESMA
 * transação (`fn_criar_lead_com_anexos`). Falha em qualquer arquivo aborta
 * antes do INSERT: a automação registra a causa e a próxima execução tenta de
 * novo, com o card inteiro.
 *
 * A rota `/clone` continua com o INSERT e a cópia em passos separados: a
 * transação dela é a do `fn_levar_negocio_para_funil`, que também ENCERRA o
 * card de origem, e o Storage não participa dela. O caminho de reparação
 * (`reporAnexosNaCopiaExistente`) repõe o que faltou em card já existente.
 */
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createLeadHandler, type PersistirCriacaoDeLead } from "@/app/api/v1/leads/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";

import {
  copiarAnexosDoClone,
  copiarObjetoPeloAdmin,
  prepararAnexosDoClone,
  type CopiarObjetoDoStorage,
  type LinhaDeAnexoDoClone,
  type ResultadoDaCopiaDeAnexos,
} from "./anexos-do-clone";
import { montaPayloadDoClone, type EtapaDoFunil, type OrigemParaClonar } from "./clonar-para-funil";

export interface CloneComAnexos {
  clone: Record<string, unknown>;
  anexos: { copiados: number; falhas: number };
  /**
   * `true` quando a cópia aberta deste negócio já existia no funil e foi
   * devolvida no lugar de uma segunda (#5281). Os anexos dela NÃO são tocados
   * aqui (a contagem vem zerada): quem chama repõe com
   * `reporAnexosNaCopiaExistente`, que respeita o dono, e descreve o recibo como
   * "já existia", não como "criado".
   */
  reaproveitada: boolean;
}

/**
 * Os arquivos do card de origem não puderam ir junto. Quem cria o card NÃO
 * segue: card sem os documentos é o defeito da #4544, e a automação prefere
 * falhar a entregar o pós-venda sem o voucher.
 */
export class AnexosNaoCopiaram extends Error {
  constructor(
    readonly falhas: number,
    readonly motivo: string,
  ) {
    super(motivo);
  }
}

/**
 * A cópia aberta deste negócio no funil — a MESMA busca de
 * `fn_levar_negocio_para_funil` (a regra que o índice único
 * `crm_leads_clone_aberto_no_funil_uidx` faz valer no banco, #5281).
 */
async function copiaAbertaNoFunil(
  db: SupabaseClient,
  organizationId: string,
  pipelineId: string,
  origemId: string,
): Promise<Record<string, unknown> | null> {
  const { data, error } = await db
    .from("crm_leads")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("pipeline_id", pipelineId)
    .eq("status", "open")
    .eq("source_metadata->clonado_de->>lead_id", origemId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return (data as Record<string, unknown> | null) ?? null;
}

/**
 * Repõe os anexos num card de destino que ESTA execução não criou — só quando o
 * dono é o mesmo da origem (#4544). Quem vê um negócio é decidido pelo
 * `owner_user_id`; com o mesmo dono, a cópia pelo cliente de serviço não
 * entrega documento a ninguém novo. Dono diferente devolve `null`.
 */
export async function reporAnexosNaCopiaExistente(
  db: SupabaseClient,
  organizationId: string,
  origem: { id: string; owner_user_id?: string | null },
  copia: Record<string, unknown>,
  copiarObjeto?: CopiarObjetoDoStorage,
): Promise<ResultadoDaCopiaDeAnexos | null> {
  const donoDaCopia = (copia.owner_user_id as string | null | undefined) ?? null;
  if (donoDaCopia !== (origem.owner_user_id ?? null)) return null;
  return copiarAnexosDoClone(
    db,
    { organizationId, origemLeadId: origem.id, destinoLeadId: String(copia.id ?? "") },
    copiarObjeto,
  );
}

/** A recusa do índice único, levada para fora do `createLeadHandler` antes de ele virar 500. */
class CopiaAbertaJaExiste extends Error {
  constructor(readonly copia: Record<string, unknown>) {
    super("copia_aberta_ja_existe");
  }
}

export interface OpcoesDoClone {
  /**
   * Ajustes no payload do clone DEPOIS do `montaPayloadDoClone` — hoje só o
   * `lead.won`, que anula `retomado_de_lead_id` (a continuação do pós-venda não
   * é uma nova TENTATIVA do mesmo negócio).
   */
  ajustes?: Record<string, unknown>;
  /**
   * A transação de quem chama. A rota `/clone` passa a dela — a mesma que
   * encerra o card de origem —, e por isso os anexos são copiados DEPOIS do
   * INSERT nesse caminho: o Storage não participa de transação de banco.
   */
  persistir?: PersistirCriacaoDeLead;
  /** Injetado no teste; em produção a cópia é sempre pelo cliente de serviço. */
  copiarObjeto?: CopiarObjetoDoStorage;
}

/**
 * O INSERT do card COM os anexos, numa transação só.
 *
 * `fn_criar_lead_com_anexos` recebe a linha que o `createLeadHandler` preparou
 * (mais o id gerado antes, porque o caminho do objeto carrega o `lead_id`) e a
 * lista de anexos já copiados no bucket; a recusa de qualquer linha de anexo
 * (check do caminho, FK, índice único) desfaz o card. `23505` continua sendo a
 * corrida de outra execução: a cópia aberta é buscada e devolvida, como no
 * caminho de sempre.
 */
function persistirComOsAnexos(
  db: SupabaseClient,
  ctx: HandlerCtx,
  etapa: EtapaDoFunil,
  origemId: string,
  idDoClone: string,
  anexos: LinhaDeAnexoDoClone[],
): PersistirCriacaoDeLead {
  return async (linha) => {
    const resultado = await db.rpc("fn_criar_lead_com_anexos", {
      p_org: ctx.organization_id,
      p_linha: { ...linha, id: idDoClone },
      p_anexos: anexos,
    });
    if (resultado.error?.code === "23505") {
      const copia = await copiaAbertaNoFunil(db, ctx.organization_id, etapa.pipeline_id, origemId);
      if (copia) throw new CopiaAbertaJaExiste(copia);
    }
    return {
      data: (resultado.data as Record<string, unknown> | null) ?? null,
      error: resultado.error,
    };
  };
}

export async function criarCloneNoFunil(
  db: SupabaseClient,
  ctx: HandlerCtx,
  origem: OrigemParaClonar,
  etapa: EtapaDoFunil,
  opcoes: OpcoesDoClone = {},
): Promise<CloneComAnexos> {
  const payload = { ...montaPayloadDoClone(origem, etapa), ...(opcoes.ajustes ?? {}) };
  const copiarObjeto = opcoes.copiarObjeto ?? copiarObjetoPeloAdmin();

  // ── A ROTA: a transação é a de quem chamou (`fn_levar_negocio_para_funil`) ──
  //
  // A cópia acontece depois do INSERT porque o id do card só chega no retorno
  // do RPC, e a transação dele já fechou. O que faltar é reposto na próxima
  // execução por `reporAnexosNaCopiaExistente` — o índice único parcial impede
  // que a repetição duplique.
  if (opcoes.persistir) {
    let clone: Record<string, unknown>;
    try {
      clone = await createLeadHandler(db, ctx, payload, { persistir: opcoes.persistir });
    } catch (erro) {
      if (!(erro instanceof CopiaAbertaJaExiste)) throw erro;
      return { clone: erro.copia, anexos: { copiados: 0, falhas: 0 }, reaproveitada: true };
    }
    const anexos = await copiarAnexosDoClone(
      db,
      {
        organizationId: ctx.organization_id,
        origemLeadId: origem.id,
        destinoLeadId: String(clone.id),
      },
      copiarObjeto,
    );
    return { clone, anexos, reaproveitada: false };
  }

  // ── A AUTOMAÇÃO: card e anexos na MESMA transação ────────────────────────
  //
  // Sem `persistir` de quem chamou, quem decide "uma cópia aberta por origem e
  // destino" é o índice único; o `23505` dele vira a cópia existente, nunca um
  // erro nem uma segunda.
  //
  // O id nasce aqui porque o caminho do objeto no bucket carrega o `lead_id`:
  // copiar depois do INSERT seria a janela em que o card existe sem os anexos.
  const idDoClone = randomUUID();
  const preparo = await prepararAnexosDoClone(
    db,
    { organizationId: ctx.organization_id, origemLeadId: origem.id, destinoLeadId: idDoClone },
    copiarObjeto,
  );
  // Leitura da origem que falhou não é "card sem anexo": é recusa. Seguir
  // criaria exatamente o card vazio que a issue relata.
  if (preparo.erroDeLeitura) {
    throw new AnexosNaoCopiaram(0, preparo.erroDeLeitura);
  }
  if (preparo.falhas > 0) {
    throw new AnexosNaoCopiaram(preparo.falhas, "arquivo não copiado no Storage");
  }

  let clone: Record<string, unknown>;
  try {
    clone = await createLeadHandler(db, ctx, payload, {
      persistir: persistirComOsAnexos(db, ctx, etapa, origem.id, idDoClone, preparo.linhas),
    });
  } catch (erro) {
    if (!(erro instanceof CopiaAbertaJaExiste)) throw erro;
    return { clone: erro.copia, anexos: { copiados: 0, falhas: 0 }, reaproveitada: true };
  }

  return {
    clone,
    // Todo anexo lido da origem foi copiado: a transação não aceita meia lista.
    anexos: { copiados: preparo.copiados, falhas: 0 },
    reaproveitada: false,
  };
}
