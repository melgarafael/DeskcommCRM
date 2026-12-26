import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { ApiError } from "@/lib/api/types";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { assinarPlano } from "./assinatura-do-plano";
import { alvoDaTarefa, rastrearTarefa } from "./diagnostico-da-tarefa";
import { resolverResponsavel } from "./operacao-entre-areas";
import {
  acesso,
  Impedimento,
  mudou,
  parede,
  semDisparo,
  type ContextoPlano,
} from "./preparar-plano";
import { reciboDaOperacao } from "./recibo-do-operador";
import type { Passo } from "./plano";

export const pedidoDeCorrecao = alvoDaTarefa.extend({
  acao: z.enum(["atribuir", "repor"]),
  responsavel: z.string().trim().min(2).max(200),
  dia: z.iso.date().nullable(),
  hora: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable(),
});
type Atribuir = Extract<Passo, { tipo: "corrigir_vendedor" }>;
type Tarefa = Extract<Passo, { tipo: "tarefa" }>;
const recusa = "Não encontrei uma falha que permita essa correção. Confira a execução e o negócio.";
export async function prepararCorrecao(
  c: ContextoPlano,
  pedido: z.infer<typeof pedidoDeCorrecao>,
  fuso: string,
) {
  const { caso } = await rastrearTarefa(c, { regra: pedido.regra, contato: pedido.contato }, fuso);
  if (!caso) throw new Impedimento(recusa);
  const responsavel = await resolverResponsavel(c, pedido.responsavel);
  const { contato, prova } = caso;
  let passo: Atribuir | Tarefa;
  if (pedido.acao === "atribuir") {
    if (caso.dono || pedido.dia || pedido.hora) throw new Impedimento(recusa);
    await semDisparo(c, ["lead.assigned", "lead.updated"]);
    passo = { tipo: "corrigir_vendedor", contato, responsavel, prova, operacao: randomUUID() };
  } else {
    if (!caso.repor || caso.dono !== responsavel.id || !pedido.dia || !pedido.hora)
      throw new Impedimento(recusa);
    const prazo = parede(pedido.dia, pedido.hora, fuso);
    if (Date.parse(prazo) <= Date.now()) throw new Impedimento("Escolha outro prazo no futuro.");
    await semDisparo(c, ["task.created"]);
    passo = {
      tipo: "tarefa",
      contato,
      responsavel,
      prazo,
      titulo: caso.tarefa,
      negocio: null,
      reposicao: prova,
    };
  }
  return assinarPlano({
    org: c.org,
    usuario: c.usuario,
    id: randomUUID(),
    vence: new Date(Date.now() + 15 * 60000).toISOString(),
    fuso,
    publico: null,
    passos: [passo],
    conferidos: [],
  });
}
export async function revalidarCorrecao(c: ContextoPlano, p: Atribuir | Tarefa) {
  const atribuir = p.tipo === "corrigir_vendedor";
  const prova = atribuir ? p.prova : p.reposicao;
  if (!prova || !p.responsavel) throw new Impedimento(mudou);
  const { caso } = await rastrearTarefa(c, prova.busca, "UTC");
  if (
    !caso ||
    hashDoCorpo(caso.prova) !== hashDoCorpo(prova) ||
    hashDoCorpo(caso.contato) !== hashDoCorpo(p.contato) ||
    (atribuir
      ? !!caso.dono
      : !caso.repor || caso.dono !== p.responsavel.id || caso.tarefa !== p.titulo)
  )
    throw new Impedimento(mudou);
  await semDisparo(c, atribuir ? ["lead.assigned", "lead.updated"] : ["task.created"]);
}

export async function atribuirVendedor(c: ContextoPlano, p: Atribuir, antes: () => Promise<void>) {
  const auth = await acesso(c, "crm_leads");
  if ((await resolverResponsavel(c, p.responsavel.nome)).id !== p.responsavel.id)
    throw new Impedimento(mudou);
  await revalidarCorrecao(c, p);
  if (await requireSupportWrite()) throw new Impedimento("Sem permissão para esta operação.");
  const { updateLeadHandler } = await import("@/app/api/v1/leads/_handler");
  const { updateLeadSchema } = await import("@/lib/schemas/leads");
  const { versao, etapa, funil, negocio } = p.prova;
  await antes();
  try {
    await updateLeadHandler(
      c.db,
      {
        organization_id: c.org,
        actor: { type: "user", id: c.usuario, role: auth.org.role },
        requestId: p.operacao,
        idioma: auth.user.idioma,
      },
      negocio,
      updateLeadSchema.parse({ owner_user_id: p.responsavel.id }),
      { revisaoSemDono: { versao, etapa, funil, contato: p.contato.id } },
    );
  } catch (e) {
    if (e instanceof ApiError && e.status < 500) throw new Impedimento(mudou);
    throw e;
  }
}
export async function conferirVendedor(c: ContextoPlano, p: Atribuir) {
  await acesso(c, "crm_leads");
  await acesso(c, "contacts");
  await acesso(c, "pipelines");
  const { data } = await c.db
    .from("crm_leads")
    .select("updated_at,contato:contacts!contact_id(is_personal,is_anonymized,is_merged_into)")
    .eq("organization_id", c.org)
    .eq("id", p.prova.negocio)
    .eq("pipeline_id", p.prova.funil)
    .eq("contact_id", p.contato.id)
    .eq("owner_user_id", p.responsavel.id)
    .eq("owner_kind", "user")
    .is("owner_agent_id", null)
    .maybeSingle()
    .throwOnError();
  if (
    !data?.contato ||
    data.contato.is_personal ||
    data.contato.is_anonymized ||
    data.contato.is_merged_into
  )
    throw new Impedimento(mudou);
  const { id } = await reciboDaOperacao(c, p.operacao, "crm_lead", "lead.updated", p.prova.negocio);
  return { id, versao: data.updated_at };
}
