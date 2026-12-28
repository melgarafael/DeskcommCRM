import "server-only";
import { query, queryOne } from "@/lib/db";
import { audit } from "@/lib/audit";
import { assinarPlano, planoValido } from "./assinatura-do-plano";
import { avancar, incerto, revisarPendentes } from "./executar-plano";
import { planoAssinado, type Plano } from "./plano";
import { Impedimento, type ContextoPlano } from "./preparar-plano";

const escopo = "organization_id=$1 and user_id=$2 and plan_id=$3 and expires_at>now()";
const indisponivel = "Esta revisão não está disponível. Consulte as revisões salvas.";
const pendente = "Há um passo pendente de conferência. Confira o resultado antes de continuar.";
type Registro = {
  plan: Plano;
  state: "ready" | "checking" | "done" | "cancelled";
  expires_at: Date;
};

async function ler(c: ContextoPlano, id: string) {
  const r = await queryOne<Registro>(
    `select plan,state,expires_at from public.assistant_plan_progress where ${escopo}`,
    [c.org, c.usuario, id],
  );
  if (!r || r.state === "cancelled") throw new Impedimento(indisponivel);
  // O JSONB não preserva a ordem de chaves usada pela assinatura.
  r.plan = planoAssinado.parse(r.plan);
  if (
    r.plan.dados.org !== c.org ||
    r.plan.dados.usuario !== c.usuario ||
    r.plan.dados.id !== id ||
    assinarPlano(r.plan.dados).assinatura !== r.plan.assinatura
  )
    throw new Impedimento(indisponivel);
  return r;
}
async function iniciar(c: ContextoPlano, p: Plano) {
  if (!planoValido(p, c.org, c.usuario) || (!p.dados.catalogo && p.dados.passos.length < 2))
    throw new Impedimento(indisponivel);
  if (p.dados.conferidos.length) return;
  await query(
    "insert into public.assistant_plan_progress(organization_id,user_id,plan_id,plan,state) values ($1,$2,$3,$4,$5) on conflict do nothing",
    [c.org, c.usuario, p.dados.id, p, "ready"],
  );
}

export function listarProgresso(c: ContextoPlano) {
  // Só contagens e datas. O conteúdo exige conferir novamente o acesso a cada recurso.
  return query<{
    id: string;
    salvos: number;
    total: number;
    inicio: string;
    incerto: boolean;
    concluido: boolean;
    encerrado: boolean;
  }>(
    `select plan_id as id,jsonb_array_length(plan->'dados'->'conferidos') as salvos,
      jsonb_array_length(plan->'dados'->'passos') as total,
      expires_at-interval '7 days' as inicio, state='checking' as incerto, state='done' as concluido, state='cancelled' as encerrado
      from public.assistant_plan_progress where organization_id=$1 and user_id=$2 and expires_at>now() and plan ? 'dados'
      order by (state in ('done','cancelled')),expires_at desc,plan_id`,
    [c.org, c.usuario],
  );
}

// Se a resposta se perdeu, uma falha na releitura não prova que nada foi salvo.
// Não devolva conteúdo cuja permissão ou versão não pôde ser confirmada.
async function relerRevisao(c: ContextoPlano, r: Registro, renovar: boolean) {
  try {
    return await revisarPendentes(c, r.plan.dados, r.state === "checking", renovar);
  } catch (erro) {
    if (r.state === "checking" || !renovar) throw new Impedimento(incerto);
    throw erro;
  }
}

export async function retomarPlano(c: ContextoPlano, id: string) {
  const r = await ler(c, id);
  const passos = await relerRevisao(c, r, true);
  const alterados = passos.flatMap((p, i) =>
    JSON.stringify(p) === JSON.stringify(r.plan.dados.passos[i]) ? [] : [i + 1],
  );
  if (r.state === "done" || (!alterados.length && Date.parse(r.plan.dados.vence) > Date.now()))
    return { plano: r.plan, incerto: r.state === "checking" };
  const vence = new Date(Math.min(Date.now() + 15 * 60000, r.expires_at.getTime())).toISOString();
  const plano = assinarPlano({ ...r.plan.dados, passos, vence });
  const ok = await queryOne(
    `update public.assistant_plan_progress set plan=$6 where ${escopo} and plan->>'assinatura'=$4 and state=$5 returning plan_id`,
    [c.org, c.usuario, id, r.plan.assinatura, r.state, plano],
  );
  if (!ok) throw new Impedimento(indisponivel);
  await audit({
    action: "assistant.plan_reviewed",
    actorUserId: c.usuario,
    organizationId: c.org,
    resourceType: "assistant_plan",
    resourceId: id,
    requestId: c.requestId,
    metadata: { passos_atualizados: alterados },
  });
  return { plano, incerto: r.state === "checking", alterados };
}

