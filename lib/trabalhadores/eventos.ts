import type { SupabaseClient } from "@supabase/supabase-js";

import { nomesDosAtendentesCom } from "@/lib/users/nome-do-atendente";

import type { SituacaoDaTarefa, TipoDeEvento } from "./contratos";
import { ErroDeTrabalhador, ler } from "./modulo";
import type { EventoDaTarefa, EventosDaTarefa } from "./respostas";
import { nomesDosTrabalhadores } from "./tarefas";

const POR_VEZ = 200;

/** O que aconteceu depois de `depois`, na ordem. Mandar de novo o `ultimo_seq` nunca pula nem repete evento. */
export async function eventosDaTarefa(
  admin: SupabaseClient,
  orgId: string,
  tarefaId: string,
  depois: number,
): Promise<EventosDaTarefa> {
  const tarefa = await ler<{ situacao: SituacaoDaTarefa } | null>(
    admin.from("trabalhadores_tarefas").select("situacao").eq("organization_id", orgId).eq("id", tarefaId).maybeSingle(),
    "trabalhadores_tarefas",
  );
  if (!tarefa) throw new ErroDeTrabalhador("tarefa_inexistente");
  const linhas = await ler<
    Array<{
      seq: number;
      tipo: TipoDeEvento;
      ator: EventoDaTarefa["ator"];
      ator_id: string | null;
      execucao_id: string | null;
      dados: EventoDaTarefa["dados"];
      created_at: string;
    }>
  >(
    admin
      .from("trabalhadores_eventos")
      .select("seq, tipo, ator, ator_id, execucao_id, dados, created_at")
      .eq("organization_id", orgId)
      .eq("tarefa_id", tarefaId)
      .gt("seq", depois)
      .order("seq", { ascending: true })
      .limit(POR_VEZ + 1),
    "trabalhadores_eventos",
  );
  const pagina = linhas.slice(0, POR_VEZ);
  const de = (ator: EventoDaTarefa["ator"]) => pagina.map((l) => (l.ator === ator ? l.ator_id : null));
  const [pessoas, trabalhadores] = await Promise.all([
    nomesDosAtendentesCom(admin, orgId, de("pessoa")),
    nomesDosTrabalhadores(admin, orgId, de("trabalhador")),
  ]);
  return {
    eventos: pagina.map((l) => ({
      seq: l.seq,
      tipo: l.tipo,
      ator: l.ator,
      ator_nome: (l.ator_id && (l.ator === "pessoa" ? pessoas : trabalhadores).get(l.ator_id)) || null,
      execucao_id: l.execucao_id,
      dados: l.dados,
      em: l.created_at,
    })),
    ultimo_seq: pagina[pagina.length - 1]?.seq ?? depois,
    tem_mais: linhas.length > POR_VEZ,
    situacao: tarefa.situacao,
  };
}
