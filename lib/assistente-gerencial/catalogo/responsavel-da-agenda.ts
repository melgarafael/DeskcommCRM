import "server-only";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { GET as listarPessoas } from "@/app/api/v1/agenda/pessoas/route";
import { alterarSchema, alterarTipoDeAgendamento } from "@/lib/agenda/tipos-de-agendamento";
import { gradeConferida } from "../grade-do-operador";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { montarRevisao } from "./plano";
import { catalogoDoOperador } from "./catalogo-do-operador";
import { acesso, Impedimento, mudou, termo, unico, type ContextoPlano } from "./preparar-plano";
import type { PassoResponsavel } from "./agenda-do-operador-schema";

export async function pessoasDaAgenda() {
  const res = await listarPessoas(new NextRequest("http://localhost/api/v1/agenda/pessoas"));
  if (!res.ok) throw new Impedimento("Não foi possível conferir o responsável.");
  const lista: { user_id: string; display_label: string }[] = (await res.json()).data;
  return lista;
}
export async function tipoDaAgenda(c: ContextoPlano, alvo: { id: string } | { nome: string }) {
  await acesso(c, "calendar_event_types");
  let q = c.db
    .from("calendar_event_types")
    .select(
      "id,name,updated_at,default_owner_user_id,service_enabled,external_provider,duration_minutes,requires_confirmation",
    )
    .eq("organization_id", c.org)
    .eq("is_active", true);
  q = "id" in alvo ? q.eq("id", alvo.id) : q.ilike("name", termo(alvo.nome));
  const { data } = await q.limit(2).throwOnError();
  return unico(data, "Identifique um único tipo de agendamento ativo.");
}
export function escolher(equipe: Awaited<ReturnType<typeof pessoasDaAgenda>>, nome: string) {
  return unico(
    equipe.filter(
      (p) =>
        p.display_label.trim().toLocaleLowerCase("pt-BR") ===
        nome.trim().toLocaleLowerCase("pt-BR"),
    ),
    "Identifique um único responsável ativo pelo nome que aparece na Agenda.",
  );
}
export async function consultarTipo(
  c: ContextoPlano,
  nome: string,
  periodo: { de: string; ate: string } | null,
  profissional?: string,
) {
  const x = await tipoDaAgenda(c, { nome });
  const equipe = await pessoasDaAgenda();
  const dono = profissional ? escolher(equipe, profissional).user_id : x.default_owner_user_id;
  const dados = {
    tipo: x.name,
    duracao_minutos: x.duration_minutes,
    responsavel: equipe.find((p) => p.user_id === dono)?.display_label ?? null,
  };
  if (!periodo) return dados;
  if (x.service_enabled || x.external_provider)
    throw new Impedimento("Confira os horários na agenda do serviço ou da integração.");
  const de = new Date(periodo.de),
    ate = new Date(periodo.ate);
  const r = await gradeConferida(c, {
    eventTypeId: x.id,
    ownerUserId: dono,
    de,
    ate,
  });
  return {
    ...dados,
    fuso: r.fusoDaRegra,
    livres: r.slots
      .slice(0, 30)
      .map((s) => ({ inicio: s.inicio.toISOString(), fim: s.fim.toISOString() })),
    parcial: r.slots.length > 30,
  };
}
export async function proporResponsavel(c: ContextoPlano, nome: string, responsavel: string) {
  if (!(await catalogoDoOperador(c)).some((o) => o.id === "responsavel_do_tipo"))
    throw new Impedimento("Sem permissão para esta operação.");
  const x = await tipoDaAgenda(c, { nome }),
    equipe = await pessoasDaAgenda(),
    novo = escolher(equipe, responsavel);
  if (x.service_enabled || x.external_provider)
    throw new Impedimento("Confira este tipo na Agenda do serviço responsável.");
  if (x.default_owner_user_id === novo.user_id)
    throw new Impedimento("Essa pessoa já é a responsável pelo tipo.");
  const anterior = equipe.find((p) => p.user_id === x.default_owner_user_id)?.display_label ?? null;
  if (x.default_owner_user_id && !anterior)
    throw new Impedimento("Confira o responsável atual no cadastro do tipo.");
  const p: PassoResponsavel = {
    tipo: "responsavel_do_tipo",
    id: x.id,
    operacao: randomUUID(),
    versao: x.updated_at,
    nome: x.name,
    anteriorId: x.default_owner_user_id,
    anterior,
    novoId: novo.user_id,
    novo: novo.display_label,
  };
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    via_catalogo: true,
    fuso: "UTC",
    publico: null,
    vence: new Date(Date.now() + 900000).toISOString(),
    passos: [p],
    conferidos: [],
  });
}
export async function revisarResponsavel(c: ContextoPlano, p: PassoResponsavel) {
  const x = await tipoDaAgenda(c, { id: p.id });
  if (
    x.updated_at !== p.versao ||
    x.name !== p.nome ||
    x.default_owner_user_id !== p.anteriorId ||
    x.external_provider ||
    x.service_enabled
  )
    throw new Impedimento(mudou);
  if (escolher(await pessoasDaAgenda(), p.novo).user_id !== p.novoId) throw new Impedimento(mudou);
}
export async function gravarResponsavel(
  c: ContextoPlano,
  p: PassoResponsavel,
  antes: () => Promise<void>,
) {
  await revisarResponsavel(c, p);
  const auth = await requireRole("manager", {
    requestId: c.requestId,
    resource: "calendar_event_types",
  });
  if (
    !auth.ok ||
    auth.org.orgId !== c.org ||
    auth.user.id !== c.usuario ||
    (await requireSupportWrite())
  )
    throw new Impedimento("Sem permissão para esta operação.");
  await antes();
  const r = await alterarTipoDeAgendamento(
    createAdminClient(),
    {
      organizationId: c.org,
      actor: { type: "user", id: c.usuario, role: auth.org.role },
      apiTokenId: null,
    },
    alterarSchema.parse({ id: p.id, default_owner_user_id: p.novoId }),
    { versao: p.versao, operacao: p.operacao },
  );
  if (!r.ok) throw new Impedimento(mudou);
}
export async function conferirResponsavel(c: ContextoPlano, p: PassoResponsavel) {
  const x = await tipoDaAgenda(c, { id: p.id });
  if (x.default_owner_user_id !== p.novoId) throw new Impedimento(mudou);
  const { data } = await createAdminClient()
    .from("api_audit_log")
    .select("created_at")
    .eq("organization_id", c.org)
    .eq("actor_user_id", c.usuario)
    .eq("request_id", p.operacao)
    .eq("resource_type", "calendar_event_types")
    .eq("resource_id", p.id)
    .eq("action", "agenda.tipo_alterado")
    .maybeSingle()
    .throwOnError();
  if (!data) throw new Impedimento("Confira a alteração no histórico da Agenda.");
  return { id: p.id, versao: data.created_at };
}
