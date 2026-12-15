/**
 * OS ANEXOS VÃO JUNTO QUANDO O CARD TROCA DE FUNIL (#4544).
 *
 * O clone de um negócio para outro funil cria uma LINHA NOVA em `crm_leads`, e
 * o anexo mora em `crm_lead_attachments.lead_id`. Quem move o card DENTRO do
 * funil não perde nada: o `lead_id` continua o mesmo. Quem clona — o `/clone`
 * da tela, a ação `create_or_move_lead` da automação (tanto o `lead.won` que
 * cria a continuação quanto o `lead.tag_added` que transfere) — gravava o card
 * novo e parava ali: as linhas do anexo continuavam apontando para a origem,
 * porque ninguém as reinseria com o `lead_id` do destino nem copiava o objeto
 * do Storage.
 *
 * Medido na `main`: nenhum dos três caminhos fazia o INSERT em
 * `crm_lead_attachments`, e nenhum tocava o bucket. A diferença em relação ao
 * caminho manual é de TABELA (a linha do anexo) e de ORDEM (só depois que o
 * card novo existe e tem id) — não é de campo.
 *
 * ── Copiar, e não referenciar ────────────────────────────────────────────────
 *
 * A issue deixa a escolha aberta. Copiar é o que fecha o defeito sem criar uma
 * segunda régua de autorização: referenciar exigiria que a leitura do anexo
 * consultasse a visibilidade do card de ORIGEM em toda rota (lista, mídia,
 * cascata de LGPD, expurgo de mídia), e uma dessas rotas esquecida vira
 * vazamento entre negócios. O custo é o arquivo duplicado no Storage — que o
 * passo 2b de `fn_enfileirar_midia_vencida` já sabe recolher quando a linha
 * some, porque a cópia tem linha própria, sob o `lead_id` do destino.
 *
 * O `storage_path` do anexo é PRESO ao negócio pelo check do banco
 * (`{org}/leads/{lead}/{campo}/arquivo`, baseline.sql): uma linha copiada com o
 * caminho antigo seria recusada. Por isso o id e o caminho são NOVOS — o
 * arquivo é copiado, não apontado.
 *
 * ── Preparar, e só então gravar (#4544, fatia 3) ────────────────────────────
 *
 * O objeto do Storage não participa de transação de banco, então a preparação
 * (ler a origem, copiar o arquivo para o caminho do destino) é SEPARADA da
 * gravação. É isso que deixa o card nascer com os anexos numa transação só:
 * quem cria o card copia primeiro e, se qualquer arquivo falhar, NÃO escreve
 * nada — em vez de criar o card e deixá-lo sem o voucher, que é o defeito da
 * issue com outra roupa. `copiarAnexosDoClone` continua sendo a composição das
 * duas etapas, para o caminho de REPOSIÇÃO (o card já existe).
 *
 * ── Falhar baixo, mas não em silêncio ───────────────────────────────────────
 *
 * Na reposição, nenhum erro derruba a troca de funil: o card já nasceu, e um
 * anexo que não copiou é um problema visível (o card de origem continua lá, com
 * o arquivo). Cada falha é contada no retorno e registrada no log, nunca
 * engolida em silêncio. Na CRIAÇÃO, a falha é do chamador: ele aborta antes do
 * INSERT e a automação registra a causa na aba Atividade.
 */
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

/** O bucket dos anexos de campo do negócio (`crm_lead_attachments`). */
const BUCKET = "internal-media";

/** A linha da origem, como esta cópia precisa dela. */
interface AnexoDaOrigem {
  id: string;
  field_key: string;
  file_name: string;
  file_size: number | string;
  mime_type: string;
  storage_path: string;
  created_by: string | null;
}

/**
 * A linha que nasce no destino, sem o `lead_id`/`organization_id`: quem grava
 * (`fn_criar_lead_com_anexos` numa transação, ou o INSERT da reposição) é que
 * os preenche. O caminho já é o do card novo.
 */
export interface LinhaDeAnexoDoClone {
  field_key: string;
  file_name: string;
  file_size: number;
  mime_type: string;
  storage_path: string;
  created_by: string | null;
  /** A linha de origem que esta reproduz — a chave da idempotência (#4544). */
  clonado_do_attachment_id: string;
}

export interface ResultadoDaCopiaDeAnexos {
  /** Linhas gravadas no card de destino. */
  copiados: number;
  /**
   * Arquivos que ficaram para trás (leitura, cópia no Storage ou INSERT). O
   * card de origem continua com eles, e o operador vê o anexo faltando — o que
   * não pode acontecer é o número mentir.
   */
  falhas: number;
  /** Anexos que JÁ estavam no card novo — a repetição não os duplica. */
  jaEstavam: number;
}

