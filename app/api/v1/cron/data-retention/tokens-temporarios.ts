/**
 * A poda dos tokens temporários do agente (#7415).
 *
 * Cada execução do agente grava uma linha em `api_tokens` com 5 minutos de
 * validade, e nada as apagava. Aqui saem as vencidas que NENHUM registro cita.
 *
 * As chaves estrangeiras que apontam para `api_tokens` são `on delete set null`:
 * apagar um token citado não daria erro, só apagaria da auditoria quem agiu. Por
 * isso o citado fica, até a própria auditoria vencer e ser expurgada.
 */
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { PADRAO_DO_TOKEN_TEMPORARIO } from "@/lib/ai/runtime/prefixo-do-token-temporario";
import type { createAdminClient } from "@/lib/supabase/admin";

/**
 * Quem aponta para `api_tokens`. A lista é conferida contra o banco em
 * `tests/invariants/tokens-temporarios-quem-aponta.test.ts`.
 *
 * `opcional`: a tabela só existe depois que o módulo dela é instalado. Sem ela,
 * ninguém cita por ali. Nas outras, tabela ausente é erro e para a poda.
 */
export const QUEM_APONTA_PARA_O_TOKEN: ReadonlyArray<{ tabela: string; coluna: string; opcional?: true }> = [
  { tabela: "api_audit_log", coluna: "actor_api_token_id" },
  { tabela: "conversation_drafts", coluna: "created_by_api_token_id" },
  { tabela: "calendar_appointments", coluna: "outcome_api_token_id" },
  { tabela: "mcp_oauth_concessoes", coluna: "api_token_id" },
  { tabela: "trabalhadores_execucoes", coluna: "api_token_id", opcional: true },
];

/** Tabela ausente: `PGRST205` vem do PostgREST; `42P01`, do Postgres. */
const TABELA_AUSENTE = ["PGRST205", "42P01"];

/**
 * Folga depois do vencimento. O turno usa o token em memória e pode passar dos 5
 * minutos de validade: apagar logo faria a auditoria dele falhar na chave estrangeira.
 */
export const FOLGA_APOS_VENCER_MS = 24 * 60 * 60 * 1000;

/** Tokens lidos por vez; os ids vão na URL do PostgREST. */
export const TOKENS_POR_LEITURA = 100;

/**
 * Tokens por DELETE. Pequeno porque `api_audit_log.actor_api_token_id` não tem
 * índice: o banco percorre a auditoria inteira uma vez por token apagado.
 */
export const TOKENS_POR_DELETE = 10;

/** Tempo da poda na rodada, que divide 120 s com as outras. O resto fica para o dia seguinte. */
export const TEMPO_DA_PODA_MS = 20_000;

export interface PodaDeTokens {
  apagados: number;
  /** Vencidos que ficaram porque algum registro os cita. */
  mantidos: number;
  temResto: boolean;
  /** A poda parou aqui; `apagados` traz o que já tinha saído. */
  erro: string | null;
}

type Admin = ReturnType<typeof createAdminClient>;

/**
 * Quais destes tokens algum registro cita. O PostgREST corta a resposta em 1.000
 * linhas sem avisar, e um token só pode ter mais que isso na auditoria: repete com
 * os que faltam até a resposta vir vazia.
 */
async function citados(admin: Admin, ids: string[]): Promise<Set<string>> {
  // Sem os tipos gerados: `mcp_oauth_concessoes` não está em `lib/database.types.ts`.
  const db = admin as unknown as SupabaseClient;
  const achados = new Set<string>();
  for (const { tabela, coluna, opcional } of QUEM_APONTA_PARA_O_TOKEN) {
    for (;;) {
      const faltam = ids.filter((id) => !achados.has(id));
      if (faltam.length === 0) return achados;
      const { data, error } = await db.from(tabela).select(coluna).in(coluna, faltam).limit(1000);
      if (error && opcional && TABELA_AUSENTE.includes(error.code)) break;
      if (error) throw new Error(`${tabela}: ${error.message}`);
      const linhas = (data ?? []) as unknown as Array<Record<string, string>>;
      if (linhas.length === 0) break;
      const antes = achados.size;
      for (const linha of linhas) achados.add(linha[coluna]!);
      if (achados.size === antes) throw new Error(`${tabela}: a leitura não avançou`);
    }
  }
  return achados;
}

/**
 * Percorre por `id` a partir de um ponto sorteado e dá a volta. Com início fixo, os
 * citados do começo gastariam o tempo de toda rodada e o fim nunca seria visto.
 */
export async function podarTokensTemporarios(
  admin: Admin,
  opcoes: { agora?: () => number; inicio?: string } = {},
): Promise<PodaDeTokens> {
  const agora = opcoes.agora ?? Date.now;
  const inicio = opcoes.inicio ?? randomUUID();
  const comecou = agora();
  const corte = new Date(comecou - FOLGA_APOS_VENCER_MS).toISOString();
  const acabouOTempo = () => agora() - comecou >= TEMPO_DA_PODA_MS;
  const poda: PodaDeTokens = { apagados: 0, mantidos: 0, temResto: false, erro: null };

  try {
    for (const volta of ["depois", "antes"] as const) {
      let cursor: string | null = volta === "depois" ? inicio : null;
      for (;;) {
        if (acabouOTempo()) return { ...poda, temResto: true };
        let leitura = admin
          .from("api_tokens")
          .select("id")
          .like("prefix", PADRAO_DO_TOKEN_TEMPORARIO)
          .lt("expires_at", corte);
        if (cursor) leitura = leitura.gt("id", cursor);
        if (volta === "antes") leitura = leitura.lte("id", inicio);
        const { data, error } = await leitura.order("id").limit(TOKENS_POR_LEITURA);
        if (error) throw new Error(error.message);
        const ids = (data ?? []).map((linha) => linha.id);
        if (ids.length === 0) break;
        cursor = ids[ids.length - 1]!;

        const comRegistro = await citados(admin, ids);
        poda.mantidos += comRegistro.size;
        const livres = ids.filter((id) => !comRegistro.has(id));
        for (let i = 0; i < livres.length; i += TOKENS_POR_DELETE) {
          if (acabouOTempo()) return { ...poda, temResto: true };
          // Prefixo e validade de novo: a condição vale no instante do DELETE.
          const apagou = await admin
            .from("api_tokens")
            .delete()
            .in("id", livres.slice(i, i + TOKENS_POR_DELETE))
            .like("prefix", PADRAO_DO_TOKEN_TEMPORARIO)
            .lt("expires_at", corte)
            .select("id");
          if (apagou.error) throw new Error(apagou.error.message);
          poda.apagados += apagou.data?.length ?? 0;
        }
      }
    }
    return poda;
  } catch (err) {
    return { ...poda, erro: err instanceof Error ? err.message : String(err) };
  }
}
