import "server-only";
import { randomUUID } from "node:crypto";
import { editarTarefaHandler, type EdicaoDaTarefa } from "@/app/api/v1/tasks/_handler";
import { ApiError } from "@/lib/api/types";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { montarRevisao } from "./plano";
import { acesso, Impedimento, mudou, parede, type ContextoPlano } from "./preparar-plano";
import { reciboDaOperacao } from "../recibo-do-operador";
import type { AjusteTarefa, PassoEditarTarefa } from "./tarefas-da-equipe-schema";
import {
  identificar,
  relerTarefa,
  type AlvoTarefa,
  type TarefasConsultadas,
} from "./tarefas-da-equipe";

function mesmoVinculo(x: AlvoTarefa, p: AlvoTarefa) {
  return (
    x.id === p.id &&
    x.negocioId === p.negocioId &&
    x.negocio === p.negocio &&
    x.fichaId === p.fichaId &&
    x.pessoa === p.pessoa
  );
}
function conferirCampos(x: AlvoTarefa["antes"], p: AlvoTarefa["antes"]) {
  if (
    x.titulo !== p.titulo ||
    x.situacao !== p.situacao ||
    x.prioridade !== p.prioridade ||
    x.prazo !== p.prazo ||
    x.responsavel?.id !== p.responsavel?.id ||
    x.responsavel?.nome !== p.responsavel?.nome
  )
    throw new Impedimento(mudou);
}
function alteracoes({ id, antes, depois }: PassoEditarTarefa) {
  const patch: EdicaoDaTarefa = { id };
  if (antes.titulo !== depois.titulo) patch.title = depois.titulo;
  if (antes.situacao !== depois.situacao) patch.status = depois.situacao;
  if (antes.prioridade !== depois.prioridade) patch.priority = depois.prioridade;
  if (antes.responsavel?.id !== depois.responsavel?.id)
    patch.assigned_to = depois.responsavel?.id ?? null;
  if (antes.prazo !== depois.prazo) {
    if (depois.prazo && Date.parse(depois.prazo) <= Date.now())
      throw new Impedimento("Escolha outro prazo no futuro.");
    patch.due_date = depois.prazo;
  }
  if (Object.keys(patch).length === 1)
    throw new Impedimento("A tarefa já está assim. Confira os dados antes de continuar.");
  return patch;
}

export async function proporEdicao(
  c: ContextoPlano,
  pedido: AjusteTarefa,
  consultadas?: TarefasConsultadas,
  fuso?: string,
) {
  const origem = consultadas?.get(pedido.referencia);
  if (!origem) throw new Impedimento("Consulte primeiro as tarefas que deseja alterar.");
  const { alvo, equipe } = await relerTarefa(c, origem.id);
  if (!mesmoVinculo(alvo, origem) || origem.versao !== alvo.versao) throw new Impedimento(mudou);
  conferirCampos(alvo.antes, origem.antes);
  const { atribuir, prazo } = pedido;
  let responsavel = alvo.antes.responsavel;
  if (atribuir?.para === "ninguem") responsavel = null;
  if (atribuir?.para === "pessoa") responsavel = identificar(equipe, atribuir.nome);
  if (atribuir?.para === "mim") {
    const nome = equipe.find((x) => x.user_id === c.usuario)?.full_name?.trim();
    if (!nome) throw new Impedimento("Sem permissão para esta operação.");
    responsavel = { id: c.usuario, nome };
  }
  let vencimento = alvo.antes.prazo;
  if (prazo?.acao === "remover") vencimento = null;
  if (prazo?.acao === "definir") {
    if (!fuso) throw new Impedimento("Confira o fuso da aba antes de definir o prazo.");
    vencimento = parede(prazo.dia, prazo.hora, fuso);
  }
  const passo: PassoEditarTarefa = {
    ...alvo,
    tipo: "editar_tarefa",
    operacao: randomUUID(),
    depois: {
      titulo: pedido.novo_titulo ?? alvo.antes.titulo,
      situacao: pedido.situacao ?? alvo.antes.situacao,
      prioridade: pedido.prioridade ?? alvo.antes.prioridade,
      prazo: vencimento,
      responsavel,
    },
  };
  alteracoes(passo);
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    via_catalogo: true,
    fuso: fuso ?? "UTC",
    publico: null,
    vence: new Date(Date.now() + 900000).toISOString(),
    passos: [passo],
    conferidos: [],
  });
}
export async function revisarEdicao(c: ContextoPlano, p: PassoEditarTarefa) {
  const { alvo, equipe } = await relerTarefa(c, p.id);
  if (!mesmoVinculo(alvo, p) || alvo.versao !== p.versao) throw new Impedimento(mudou);
  conferirCampos(alvo.antes, p.antes);
  const dono = p.depois.responsavel;
  if (
    dono &&
    dono.id !== p.antes.responsavel?.id &&
    dono.id !== c.usuario &&
    identificar(equipe, dono.nome).id !== dono.id
  )
    throw new Impedimento(mudou);
  if (dono && !equipe.some((m) => m.user_id === dono.id && m.full_name?.trim() === dono.nome))
    throw new Impedimento(mudou);
  return alteracoes(p);
}
export async function editarTarefa(
  c: ContextoPlano,
  p: PassoEditarTarefa,
  antes: () => Promise<void>,
) {
  const patch = await revisarEdicao(c, p);
  await acesso(c, "crm_tasks");
  if (await requireSupportWrite()) throw new Impedimento("Sem permissão para esta operação.");
  await antes();
  try {
    await editarTarefaHandler(
      c.db,
      { organization_id: c.org, actor: { type: "user", id: c.usuario }, requestId: p.operacao },
      patch,
      { versao: p.versao, edicao: true },
    );
  } catch (e) {
    if (e instanceof ApiError && [403, 404, 409, 422].includes(e.status))
      throw new Impedimento(mudou);
    throw e;
  }
}
export async function conferirEdicao(c: ContextoPlano, p: PassoEditarTarefa) {
  const { alvo } = await relerTarefa(c, p.id);
  if (!mesmoVinculo(alvo, p) || alvo.versao === p.versao) throw new Impedimento(mudou);
  conferirCampos(alvo.antes, p.depois);
  return reciboDaOperacao(c, p.operacao, "crm_tasks", "crm_task.updated", p.id);
}
