import type { SupabaseClient } from "@supabase/supabase-js";

import { codificarCursor } from "@/lib/campanhas/schemas";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";

import { ler } from "../analise/banco";
import type { AvaliacaoDoResultado } from "../respostas";

const POR_PAGINA = 20;

export async function listarAvaliacoes(
  admin: SupabaseClient,
  orgId: string,
  { tarefa_id, cursor }: { tarefa_id?: string; cursor?: { created_at: string; id: string } },
): Promise<{ data: AvaliacaoDoResultado[]; meta: { cursor: string | null; has_more: boolean } }> {
  let consulta = admin
    .from("trabalhadores_avaliacoes")
    .select(
      "id, tarefa_id, proposta_id, indicador, situacao, grupo_total, janela_inicio, medir_em, referencia, resultado, grau, recomendacao, ressalvas, created_at",
    )
    .eq("organization_id", orgId).neq("situacao", "cancelada");
  if (tarefa_id) consulta = consulta.eq("tarefa_id", tarefa_id);
  if (cursor) consulta = consulta.or(`created_at.lt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.lt.${cursor.id})`);
  const linhas = await ler<(Omit<AvaliacaoDoResultado, "tarefa_titulo"> & { created_at: string })[]>(
    "avaliações", consulta.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(POR_PAGINA + 1),
  );
  const pagina = linhas.slice(0, POR_PAGINA);
  const tarefas = await buscaEmLotes<{ id: string; titulo: string | null; redigido_em: string | null }>(
    [...new Set(pagina.map((l) => l.tarefa_id))],
    (lote) => admin.from("trabalhadores_tarefas").select("id, titulo, redigido_em").eq("organization_id", orgId).in("id", lote),
  );
  if (tarefas.error) throw new Error(`tarefas: ${tarefas.error.message}`);
  const titulo = new Map(tarefas.data.map((t) => [t.id, t.redigido_em ? null : t.titulo]));
  const has_more = linhas.length > POR_PAGINA;
  const ultima = pagina.at(-1);
  return {
    data: pagina.map(({ created_at: _, ...l }) => ({ ...l, tarefa_titulo: titulo.get(l.tarefa_id) ?? null })),
    meta: { cursor: has_more && ultima ? codificarCursor({ created_at: ultima.created_at, id: ultima.id }) : null, has_more },
  };
}
