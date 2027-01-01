import { createHash } from "node:crypto";

import type pg from "pg";

import { linhaDoRascunhoClonado, type LinhaDaVersao } from "@/lib/ai/agents/linha-da-versao";
import { textoEstavel } from "@/lib/ai/agents/mesmo-rascunho";

import { idDoItem } from "./crm-comum";

/** Copiados com a versão, mas fora da linha do rascunho clonado. */
const SO_NA_COPIA = ["reserve_provider", "reserve_model", "multimodal_input", "video_frames_enabled"] as const;
export type SoNaCopia = Partial<Record<(typeof SO_NA_COPIA)[number], string | boolean | null>>;
export type VersaoLida = LinhaDaVersao & SoNaCopia & { id: string; agent_id: string; version_number: number };

/** Tudo o que a versão diz sobre o que o agente faz: as únicas colunas que uma proposta muda. */
export const conteudoDaVersao = (v: LinhaDaVersao & SoNaCopia): Record<string, unknown> => ({
  ...linhaDoRascunhoClonado(v), ...Object.fromEntries(SO_NA_COPIA.map((c) => [c, v[c]])),
});

/**
 * O id da cópia parada deste rascunho, tirado do conteúdo dele: o rascunho muda no lugar, e editá-lo dá outro id. É o que
 * a proposta guarda e o que o teste congela.
 */
const idDaCopia = (r: LinhaDaVersao & SoNaCopia & { id: string }): string =>
  idDoItem(r, createHash("sha256").update(textoEstavel(conteudoDaVersao(r))).digest("hex"));

/** O rascunho que a tela do agente abre: o de maior número. */
export async function rascunhoVigente(
  db: Pick<pg.PoolClient, "query">, orgId: string, agentId: string, travar = false,
): Promise<{ linha: VersaoLida; copia: string } | null> {
  // `to_jsonb`: os mesmos tipos que a leitura pela API dá.
  const { rows } = await db.query<{ linha: VersaoLida }>(
    `select to_jsonb(v) as linha from public.ai_agent_versions v
      where v.organization_id = $1 and v.agent_id = $2 and v.status = 'draft' order by v.version_number desc limit 1 ${travar ? "for update" : ""}`,
    [orgId, agentId],
  );
  return rows[0] ? { linha: rows[0].linha, copia: idDaCopia(rows[0].linha) } : null;
}

/** Quem a proposta e o teste comparam: a versão no ar ou, sem nenhuma, a cópia do rascunho de agora. */
export async function versaoDeReferencia(db: Pick<pg.PoolClient, "query">, orgId: string, agentId: string): Promise<string | null> {
  const { rows } = await db.query<{ id: string | null }>(
    "select published_version_id as id from public.ai_agents where organization_id = $1 and id = $2 and archived_at is null", [orgId, agentId],
  );
  return rows[0] ? (rows[0].id ?? (await rascunhoVigente(db, orgId, agentId))?.copia ?? null) : null;
}

type Campos = Record<string, unknown>;
/** O que a proposta viu: a cópia do rascunho e os campos dos dois lados. */
export interface MudancaNoRascunho {
  copia: string;
  antes: Campos;
  depois: Campos;
}

/** Só é uma das duas pontas se nada mais mudou nele: qualquer outra edição é de alguém. */
export function pontaDoRascunho(linha: VersaoLida, m: MudancaNoRascunho): "antes" | "depois" | "outra" {
  if (idDaCopia(linha) === m.copia) return "antes";
  const atual = conteudoDaVersao(linha);
  const aplicada = Object.keys(m.depois).every((c) => textoEstavel(atual[c] ?? null) === textoEstavel(m.depois[c] ?? null));
  return aplicada && idDaCopia({ ...linha, ...m.antes }) === m.copia ? "depois" : "outra";
}

/**
 * Leva o rascunho de uma ponta à outra, no lugar, como a tela do agente faz ao salvar. Nunca publica: agente que já foi
 * ao ar, outro rascunho ou edição de alguém no meio recusam, na mesma transação.
 */
export async function gravarNoRascunho(
  pool: pg.Pool, orgId: string, agentId: string, m: MudancaNoRascunho, para: "antes" | "depois",
): Promise<{ id: string; version_number: number } | null> {
  const db = await pool.connect();
  try {
    await db.query("begin");
    const { rowCount } = await db.query(
      "select 1 from public.ai_agents where organization_id = $1 and id = $2 and archived_at is null and published_version_id is null for update",
      [orgId, agentId],
    );
    const atual = rowCount ? await rascunhoVigente(db, orgId, agentId, true) : null;
    if (!atual || pontaDoRascunho(atual.linha, m) !== (para === "depois" ? "antes" : "depois")) {
      await db.query("rollback");
      return null;
    }
    // As colunas saem do código, nunca do que está gravado na proposta.
    const colunas = Object.keys(conteudoDaVersao(atual.linha)).filter((c) => Object.hasOwn(m.depois, c)).join(", ");
    await db.query(
      `update public.ai_agent_versions v set (${colunas}) = (select ${colunas} from jsonb_populate_record(v, $3::jsonb))
        where v.organization_id = $1 and v.id = $2 and v.status = 'draft'`,
      [orgId, atual.linha.id, JSON.stringify(m[para])],
    );
    const { linha } = (await rascunhoVigente(db, orgId, agentId))!;
    if (pontaDoRascunho(linha, m) !== para) throw new Error("O rascunho gravado saiu diferente do aprovado.");
    await db.query("commit");
    return { id: linha.id, version_number: linha.version_number };
  } catch (erro) {
    await db.query("rollback");
    throw erro;
  } finally {
    db.release();
  }
}