/** O que a preparação devolve: as linhas prontas e o que ficou para trás. */
export interface PreparoDosAnexosDoClone {
  /** Linhas dos arquivos que JÁ estão no bucket, no caminho do card novo. */
  linhas: LinhaDeAnexoDoClone[];
  /** Mesma contagem de `ResultadoDaCopiaDeAnexos`, para o recibo de quem chama. */
  copiados: number;
  falhas: number;
  jaEstavam: number;
  /**
   * A leitura da origem falhou. Não é "não há anexo": quem cria o card precisa
   * abortar, porque seguir daqui criaria o card sem os documentos.
   */
  erroDeLeitura: string | null;
}

export interface ArgsDaCopiaDeAnexos {
  organizationId: string;
  origemLeadId: string;
  destinoLeadId: string;
}

/**
 * A cópia do objeto no Storage. Injetável porque o teste mede o caminho de
 * destino sem falar com o bucket — e porque quem chama não deve escolher o
 * cliente: o bucket não tem policy para `authenticated` (baseline.sql), então a
 * cópia é SEMPRE por `service_role`, como o upload da rota de anexos.
 */
export type CopiarObjetoDoStorage = (
  de: string,
  para: string,
) => Promise<{ error: { message: string } | null }>;

function copiarPeloAdmin(): CopiarObjetoDoStorage {
  return (de, para) => createAdminClient().storage.from(BUCKET).copy(de, para);
}

/**
 * O caminho de cópia usado em produção. Exportado porque `criarCloneNoFunil`
 * (o passo único dos três caminhos de troca de funil) precisa dele quando
 * ninguém injeta outro — e o teste injeta o seu para não falar com o bucket.
 */
export { copiarPeloAdmin as copiarObjetoPeloAdmin };

/** `.../voucher/anx-1.pdf` → `.pdf`; sem extensão, vazio. */
function extensaoDoCaminho(caminho: string): string {
  const nome = caminho.split("/").pop() ?? "";
  const ponto = nome.lastIndexOf(".");
  return ponto > 0 ? nome.slice(ponto) : "";
}

/**
 * Copia os OBJETOS dos anexos da origem para o caminho do card que vai nascer e
 * devolve as linhas prontas para gravar — sem gravar nada.
 *
 * O `destinoLeadId` é o id que o card NOVO vai ter: quem chama o gera antes do
 * INSERT justamente para que o caminho já aponte para o card certo. A cópia é
 * feita pelo cliente de serviço (o bucket não tem policy para `authenticated`),
 * uma por arquivo.
 *
 * Idempotente: um par (card novo, anexo de origem) que já tem linha no destino
 * não copia objeto nem entra na lista. É isso que permite à automação REPETIR a
 * reposição no card que já existe — sem essa garantia, uma falha de Storage na
 * primeira execução deixava o voucher fora do card para sempre: a guarda de
 * continuação responde `ja_existia` e nunca voltava a tentar.
 */
export async function prepararAnexosDoClone(
  db: SupabaseClient,
  args: ArgsDaCopiaDeAnexos,
  copiarObjeto?: CopiarObjetoDoStorage,
): Promise<PreparoDosAnexosDoClone> {
  const { data, error } = await db
    .from("crm_lead_attachments")
    .select("id, field_key, file_name, file_size, mime_type, storage_path, created_by")
    .eq("organization_id", args.organizationId)
    .eq("lead_id", args.origemLeadId);

  if (error) {
    logger.warn("[anexos-do-clone] anexos da origem não lidos; o card nasce sem eles", {
      organizationId: args.organizationId,
      origemLeadId: args.origemLeadId,
      erro: error.message,
    });
    return { linhas: [], copiados: 0, falhas: 0, jaEstavam: 0, erroDeLeitura: error.message };
  }

  const anexos = (data ?? []) as AnexoDaOrigem[];
  if (anexos.length === 0) {
    return { linhas: [], copiados: 0, falhas: 0, jaEstavam: 0, erroDeLeitura: null };
  }

  // O que o card novo JÁ tem de cópia. A falha desta leitura é RECUSA, não
  // "não achei": seguir sem ela copiaria de novo o que já está lá, e o índice
  // único recusaria as linhas — deixando objetos no bucket sem linha que os
  // explique.
  const { data: destino, error: destinoErr } = await db
    .from("crm_lead_attachments")
    .select("clonado_do_attachment_id")
    .eq("organization_id", args.organizationId)
    .eq("lead_id", args.destinoLeadId);

  if (destinoErr) {
    logger.warn("[anexos-do-clone] cópias já feitas neste card não lidas; nada copiado", {
      organizationId: args.organizationId,
      destinoLeadId: args.destinoLeadId,
      erro: destinoErr.message,
    });
    return { linhas: [], copiados: 0, falhas: 0, jaEstavam: 0, erroDeLeitura: destinoErr.message };
  }

  const jaCopiados = new Set(
    ((destino ?? []) as Array<{ clonado_do_attachment_id?: string | null }>)
      .map((linha) => linha.clonado_do_attachment_id)
      .filter((id): id is string => typeof id === "string" && id.length > 0),
  );

  const copiar = copiarObjeto ?? copiarPeloAdmin();
  const linhas: LinhaDeAnexoDoClone[] = [];
  let falhas = 0;
  let jaEstavam = 0;

  for (const anexo of anexos) {
    if (jaCopiados.has(anexo.id)) {
      jaEstavam += 1;
      continue;
    }

    // Id NOVO porque o caminho carrega o id do negócio e o do arquivo: reaproveitar
    // o caminho da origem violaria o check do banco (o lead é outro).
    const novoId = randomUUID();
    const novoCaminho =
      `${args.organizationId}/leads/${args.destinoLeadId}/${anexo.field_key}/` +
      `${novoId}${extensaoDoCaminho(anexo.storage_path)}`;

    try {
      const copia = await copiar(anexo.storage_path, novoCaminho);
      if (copia.error) throw new Error(copia.error.message);
    } catch (erro) {
      falhas += 1;
      logger.warn("[anexos-do-clone] arquivo não copiado no Storage", {
        origemLeadId: args.origemLeadId,
        destinoLeadId: args.destinoLeadId,
        attachmentId: anexo.id,
        erro: erro instanceof Error ? erro.message : String(erro),
      });
      continue;
    }

    linhas.push({
      field_key: anexo.field_key,
      file_name: anexo.file_name,
      file_size: Number(anexo.file_size) || 0,
      mime_type: anexo.mime_type,
      storage_path: novoCaminho,
      // Quem subiu o arquivo na origem continua sendo quem subiu: a cópia não
      // inventa autoria.
      created_by: anexo.created_by,
      clonado_do_attachment_id: anexo.id,
    });
    jaCopiados.add(anexo.id);
  }

  return { linhas, copiados: linhas.length, falhas, jaEstavam, erroDeLeitura: null };
}

