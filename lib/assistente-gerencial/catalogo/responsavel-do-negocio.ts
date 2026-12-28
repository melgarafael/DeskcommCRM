import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { updateLeadHandler } from "@/app/api/v1/leads/_handler";
import { ApiError } from "@/lib/api/types";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { montarRevisao } from "./plano";
import { catalogoDoOperador } from "./catalogo-do-operador";
import { membrosDaEquipe } from "./fila-do-operador";
import {
  acesso,
  Impedimento,
  mudou,
  semDisparo,
  unico,
  type ContextoPlano,
} from "./preparar-plano";
import { reciboDaOperacao } from "../recibo-do-operador";
import { examinarNegocio, localizarNegocio } from "./rotina-do-negocio";
import type {
  pedidoResponsavelDoNegocio,
  PassoResponsavelDoNegocio,
} from "./responsavel-do-negocio-schema";

async function preparar(c: ContextoPlano, pedido: z.infer<typeof pedidoResponsavelDoNegocio>) {
  const { responsavel, substituir, ...alvo } = pedido;
  const { x, diagnostico } = await examinarNegocio(c, alvo);
  if (
    x.status !== "open" ||
    x.owner_agent_id ||
    (x.owner_user_id && (alvo.regra || !substituir)) ||
    (!x.owner_user_id && substituir)
  )
    throw new Impedimento("Escolha um negócio aberto que ainda não tenha responsável.");
  if (alvo.regra && !diagnostico)
    throw new Impedimento(
      "O histórico não confirma essa correção. Confira o evento e a atribuição da regra.",
    );
  const equipe = await membrosDaEquipe(c);
  const anterior = substituir
    ? unico(
        equipe.filter(
          (m) =>
            m.full_name?.trim().localeCompare(substituir, "pt-BR", { sensitivity: "accent" }) === 0,
        ),
        "Confirme o nome do vendedor atual.",
      )
    : null;
  if (anterior && anterior.user_id !== x.owner_user_id) throw new Impedimento(mudou);
  const pessoa = unico(
    equipe.filter(
      (m) =>
        m.full_name?.trim().localeCompare(responsavel, "pt-BR", { sensitivity: "accent" }) === 0,
    ),
    "Escolha uma única pessoa ativa da equipe pelo nome.",
  );
  if (anterior?.user_id === pessoa.user_id)
    throw new Impedimento("A pessoa já é responsável por este negócio.");
  await semDisparo(c, ["lead.assigned", "lead.updated"]);
  return {
    alvo,
    id: x.id,
    titulo: x.title,
    pessoa: x.pessoa,
    fichaId: x.contact_id,
    funil: x.pipeline_id,
    etapa: x.stage_id,
    versao: x.updated_at,
    ...(anterior ? { anterior: { id: anterior.user_id, nome: anterior.full_name! } } : {}),
    usuario: pessoa.user_id,
    nome: pessoa.full_name!,
    diagnostico,
  };
}
export async function proporResponsavelDoNegocio(
  c: ContextoPlano,
  pedido: z.infer<typeof pedidoResponsavelDoNegocio>,
) {
  if (!(await catalogoDoOperador(c)).some((o) => o.id === "responsavel_do_negocio"))
    throw new Impedimento("Sem permissão para esta operação.");
  const passo: PassoResponsavelDoNegocio = {
    tipo: "responsavel_do_negocio",
    operacao: randomUUID(),
    ...(await preparar(c, pedido)),
  };
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    via_catalogo: true,
    fuso: "UTC",
    publico: null,
    vence: new Date(Date.now() + 900000).toISOString(),
    passos: [passo],
    conferidos: [],
  });
}
export async function revisarResponsavelDoNegocio(c: ContextoPlano, p: PassoResponsavelDoNegocio) {
  const atual = await preparar(c, { ...p.alvo, responsavel: p.nome, substituir: p.anterior?.nome });
  if (
    atual.id !== p.id ||
    atual.anterior?.id !== p.anterior?.id ||
    atual.anterior?.nome !== p.anterior?.nome ||
    atual.titulo !== p.titulo ||
    atual.pessoa !== p.pessoa ||
    atual.fichaId !== p.fichaId ||
    atual.funil !== p.funil ||
    atual.etapa !== p.etapa ||
    atual.versao !== p.versao ||
    atual.usuario !== p.usuario ||
    atual.nome !== p.nome ||
    atual.diagnostico?.regra !== p.diagnostico?.regra ||
    atual.diagnostico?.versao !== p.diagnostico?.versao ||
    atual.diagnostico?.evento !== p.diagnostico?.evento
  )
    throw new Impedimento(mudou);
}
export async function atribuirResponsavel(
  c: ContextoPlano,
  p: PassoResponsavelDoNegocio,
  antes: () => Promise<void>,
) {
  await revisarResponsavelDoNegocio(c, p);
  const auth = await acesso(c, "crm_leads");
  if (await requireSupportWrite()) throw new Impedimento("Sem permissão para esta operação.");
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
      p.id,
      { owner_user_id: p.usuario },
      {
        revisaoSemDono: {
          versao: p.versao,
          contato: p.fichaId,
          etapa: p.etapa,
          funil: p.funil,
          ...(p.anterior ? { vendedorAnterior: p.anterior.id } : {}),
        },
      },
    );
  } catch (e) {
    if (e instanceof ApiError && [403, 404, 409, 422].includes(e.status))
      throw new Impedimento(mudou);
    throw e;
  }
}
export async function conferirResponsavelDoNegocio(c: ContextoPlano, p: PassoResponsavelDoNegocio) {
  const x = await localizarNegocio(c, { id: p.id });
  if (
    x.stage_id !== p.etapa ||
    x.status !== "open" ||
    x.contact_id !== p.fichaId ||
    x.pipeline_id !== p.funil ||
    x.owner_user_id !== p.usuario ||
    x.owner_agent_id ||
    x.updated_at === p.versao
  )
    throw new Impedimento(mudou);
  return reciboDaOperacao(c, p.operacao, "crm_lead", "lead.updated", p.id);
}
