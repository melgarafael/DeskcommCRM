/**
 * Verifica se o texto de base global (camada `platform`) apontado no banco
 * corresponde ao arquivo que vem nesta versão instalada.
 *
 * Somente leitura — respeita a regra dura nº 10: nunca cria versão nem move
 * ponteiro automaticamente. Se o texto divergir, a tela `/admin/sistema` e o
 * boot do worker apenas avisam quem opera a instalação e apontam o runbook
 * `docs/runbooks/trocar-texto-de-base-antigo.md`.
 *
 * Fail-open: erro no banco vira `null` com aviso no log, nunca 500 na tela
 * nem erro no boot do worker.
 *
 * POR QUE O TEXTO DESTA VERSÃO É UM HASH, e não um `readFileSync` do
 * `platform.md`: este módulo está no caminho de render de `/admin/sistema`. A
 * imagem do app é `output: "standalone"` e não leva `lib/`; para cobrir uma
 * leitura de arquivo por caminho dinâmico, o empacotador rastreia o
 * repositório INTEIRO para a página (o build avisa "Dynamic filesystem access
 * causes tracing of the whole project"). Mesmo padrão de
 * `lib/branding/regua-do-produto.ts`. Por isso este módulo não importa o
 * módulo de arquivos do Node nem o seed do playbook (nem só a constante do
 * caminho) — o teste ao lado reprova se voltar.
 */
import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

import { logger } from "@/lib/logger";

/**
 * MD5 de `lib/agent-engine/playbooks/platform.md` DESTA versão. Mudou o
 * arquivo? `lib/instalacao/texto-de-base-da-plataforma.test.ts` reprova e
 * imprime o hash novo para colar aqui.
 */
export const MD5_TEXTO_DE_BASE_DESTA_VERSAO = "bf7e6829bd2f114d5274b386be320bfd";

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
 * Compara o texto gravado no banco com o `platform.md` desta versão, por hash.
 * Pura para poder ser exercitada diretamente contra as fixtures do repositório.
 */
export function classificarTextoDeBase(gravado: string | null): SituacaoDoTextoDeBase {
  if (gravado === null) return "ausente";
  const hash = md5(gravado);
  if (hash === MD5_TEXTO_DE_BASE_DESTA_VERSAO) return "igual";
  if (hash === MD5_TEXTO_DE_BASE_ANTIGO) return "padrao_antigo";
  return "diferente";
}

/**
 * Leitura pelo client de serviço do Supabase (usada em `/admin/sistema`).
 * Retorna `null` em caso de falha para manter a tela operável.
 */
export async function lerSituacaoDoTextoDeBase(
  db: SupabaseClient,
): Promise<SituacaoDoTextoDeBase | null> {
  try {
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

    return classificarTextoDeBase(content);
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
): Promise<SituacaoDoTextoDeBase | null> {
  try {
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
    return classificarTextoDeBase(linha.content);
  } catch (erro) {
    logger.warn("texto de base: leitura no boot do worker falhou", {
      detalhe: erro instanceof Error ? erro.message : String(erro),
    });
    return null;
  }
}