/**
 * Copia os anexos do negócio de ORIGEM para o card de destino que JÁ EXISTE.
 *
 * É o caminho da REPOSIÇÃO (`reporAnexosNaCopiaExistente`): o card nasceu numa
 * execução anterior, e o que faltou é recolocado agora. A criação do card tem o
 * seu próprio passo, com as duas etapas na mesma transação
 * (`criarCloneNoFunil` → `fn_criar_lead_com_anexos`).
 *
 * O `db` é quem lê e INSERE a linha — o mesmo cliente de quem pediu a troca.
 * A cópia do arquivo é sempre pelo cliente de serviço.
 *
 * ── IDEMPOTENTE, e por isso REPETÍVEL (#4544) ───────────────────────────────
 *
 * A linha nova carrega `clonado_do_attachment_id`. Um par (card novo, anexo de
 * origem) que já está lá não copia objeto nem grava linha: a segunda execução
 * devolve `jaEstavam`, nunca uma segunda cópia.
 *
 * O índice único parcial `crm_lead_attachments_clonado_unico` (migration 9387)
 * fecha a corrida entre duas execuções simultâneas: a que perder não deixa
 * linha duplicada, e a contagem a trata como "já estava".
 */
export async function copiarAnexosDoClone(
  db: SupabaseClient,
  args: ArgsDaCopiaDeAnexos,
  copiarObjeto?: CopiarObjetoDoStorage,
): Promise<ResultadoDaCopiaDeAnexos> {
  const preparo = await prepararAnexosDoClone(db, args, copiarObjeto);
  if (preparo.erroDeLeitura) {
    return { copiados: 0, falhas: 0, jaEstavam: 0 };
  }

  let copiados = 0;
  let falhas = preparo.falhas;
  let jaEstavam = preparo.jaEstavam;

  for (const linha of preparo.linhas) {
    // Uma LINHA por vez, e não um INSERT em lote: na repetição, as que já
    // entraram são aproveitadas e o `23505` de uma corrida não derruba a
    // gravação das outras.
    const { error: insertErr } = await db.from("crm_lead_attachments").insert({
      organization_id: args.organizationId,
      lead_id: args.destinoLeadId,
      ...linha,
    });

    if (!insertErr) {
      copiados += 1;
      continue;
    }

    // 23505 = o índice único parcial: outra execução gravou este par primeiro.
    // Não é falha — o anexo ESTÁ no card, que é o estado que esta rodada queria.
    if (insertErr.code === "23505") {
      jaEstavam += 1;
      continue;
    }

    // Sem linha, o objeto copiado vira órfão e a varredura de mídia o recolhe
    // (passo 2b de `fn_enfileirar_midia_vencida`). Contado como falha, para o
    // retorno não mentir.
    falhas += 1;
    logger.warn("[anexos-do-clone] linha do anexo não gravada no card novo", {
      origemLeadId: args.origemLeadId,
      destinoLeadId: args.destinoLeadId,
      attachmentId: linha.clonado_do_attachment_id,
      erro: insertErr.message,
    });
  }

  return { copiados, falhas, jaEstavam };
}
