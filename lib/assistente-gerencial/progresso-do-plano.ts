import { guardaProgresso } from "@/lib/assistente-gerencial/janelas-do-plano";
import "server-only";
import { correspondeAoRecibo, idDaContinuacao, proximaParte } from "./coordenar-jornada";
import { query, queryOne } from "@/lib/db";
import { audit } from "@/lib/audit";
import { assinarPlano, planoValido } from "./assinatura-do-plano";
import { avancar, incerto, revisarPendentes } from "./executar-plano";
import { temProxima } from "./jornada";
import { planoAssinado, type Plano, type SaldoDoPedido } from "./plano";
import { Impedimento, type ContextoPlano } from "./preparar-plano";

const escopo = "organization_id=$1 and user_id=$2 and plan_id=$3 and expires_at>now()";
const indisponivel = "Esta revisão não está disponível. Consulte as revisões salvas.";
const pendente = "Há um passo pendente de conferência. Confira o resultado antes de continuar.";
type Registro = {
  plan: Plano;
  state: "ready" | "checking" | "done" | "cancelled";
  expires_at: Date;
};

async function buscar(c: ContextoPlano, id: string) {
  const r = await queryOne<Registro>(
    `select plan,state,expires_at from public.assistant_plan_progress where ${escopo}`,
    [c.org, c.usuario, id],
  );
  if (!r) return null;
  if (r.state === "cancelled") throw new Impedimento(indisponivel);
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
async function ler(c: ContextoPlano, id: string) {
  const r = await buscar(c, id);
  if (!r) throw new Impedimento(indisponivel);
  return r;
}
// O saldo só compara recibos emitidos pelo servidor. Nenhum conteúdo da
// conversa decide se um efeito ocorreu. A confirmação recém-gravada continua
// válida mesmo se a releitura de outro grupo falhar.
export async function conferirResultado(c: ContextoPlano, plano: Plano): Promise<SaldoDoPedido> {
  const d = plano.dados;
  if (d.org !== c.org || d.usuario !== c.usuario || d.conferidos.length !== d.passos.length)
    return "rever";
  const comAviso = (p: Plano) =>
    p.dados.conferidos.some((r) => r.avisos?.length || r.previa?.bloqueada);
  if (comAviso(plano)) return "rever";
  try {
    if (d.revisoes_do_pedido) {
      const ids = d.revisoes_do_pedido;
      if (d.jornada || !ids.includes(d.id) || new Set(ids).size !== ids.length) return "rever";
      let pendente = false;
      for (const id of ids) {
        if (id === d.id) continue;
        const outro = await buscar(c, id);
        if (!outro || outro.state === "ready") {
          pendente = true;
          continue;
        }
        if (
          outro.state !== "done" ||
          comAviso(outro.plan) ||
          outro.plan.dados.conferidos.length !== outro.plan.dados.passos.length ||
          JSON.stringify(outro.plan.dados.revisoes_do_pedido) !== JSON.stringify(ids)
        )
          return "rever";
        await revisarPendentes(c, outro.plan.dados, false);
      }
      return pendente ? "pendente" : "conferido";
    }
    let parte = d.jornada;
    while (parte?.anterior) {
      const anterior = await ler(c, parte.anterior);
      if (
        anterior.state !== "done" ||
        comAviso(anterior.plan) ||
        !correspondeAoRecibo(proximaParte(anterior.plan).jornada, parte)
      )
        return "rever";
      await revisarPendentes(c, anterior.plan.dados, false);
      parte = anterior.plan.dados.jornada;
    }
    return temProxima(d.jornada) ? "proxima" : "conferido";
  } catch {
    return "rever";
  }
}

// A aba fornece somente o ID. O comprovante, o objetivo e a próxima parte
// vêm da revisão assinada da sessão. Nunca renovar uma dependência incerta.
export async function continuarJornada(c: ContextoPlano, anterior: string) {
  const r = await ler(c, anterior);
  if (r.state !== "done") throw new Impedimento(pendente);
  const proxima = proximaParte(r.plan);
  const filho = idDaContinuacao(c.org, c.usuario, anterior);
  const iniciado = await queryOne(
    `select plan_id from public.assistant_plan_progress where ${escopo}`,
    [c.org, c.usuario, filho],
  );
  if (iniciado) throw new Impedimento(indisponivel);
  await revisarPendentes(c, r.plan.dados, false);
  if ((await conferirResultado(c, r.plan)) !== "proxima") throw new Impedimento(pendente);
  return proxima;
}

// Apenas a revisão escolhida pode sair de ready. Uma confirmação concorrente
// nunca sobrescreve uma revisão retomada, encerrada ou já concluída.
async function salvarConjunto(c: ContextoPlano, p: Plano, outras: Plano[]) {
  const ids = p.dados.revisoes_do_pedido;
  const conjunto = [p, ...outras];
  if (
    !ids ||
    ids.length !== conjunto.length ||
    new Set(conjunto.map((q) => q.dados.id)).size !== ids.length ||
    conjunto.some(
      (q) =>
        !ids.includes(q.dados.id) ||
        !q.dados.catalogo ||
        q.dados.jornada ||
        q.dados.conferidos.length ||
        JSON.stringify(q.dados.revisoes_do_pedido) !== JSON.stringify(ids) ||
        !planoValido(q, c.org, c.usuario),
    )
  )
    throw new Impedimento(indisponivel);
  for (const outra of outras) await revisarPendentes(c, outra.dados, false);
  await query(
    `insert into public.assistant_plan_progress(organization_id,user_id,plan_id,plan,state)
      select $1,$2,(item->'dados'->>'id')::uuid,item,'ready'
      from jsonb_array_elements($3::jsonb) item order by 3 on conflict do nothing`,
    [c.org, c.usuario, JSON.stringify(conjunto)],
  );
}

async function iniciar(c: ContextoPlano, p: Plano) {
  if (!planoValido(p, c.org, c.usuario) || !guardaProgresso(p.dados))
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
    parte?: number | null;
    partes?: number | null;
    total: number;
    inicio: string;
    incerto: boolean;
    concluido: boolean;
    encerrado: boolean;
  }>(
    `select plan_id as id,jsonb_array_length(plan->'dados'->'conferidos') as salvos,
      jsonb_array_length(plan->'dados'->'passos') as total,
      array_position(array(select jsonb_array_elements_text(plan->'dados'->'revisoes_do_pedido')),plan_id::text) as parte,
      jsonb_array_length(plan->'dados'->'revisoes_do_pedido') as partes,
      expires_at-interval '7 days' as inicio, state='checking' as incerto, state='done' as concluido, state='cancelled' as encerrado
      from public.assistant_plan_progress where organization_id=$1 and user_id=$2 and expires_at>now() and plan ? 'dados'
      order by (state in ('done','cancelled')),expires_at desc,parte,plan_id`,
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

export async function retomarPlano(
  c: ContextoPlano,
  id: string,
): Promise<{ plano: Plano; incerto: boolean; saldo?: SaldoDoPedido; alterados?: number[] }> {
  const r = await ler(c, id);
  const passos = await relerRevisao(c, r, true);
  const alterados = passos.flatMap((p, i) =>
    JSON.stringify(p) === JSON.stringify(r.plan.dados.passos[i]) ? [] : [i + 1],
  );
  if (r.state === "done")
    return { plano: r.plan, incerto: false, saldo: await conferirResultado(c, r.plan) };
  if (!alterados.length && Date.parse(r.plan.dados.vence) > Date.now()) {
    if (r.state === "checking" && permiteRecuperar(r.plan)) {
      // A aba anterior pode ter caído após a gravação na rota nativa.
      // Consultar um único passo, sem confirmar nem prosseguir em nome da pessoa.
      const resultado = await relerPasso(c, r.plan);
      if (resultado) {
        const plano = await guardarConferencia(c, r.plan, resultado, true);
        const fim = plano.dados.conferidos.length === plano.dados.passos.length;
        return { plano, incerto: false, ...(fim && { saldo: await conferirResultado(c, plano) }) };
      }
    }
    return { plano: r.plan, incerto: r.state === "checking" };
  }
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
      !guardaProgresso(primeira.dados)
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
  outras?: Plano[],
) {
  if (!planoValido(p, c.org, c.usuario) || !guardaProgresso(p.dados))
    throw new Impedimento(indisponivel);
  // Uma primeira confirmação recusada não pode deixar uma revisão fantasma na lista.
  const primeira = confirmar && p.dados.conferidos.length === 0;
  if (outras && !primeira) throw new Impedimento(indisponivel);
  if (primeira) {
    if (p.dados.jornada?.anterior) {
      const { jornada } = await continuarJornada(c, p.dados.jornada.anterior);
      if (!correspondeAoRecibo(jornada, p.dados.jornada)) throw new Impedimento(indisponivel);
    }
    await revisarPendentes(c, p.dados, false);
    if (outras) await salvarConjunto(c, p, outras);
    else await iniciar(c, p);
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
  return guardarConferencia(c, p, resultado, !confirmar);
}

// Negócio e tarefa exigem o recibo da rota nativa. O rascunho tem ID
// pré-assinado e sua releitura compara a configuração completa.
function permiteRecuperar(p: Plano) {
  const passo = p.dados.passos[p.dados.conferidos.length];
  const alvo = passo?.tipo === "catalogo" ? passo.acao : passo;
  return (
    passo?.tipo === "modelos_de_tarefas" ||
    passo?.tipo === "etiqueta" ||
    passo?.tipo === "aplicar_modelo" ||
    passo?.tipo === "ajuste" ||
    passo?.tipo === "implantacao" ||
    alvo?.tipo === "negocio" ||
    alvo?.tipo === "tarefa" ||
    alvo?.tipo === "rascunho"
  );
}

async function relerPasso(c: ContextoPlano, p: Plano) {
  try {
    return await avancar(c, p.dados, false, "http://localhost");
  } catch (erro) {
    // Sem prova a revisão permanece incerta. A abertura já revalidou os
    // acessos em revisarPendentes. Nunca converter a falta em autorização.
    if (erro instanceof Impedimento || (erro instanceof Error && erro.message === incerto))
      return null;
    throw erro;
  }
}

async function guardarConferencia(c: ContextoPlano, p: Plano, resultado: Plano, consulta: boolean) {
  const id = p.dados.id;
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
    metadata: { passos_conferidos: resultado.dados.conferidos.length, somente_consulta: consulta },
  });
  return resultado;
}
