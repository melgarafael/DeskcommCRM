import "server-only";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { randomUUID } from "node:crypto";
import { resolveStageWindow } from "@/lib/leads/risk-radar";
import { recusouAtendimentoAutomatizado } from "@/lib/lgpd/recusa-registrada";
import { criaRetornoDbSupabase } from "@/lib/followup/retorno-crm";
import { resolveJanelaDeRetorno } from "@/lib/followup/janela";
import { validaInstanteDoRetorno } from "@/lib/followup/retorno";
import { createAdminClient } from "@/lib/supabase/admin";
import { chaveDoPasso } from "../assinatura-do-plano";
import { montarRevisao } from "./plano";
import { catalogoDoOperador } from "./catalogo-do-operador";
import { acesso, type ContextoPlano } from "./preparar-plano";
import { exigirRegistro as exigir, lerAlvo, lerNegocio, negado } from "./leitura-do-registro";
import { alvoConsultado, type FontesOperacao } from "./leitura-da-operacao";
import { idDaConversa, type FontesInbox } from "./leitura-do-apoio";
import { conversaVisivel } from "./fila-do-operador";
import { passoOperacao, type PassoOperacao, type PedidoOperacao } from "./operacao-ia-schema";

type Efeito = PassoOperacao["efeito"];
export async function fichaVisivel(c: ContextoPlano, id: string) {
  await acesso(c, "contacts");
  const { data } = await c.db
    .from("contacts")
    .select("id,name,display_name,is_blocked,force_human,ai_opt_out,consent,updated_at")
    .eq("organization_id", c.org)
    .eq("id", id)
    .eq("is_personal", false)
    .eq("is_anonymized", false)
    .is("is_merged_into", null)
    .maybeSingle()
    .throwOnError();
  exigir(data, "Confira a ficha comercial.");
  return data;
}
async function janela(c: ContextoPlano, id: string) {
  const lead = await lerNegocio(c, id);
  exigir(lead.status === "open", "Selecione um negócio aberto.");
  const { data } = await c.db
    .from("crm_stages")
    .select("expected_duration_hours")
    .eq("organization_id", c.org)
    .eq("pipeline_id", lead.pipeline_id)
    .eq("id", lead.stage_id)
    .maybeSingle()
    .throwOnError();
  exigir(data);
  return resolveStageWindow(data).coldHours;
}
async function montar(c: ContextoPlano, q: PedidoOperacao, f: FontesOperacao, inbox: FontesInbox) {
  if ("conversa" in q) {
    const id = idDaConversa(inbox, q.conversa);
    const v = await conversaVisivel(c, id);
    exigir(v.contact_id && !v.is_group, "Escolha uma conversa individual.");
    const contato = await fichaVisivel(c, v.contact_id);
    return {
      id,
      fichaId: v.contact_id,
      pessoa: nomeDoContato(contato) ?? v.channel,
      assinatura: chaveDoPasso(c.org, "comando_ia", [v, contato]),
      efeito: {
        acao: q.acao,
        canal: v.channel,
        dono: v.assigned_to_user_id,
        atendente: v.assigned_to_user_name,
        trava: contato.force_human === true,
      },
    };
  }
  if (q.acao === "sugerir_reativacao") {
    const a = await alvoConsultado(c, f, q.negocio, "negocio");
    return {
      id: a.id,
      fichaId: a.ficha,
      pessoa: a.pessoa,
      assinatura: a.assinatura,
      efeito: { acao: q.acao, titulo: a.nome, horas: await janela(c, a.id) },
    };
  }
  const a = await alvoConsultado(c, f, q.contato, "contato");
  const base = { id: a.id, fichaId: a.id, pessoa: a.pessoa, assinatura: a.assinatura };
  if (q.acao === "iniciar_fluxo") {
    const fluxo = f.fluxos.get(q.fluxo);
    exigir(fluxo, "Liste os acompanhamentos publicados antes de escolher.");
    return { ...base, efeito: { acao: q.acao, fluxo } };
  }
  if (q.acao === "cancelar_retorno") {
    const alvo = f.retornos.get(q.retorno);
    exigir(alvo?.contato === a.id, "Consulte os retornos desta pessoa primeiro.");
    const r = await criaRetornoDbSupabase(createAdminClient()).buscaPorId(c.org, alvo.id);
    exigir(
      r &&
        r.contactId === a.id &&
        r.situacao === "agendado" &&
        alvo.assinatura === chaveDoPasso(c.org, "retorno", r),
    );
    return {
      ...base,
      efeito: {
        acao: q.acao,
        retorno: r.id,
        quando: r.quando,
        assunto: r.motivo,
        motivo: q.motivo,
      },
    };
  }
  exigir(
    (q.quando === null) !== (q.em_horas === null),
    "Diga o horário exato ou em quantas horas devo agendar.",
  );
  const quando = q.quando ?? new Date(Date.now() + q.em_horas! * 3600000).toISOString();
  return { ...base, efeito: { acao: q.acao, quando, motivo: q.motivo, promessa: q.promessa } };
}
export async function proporOperacao(
  c: ContextoPlano,
  q: PedidoOperacao,
  f: FontesOperacao,
  inbox: FontesInbox,
) {
  exigir(
    (await catalogoDoOperador(c)).some((o) => o.id === q.acao),
    negado,
  );
  if ("contato" in q) await acesso(c, "followup_flows");
  const p = passoOperacao.parse({
    tipo: "operacao_ia",
    operacao: randomUUID(),
    ...(await montar(c, q, f, inbox)),
  });
  await revisarOperacao(c, p);
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    via_catalogo: true,
    publico: null,
    fuso: "UTC",
    vence: new Date(Date.now() + 300000).toISOString(),
    passos: [p],
    conferidos: [],
  });
}
export async function autorizarOperacao(c: ContextoPlano, e: Efeito) {
  return acesso(
    c,
    "canal" in e
      ? "conversations"
      : e.acao === "sugerir_reativacao"
        ? "crm_leads"
        : "followup_flows",
  );
}
export async function revisarOperacao(c: ContextoPlano, p: PassoOperacao) {
  const e = p.efeito;
  const auth = await autorizarOperacao(c, e);
  const contato = await fichaVisivel(c, p.fichaId);
  if (e.acao !== "pausar_ia" && e.acao !== "cancelar_retorno") {
    exigir(
      !contato.is_blocked &&
        !contato.ai_opt_out &&
        !recusouAtendimentoAutomatizado(contato.consent),
      "Esta ficha não permite atendimento automático.",
    );
  }
  if ("canal" in e) {
    const v = await conversaVisivel(c, p.id);
    exigir(
      !v.is_group &&
        v.contact_id === p.fichaId &&
        v.assigned_to_user_id === e.dono &&
        chaveDoPasso(c.org, "comando_ia", [v, contato]) === p.assinatura,
    );
    exigir(!["closed", "archived"].includes(v.status), "A conversa está encerrada.");
    if (e.acao === "pausar_ia")
      exigir(v.bot_silenced_until !== "infinity", "A IA já está pausada.");
    else if (e.acao === "retirar_pausa") {
      exigir(
        !e.dono && !e.trava,
        "Há atendimento humano. Confirme se deseja devolvê-lo ao automático.",
      );
      exigir(v.bot_silenced_until, "Não há pausa para retirar.");
    } else exigir(e.dono || e.trava, "Não encontrei um atendimento humano para devolver.");
    return auth;
  }
  const { alvo } = await lerAlvo(c, e.acao === "sugerir_reativacao" ? "negocio" : "contato", p.id);
  exigir(alvo.assinatura === p.assinatura && alvo.ficha === p.fichaId);
  const admin = createAdminClient();
  if (e.acao === "sugerir_reativacao") {
    exigir((await janela(c, p.id)) === e.horas);
    const { data } = await admin
      .from("crm_lead_reactivations")
      .select("id")
      .eq("organization_id", c.org)
      .eq("lead_id", p.id)
      .eq("status", "pending")
      .limit(1)
      .throwOnError();
    exigir(!data.length, "Já existe uma sugestão aguardando decisão.");
  } else if (e.acao === "iniciar_fluxo") {
    const { data } = await c.db
      .from("followup_flow_pointers")
      .select("name,active_version_id")
      .eq("organization_id", c.org)
      .eq("id", e.fluxo.id)
      .eq("surface", "followup")
      .eq("status", "active")
      .maybeSingle()
      .throwOnError();
    exigir(data?.name === e.fluxo.nome && data.active_version_id === e.fluxo.versao);
    const { data: ativos } = await admin
      .from("followup_enrollments")
      .select("id")
      .eq("organization_id", c.org)
      .eq("contact_id", p.fichaId)
      .eq("pointer_id", e.fluxo.id)
      .in("status", ["active", "paused", "waiting_reply"])
      .limit(1)
      .throwOnError();
    exigir(!ativos.length, "Confira a inscrição existente antes de iniciar outra.");
  } else if (e.acao === "agendar_retorno") {
    exigir(
      validaInstanteDoRetorno(e.quando, new Date(), resolveJanelaDeRetorno(process.env)).ok,
      "Confira o prazo permitido para o retorno.",
    );
    exigir(
      !(await criaRetornoDbSupabase(admin).buscaRetornoVivo(c.org, p.fichaId)),
      "Esta pessoa já tem um retorno marcado.",
    );
  } else if (e.acao === "cancelar_retorno") {
    const r = await criaRetornoDbSupabase(admin).buscaPorId(c.org, e.retorno);
    exigir(
      r?.contactId === p.fichaId &&
        r.situacao === "agendado" &&
        r.quando === e.quando &&
        r.motivo === e.assunto,
    );
  }
  return auth;
}
