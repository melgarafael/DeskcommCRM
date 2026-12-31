import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { paginaSchema } from "@/lib/cadencias/paginacao";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { SITUACOES_DA_TAREFA } from "@/lib/trabalhadores/contratos";
import { FILTROS_DE_TAREFA, pedirTarefaSchema } from "@/lib/trabalhadores/respostas";
import { criarTarefaDeTrabalhador, listarTarefas } from "@/lib/trabalhadores/tarefas";

import { abrirPorta, abrirPortaDeTarefas, acessoATarefas, escrever, lerCorpo, lerFiltros, registrar, responderPagina } from "../_porta";

export const dynamic = "force-dynamic";

const filtrosSchema = paginaSchema.extend({
  filtro: z.enum(FILTROS_DE_TAREFA).default("todas"),
  situacao: z.enum(SITUACOES_DA_TAREFA).optional(),
  trabalhador_id: z.uuid().optional(),
  busca: z.string().trim().min(1).max(140).optional(),
  raiz: z.literal("1").optional(),
});

export async function GET(req: NextRequest): Promise<Response> {
  const porta = await abrirPorta();
  if (!porta.ok) return porta.response;
  const filtros = lerFiltros(porta, req, filtrosSchema);
  if (!filtros.ok) return filtros.response;
  const { filtro, situacao, trabalhador_id, busca, raiz, cursor, limit } = filtros.dados;
  return responderPagina(porta, () =>
    listarTarefas(porta.admin, porta.orgId, { filtro, situacao, trabalhador_id, busca, raiz: raiz === "1", cursor, limit }),
  );
}

/** Sessão, ou token de integração com o escopo `trabalhadores:missoes`. */
export async function POST(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, acessoATarefas(requestId));
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "trabalhadores", requestId);
  if (teto) return teto;
  const porta = await abrirPortaDeTarefas(authz, requestId);
  if (!porta.ok) return porta.response;
  const corpo = await lerCorpo(porta, req, pedirTarefaSchema);
  if (!corpo.ok) return corpo.response;
  return escrever(porta, req, { endpoint: "tarefas.criar", corpo: corpo.dados, status: 201 }, async () => {
    const { assistente, ...dados } = corpo.dados;
    const relatorio = dados.vinculos.find((v) => v.tipo === "relatorio_do_dia")?.alvo_id;
    // O pedido de melhoria do sistema sai da empresa: não leva de onde veio.
    const doAssistente = dados.tipo === "contribuir" ? undefined : assistente;
    const origem = porta.tokenId ? "api" : doAssistente ? "assistente" : relatorio ? "relatorio_do_dia" : "pessoa";
    const id = await criarTarefaDeTrabalhador(porta.admin, {
      orgId: porta.orgId,
      autor: porta.autor,
      origem,
      ...(origem === "relatorio_do_dia" ? { origemId: relatorio } : {}),
      ...(origem === "assistente" ? { origemId: doAssistente!.id, assistenteConversa: doAssistente } : {}),
      dados,
    });
    registrar(porta, "trabalhadores.task_created", "trabalhadores_tarefa", id, { tipo: dados.tipo, origem });
    return { id };
  });
}
