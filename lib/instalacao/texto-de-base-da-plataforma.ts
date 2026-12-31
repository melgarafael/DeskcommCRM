/**
 * Verifica se o texto de base global (camada `platform`) apontado no banco
 * corresponde ao arquivo que vem nesta versão instalada.
 *
 * Somente leitura — respeita a regra dura nº 10: nunca cria versão nem move
 * ponteiro automaticamente. Se o texto divergir, a tela `/admin/sistema` e o
 * boot do worker apenas avisam quem opera a instalação e apontam o runbook
 * `docs/runbooks/trocar-texto-de-base-antigo.md`.
 *
 * Fail-open: falha de leitura (arquivo ausente ou erro no banco) vira `null`
 * com aviso no log, nunca 500 na tela nem erro no boot do worker.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

import { PLATFORM_PLAYBOOK_PATH } from "@/lib/agent-engine/agent/playbook-seed";
import { logger } from "@/lib/logger";

/**
 * MD5 do conteúdo único de `lib/agent-engine/playbooks/platform.md` entre a
 * v1.0.0 e a v1.22.0 (mesmo valor conferido em
 * `docs/runbooks/trocar-texto-de-base-antigo.md` e em
 * `tests/fixtures/platform-antes-da-v1.22.0.md`).
 */
export const MD5_TEXTO_DE_BASE_ANTIGO = "d6ef7e6b5d3e40a2c3d81051ba60106f";

export const GUIA_TEXTO_DE_BASE_ANTIGO = "docs/runbooks/trocar-texto-de-base-antigo.md";

export type SituacaoDoTextoDeBase = "igual" | "padrao_antigo" | "diferente" | "ausente";

function md5(texto: string): string {
  return createHash("md5").update(texto, "utf8").digest("hex");
}

/**
 * Compara o texto gravado no banco com o arquivo `platform.md` desta versão.
 * Pura para poder ser exercitada diretamente contra as fixtures do repositório.
 */
export function classificarTextoDeBase(
  gravado: string | null,
  daVersao: string,
): SituacaoDoTextoDeBase {
  if (gravado === null) return "ausente";
  if (gravado === daVersao) return "igual";
  if (md5(gravado) === MD5_TEXTO_DE_BASE_ANTIGO) return "padrao_antigo";
  return "diferente";
}

function lerArquivoDaVersao(filePath?: string): string {
  return readFileSync(filePath ?? PLATFORM_PLAYBOOK_PATH, "utf8");
}

/**
 * Leitura pelo client de serviço do Supabase (usada em `/admin/sistema`).
 * Retorna `null` em caso de falha para manter a tela operável.
 */
export async function lerSituacaoDoTextoDeBase(
  db: SupabaseClient,
  opts?: { filePath?: string },
): Promise<SituacaoDoTextoDeBase | null> {
  try {
    const daVersao = lerArquivoDaVersao(opts?.filePath);
    const { data: ponteiro, error: errPonteiro } = await db
      .from("playbook_pointers")
      .select("version_id")
      .is("organization_id", null)
      .eq("layer", "platform")
      .maybeSingle();

    if (errPonteiro) {
      logger.warn("texto de base: não deu para ler o ponteiro da plataforma", {
        codigo: errPonteiro.code,
        detalhe: errPonteiro.message,
      });
      return null;
    }

    const versionId = (ponteiro as { version_id?: unknown } | null)?.version_id;
    if (typeof versionId !== "string" || !versionId) {
      return "ausente";
    }

    const { data: versao, error: errVersao } = await db
      .from("playbook_versions")
      .select("content")
      .eq("id", versionId)
      .maybeSingle();

    if (errVersao) {
      logger.warn("texto de base: não deu para ler a versão apontada", {
        codigo: errVersao.code,
        detalhe: errVersao.message,
      });
      return null;
    }

    const content = (versao as { content?: unknown } | null)?.content;
    if (typeof content !== "string") {
      logger.warn("texto de base: versão apontada sem conteúdo", { versionId });
      return null;
    }

    return classificarTextoDeBase(content, daVersao);
  } catch (erro) {
    logger.warn("texto de base: leitura falhou", {
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return null;
  }
}

/**
 * Leitura pelo pool Postgres do worker (usada no boot após `seedPlatformPlaybook`).
 * Retorna `null` em caso de falha para nunca impedir o boot.
 */
export async function lerSituacaoDoTextoDeBaseNoPool(
  pool: pg.Pool,
  opts?: { filePath?: string },
): Promise<SituacaoDoTextoDeBase | null> {
  try {
    const daVersao = lerArquivoDaVersao(opts?.filePath);
    const { rows } = await pool.query<{ content: string }>(
      `select v.content
         from playbook_pointers p
         join playbook_versions v on v.id = p.version_id
        where p.organization_id is null
          and p.layer = 'platform'
        limit 1`,
    );
    const linha = rows[0];
    if (!linha) return "ausente";
    return classificarTextoDeBase(linha.content, daVersao);
  } catch {
    return null;
  }
}
