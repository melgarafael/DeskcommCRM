/**
 * Publicar uma versão que alguém APROVOU antes: a troca só acontece se, na mesma transação, a
 * versão no ar ainda é a que a pessoa viu e o conteúdo gravado ainda é o que ela aprovou.
 * O rascunho aberto de outra pessoa continua aberto e continua o mais novo da tela.
 */
import type pg from "pg";
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { versaoForaDoPlano } from "@/lib/ai/modelos-do-plano/regra";
import { MODELO_FORA_DO_PLANO } from "@/lib/ai/modelos-do-plano/vocabulario";
import { chaveDePlataforma } from "@/lib/ai/runtime/agent";

import { registrarPublicacao } from "./edicao";
import { impressaoDaVersao } from "./impressao-da-versao";
import type { LinhaDaVersao } from "./linha-da-versao";
import { audarMudancaDeChaveJuridica } from "./publish";
import { PUBLISH_ERROR_CODES } from "./validation";

type LinhaCongelada = LinhaDaVersao & { id: string; version_number: number };

export interface VersaoCongelada {
  orgId: string;
  agentId: string;
  /** Id escolhido por quem pede: repetir reencontra a mesma linha. */
  versaoId: string;
  /** Versão copiada inteira; `mudancas` troca só as colunas citadas. */
  copiarDe: string;
  mudancas: Record<string, unknown>;
  autor: string;
}

/**
 * Grava a versão sem publicar, já imutável, e devolve a linha. Não é rascunho: não aparece como
 * edição aberta de ninguém. Quem chama abre a transação e já travou o agente.
 */
export async function congelarVersao(db: pg.PoolClient, v: VersaoCongelada): Promise<LinhaCongelada> {
  await db.query(
    `insert into public.ai_agent_versions
     select (jsonb_populate_record(b, $5::jsonb || jsonb_build_object(
              'id', $4::uuid, 'status', 'superseded', 'created_by', $6::uuid, 'created_at', now(),
              'published_at', null, 'superseded_at', null, 'provisioning_origin', null,
              'version_number', (select max(version_number) + 1 from public.ai_agent_versions
                                  where organization_id = $1 and agent_id = $2)))).*
       from public.ai_agent_versions b
      where b.organization_id = $1 and b.agent_id = $2 and b.id = $3
     on conflict (id) do nothing`,
    [v.orgId, v.agentId, v.copiarDe, v.versaoId, JSON.stringify(v.mudancas), v.autor],
  );
  // `to_jsonb`: os mesmos tipos que a leitura pela API dá, para a impressão bater com a da prévia.
  const { rows } = await db.query<{ linha: LinhaCongelada }>(
    `select to_jsonb(v) as linha from public.ai_agent_versions v
      where organization_id = $1 and agent_id = $2 and id = $3 for update`,
    [v.orgId, v.agentId, v.versaoId],
  );
  if (!rows[0]) throw new Error("version_not_found");
  return rows[0].linha;
}

export type PublicacaoConferida =
  | { ok: true; versaoId: string; numero: number; anterior: string }
  | { ok: false; codigo: string };

export async function publicarConferido(
  pool: pg.Pool,
  admin: SupabaseClient,
  v: VersaoCongelada & {
    publicadaEsperada: string;
    impressaoAprovada: string;
    requestId: string;
    acao: "ai_agent.published" | "ai_agent.reverted";
  },
): Promise<PublicacaoConferida> {
  const db = await pool.connect();
  let linha: LinhaCongelada;
  let publicada: { agent_id: string; version_id: string; previous_version_id: string | null; published_at: string };
  try {
    await db.query("begin");
    const { rows: agentes } = await db.query<{ published_version_id: string | null; archived_at: string | null }>(
      "select published_version_id, archived_at from public.ai_agents where organization_id = $1 and id = $2 for update",
      [v.orgId, v.agentId],
    );
    const agente = agentes[0];
    const recusa = !agente
      ? "agent_not_found"
      : agente.archived_at
        ? "agent_archived"
        : agente.published_version_id !== v.publicadaEsperada
          ? "mudou_desde_a_previa"
          : null;
    if (recusa) {
      await db.query("rollback");
      return { ok: false, codigo: recusa };
    }
    linha = await congelarVersao(db, v);
    if (impressaoDaVersao(linha) !== v.impressaoAprovada) {
      await db.query("rollback");
      return { ok: false, codigo: "mudou_desde_a_previa" };
    }
    const daInstalacao = linha.credential_id === null;
    if (daInstalacao && !chaveDePlataforma(linha.provider)) {
      await db.query("rollback");
      return { ok: false, codigo: "credential_missing" };
    }
    if (await versaoForaDoPlano(admin, v.orgId, v.agentId, linha)) {
      await db.query("rollback");
      return { ok: false, codigo: MODELO_FORA_DO_PLANO };
    }
    // Rascunho com número menor que o da versão no ar some da tela: o aberto passa à frente da nova.
    const { rows: rascunhos } = await db.query<{ id: string }>(
      `select d.id from public.ai_agent_versions d
        where d.organization_id = $1 and d.agent_id = $2 and d.status = 'draft'
          and d.version_number > (select version_number from public.ai_agent_versions where id = $3)
        order by d.version_number desc limit 1 for update`,
      [v.orgId, v.agentId, v.publicadaEsperada],
    );
    const { rows } = await db.query<typeof publicada>(
      "select * from public.fn_publish_ai_agent_version($1, $2, $3, $4, null)",
      [v.orgId, v.agentId, v.versaoId, daInstalacao],
    );
    publicada = rows[0]!;
    if (rascunhos[0]) {
      await db.query(
        `update public.ai_agent_versions set version_number =
           (select max(version_number) + 1 from public.ai_agent_versions where organization_id = $1 and agent_id = $2)
          where organization_id = $1 and id = $3 and version_number < $4`,
        [v.orgId, v.agentId, rascunhos[0].id, linha.version_number],
      );
    }
    await db.query("commit");
  } catch (erro) {
    await db.query("rollback");
    const codigo = (erro as Error).message;
    if (PUBLISH_ERROR_CODES.has(codigo)) return { ok: false, codigo };
    throw erro;
  } finally {
    db.release();
  }

  registrarPublicacao(admin, v.orgId, publicada);
  await audit({
    action: v.acao,
    actorUserId: v.autor,
    organizationId: v.orgId,
    resourceType: "ai_agent",
    resourceId: v.agentId,
    requestId: v.requestId,
    metadata: { version_id: v.versaoId, previous_version_id: v.publicadaEsperada, source: "trabalhadores" },
  });
  await audarMudancaDeChaveJuridica(admin, {
    orgId: v.orgId,
    agentId: v.agentId,
    versionId: v.versaoId,
    previousVersionId: v.publicadaEsperada,
    enabled: linha.handoff_legal_enabled ?? true,
    quemPublicou: { actorUserId: v.autor, requestId: v.requestId },
  });
  return { ok: true, versaoId: v.versaoId, numero: linha.version_number, anterior: v.publicadaEsperada };
}
