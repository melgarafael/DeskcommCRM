import "server-only";
import { resolverResponsavel } from "../operacao-entre-areas";
import { acesso, Impedimento, mudou, type ContextoPlano } from "../preparar-plano";
import type { Passo, PedidoDePlano } from "./plano";

type Pedido = PedidoDePlano["passos"][number];
type Tarefa = Extract<Passo, { tipo: "tarefa" }>;
type Cartao = Extract<Passo, { tipo: "negocio" }>;
type Destino = Pick<Tarefa, "responsavel" | "para_vendedor">;

const semDono = "Indique quem deve receber a tarefa. Não encontrei um vendedor no negócio aberto.";
const ambiguo = "Indique um único responsável ou peça a tarefa para o vendedor do negócio.";

// Uma referência ao vendedor é relativa a cada cartão, nunca ao primeiro do lote.
export async function destinoDaTarefa(
  c: ContextoPlano,
  pedido: Extract<Pedido, { tipo: "tarefa" }>,
  anterior?: Passo,
): Promise<Destino> {
  if (pedido.para_vendedor) {
    if (pedido.responsavel) throw new Impedimento(ambiguo);
    if (anterior?.tipo !== "negocio" || !anterior.existente || !anterior.responsavel)
      throw new Impedimento(semDono);
    const { id, nome } = anterior.responsavel;
    if (id === c.usuario) return { para_vendedor: true };
    if (!nome) throw new Impedimento(semDono);
    return { para_vendedor: true, responsavel: { id, nome } };
  }
  if (!pedido.responsavel) return {};
  return { responsavel: await resolverResponsavel(c, pedido.responsavel) };
}

export async function revisarDestino(c: ContextoPlano, p: Tarefa, passos: readonly Passo[]) {
  if (p.para_vendedor) {
    const cartao = p.negocio === null ? undefined : passos[p.negocio];
    if (
      cartao?.tipo !== "negocio" ||
      cartao.contato.id !== p.contato.id ||
      !cartao.existente ||
      cartao.responsavel?.id !== (p.responsavel?.id ?? c.usuario)
    )
      throw new Impedimento(mudou);
    await conferirVendedor(c, cartao, p);
  } else if (p.responsavel) {
    const atual = await resolverResponsavel(c, p.responsavel.nome);
    if (atual.id !== p.responsavel.id || atual.nome !== p.responsavel.nome)
      throw new Impedimento(mudou);
  }
}

async function conferirVendedor(c: ContextoPlano, cartao: Cartao, tarefa: Tarefa) {
  await acesso(c, "crm_leads");
  const { data } = await c.db
    .from("crm_leads")
    .select("owner_user_id")
    .eq("organization_id", c.org)
    .eq("id", cartao.existente!.id)
    .eq("pipeline_id", cartao.funil.id)
    .eq("contact_id", tarefa.contato.id)
    .eq("status", "open")
    .maybeSingle()
    .throwOnError();
  if (data?.owner_user_id !== (tarefa.responsavel?.id ?? c.usuario)) throw new Impedimento(mudou);
  if (tarefa.responsavel) {
    const { membrosDaEquipe } = await import("./fila-do-operador");
    const { id } = tarefa.responsavel;
    const membro = (await membrosDaEquipe(c)).find((m) => m.user_id === id);
    if (membro?.full_name !== tarefa.responsavel.nome) throw new Impedimento(mudou);
  }
}
