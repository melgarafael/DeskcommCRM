import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";

import { chamar, ErroDeTrabalhador } from "./modulo";
import type { comentarSchema } from "./respostas";
import { conferirTitularDaTarefa } from "./tarefas";

/** Comentário de pessoa. Resposta e pedido de ajuste acordam a tarefa, e quem a acorda responde por ela. */
export async function comentar(
  admin: SupabaseClient,
  orgId: string,
  autor: string,
  tarefaId: string,
  pedido: z.output<typeof comentarSchema>,
): Promise<string> {
  if (pedido.tipo !== "comentario") {
    const tipo = await conferirTitularDaTarefa(admin, orgId, autor, tarefaId);
    // Contribuir é feito fora daqui: não há trabalhador para refazer.
    if (tipo === "contribuir" && pedido.tipo === "pedido_de_ajuste") throw new ErroDeTrabalhador("comentario_invalido");
  }
  return chamar<string>(admin, "fn_trabalhadores_comentar", {
    p_org: orgId,
    p_tarefa: tarefaId,
    p_tipo: pedido.tipo,
    p_texto: pedido.texto,
    p_autor: autor,
    p_trabalhador: null,
    p_execucao: null,
    p_responde_a: pedido.responde_a ?? null,
  });
}