export async function cancelarPlano(c: ContextoPlano, id: string, primeira?: Plano) {
  let linha;
  if (primeira) {
    if (
      primeira.dados.id !== id ||
      !planoValido(primeira, c.org, c.usuario) ||
      (!primeira.dados.catalogo && primeira.dados.passos.length < 2)
    )
      throw new Impedimento(indisponivel);
    // Antes do primeiro aceite, basta invalidar o ID para as outras abas.
    // Não armazenar os nomes ou o conteúdo de uma proposta recusada.
    if (!primeira.dados.conferidos.length)
      linha = await queryOne(
        "insert into public.assistant_plan_progress(organization_id,user_id,plan_id,plan,state) values ($1,$2,$3,'{}','cancelled') on conflict do nothing returning plan_id",
        [c.org, c.usuario, id],
      );
  }
  linha ??= await queryOne(
    `update public.assistant_plan_progress set state='cancelled' where ${escopo} and state in ('checking','ready') returning plan_id`,
    [c.org, c.usuario, id],
  );
  if (!linha) {
    const encerrado = await queryOne(
      `select plan_id from public.assistant_plan_progress where ${escopo} and state='cancelled'`,
      [c.org, c.usuario, id],
    );
    if (encerrado) return;
    throw new Impedimento(indisponivel);
  }
  await audit({
    action: "assistant.plan_cancelled",
    actorUserId: c.usuario,
    organizationId: c.org,
    resourceType: "assistant_plan",
    resourceId: id,
    requestId: c.requestId,
  });
}

export async function avancarPersistido(
  c: ContextoPlano,
  p: Plano,
  confirmar: boolean,
  origem: string,
) {
  if (!planoValido(p, c.org, c.usuario) || (!p.dados.catalogo && p.dados.passos.length < 2))
    throw new Impedimento(indisponivel);
  // Uma primeira confirmação recusada não pode deixar uma revisão fantasma na lista.
  const primeira = confirmar && p.dados.conferidos.length === 0;
  if (primeira) {
    await revisarPendentes(c, p.dados, false);
    await iniciar(c, p);
  }
  const id = p.dados.id,
    r = await ler(c, id);
  if (!confirmar && r.plan.dados.conferidos.length === p.dados.conferidos.length + 1) {
    await relerRevisao(c, r, false);
    return r.plan;
  }
  if (r.plan.assinatura !== p.assinatura || r.state === "done") throw new Impedimento(indisponivel);
  if (confirmar) {
    if (r.state === "checking") throw new Impedimento(pendente);
    if (!primeira) await revisarPendentes(c, p.dados, false);
    // O marcador é confirmado no banco ANTES da rota nativa. Uma queda daqui em diante permite somente releitura.
    const marcado = await queryOne(
      `update public.assistant_plan_progress set state='checking' where ${escopo} and state='ready' and plan->>'assinatura'=$4 returning plan_id`,
      [c.org, c.usuario, id, p.assinatura],
    );
    if (!marcado) throw new Impedimento(pendente);
  } else if (r.state !== "checking") throw new Impedimento(indisponivel);
  const resultado = await avancar(c, p.dados, confirmar, origem);
  const completo = resultado.dados.conferidos.length === resultado.dados.passos.length;
  const salvo = await queryOne<{ state: Registro["state"] }>(
    `update public.assistant_plan_progress
     set plan=$5,state=case when state='cancelled' then state else $6 end
     where ${escopo} and plan->>'assinatura'=$4 and state in ('checking','cancelled') returning state`,
    [c.org, c.usuario, id, p.assinatura, resultado, completo ? "done" : "ready"],
  );
  if (!salvo || salvo.state === "cancelled") throw new Impedimento(incerto);
  await audit({
    action: "assistant.plan_step_verified",
    actorUserId: c.usuario,
    organizationId: c.org,
    resourceType: "assistant_plan",
    resourceId: id,
    requestId: c.requestId,
    metadata: { passos_conferidos: resultado.dados.conferidos.length },
  });
  return resultado;
}
