import { revisarRegraComFluxo } from "./ativacao-com-acompanhamento";
export { regraInterna } from "./regra-interna";
import "server-only";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import type { DadosDoPlano, PedidoDePlano, Passo, corrigirTratamento } from "./plano";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import {
  acesso,
  termo,
  unico,
  parede,
  Impedimento,
  mudou,
  type ContextoPlano,
} from "../preparar-plano";
export { acesso, termo, unico, parede, Impedimento, mudou, type ContextoPlano };
import { destinoDaTarefa } from "./destino-da-tarefa";
import { montarRevisao } from "./plano";
type Comercial = Extract<Passo, { tipo: "negocio" }>;

export async function selecionar(
  c: ContextoPlano,
  grupo: NonNullable<DadosDoPlano["publico"]>,
  fuso: string,
  limite = 4,
) {
  await acesso(c, "contacts");
  function busca() {
    return c.db
      .from("contacts")
      .select("id,name,display_name,updated_at")
      .eq("organization_id", c.org)
      .eq("is_personal", false)
      .eq("is_anonymized", false)
      .is("is_merged_into", null);
  }
  const alvos: Extract<Passo, { tipo: "tratamento" }>["contato"][] = [];
  if (grupo.por === "nomes" || grupo.por === "cadastro") {
    for (const nome of grupo.por === "nomes" ? grupo.nomes : [grupo.nome]) {
      // Igualdade de nome sem curinga. Nunca escolher o primeiro homônimo.
      let consulta = busca().ilike("name", termo(nome));
      if (grupo.por === "cadastro")
        consulta = consulta.eq("email_normalized", grupo.email.toLowerCase());
      const { data } = await consulta.limit(2).throwOnError();
      if (data.length > 1)
        throw new Impedimento(
          "Há mais de uma ficha com esse nome. Qual é o e-mail cadastrado do contato?",
        );
      const alvo = unico(data, "Não identifiquei um único contato. Confira o nome no cadastro.");
      alvos.push({ id: alvo.id, nome: nomeDoContato(alvo) ?? "", versao: alvo.updated_at });
    }
  } else {
    let consulta = busca().contains("tags", [grupo.etiqueta]);
    if ("selecionados" in grupo) consulta = consulta.in("id", grupo.selecionados);
    if (grupo.dia_do_cadastro) {
      const dia = grupo.dia_do_cadastro;
      const seguinte = new Date(Date.parse(dia) + 86400000).toISOString().slice(0, 10);
      consulta = consulta
        .gte("created_at", parede(dia, "00:00", fuso))
        .lt("created_at", parede(seguinte, "00:00", fuso));
    }
    const { data } = await consulta
      .order("id")
      .limit(limite + 1)
      .throwOnError();
    for (const p of data)
      alvos.push({
        id: p.id,
        nome: nomeDoContato(p) ?? "",
        versao: p.updated_at,
      });
  }
  if (limite > 4 && alvos.length > limite)
    throw new Impedimento(
      "O pedido ultrapassa o limite de uma revisão. Reduza o público ou separe os objetivos.",
    );
  if (
    !alvos.length ||
    alvos.length > limite ||
    ("selecionados" in grupo && alvos.length !== grupo.selecionados.length) ||
    alvos.some((p) => !p.nome.trim()) ||
    new Set(alvos.map((p) => p.nome.trim().toLowerCase())).size !== alvos.length
  )
    throw new Impedimento("Refine a seleção para até quatro contatos distintos e identificáveis.");
  return alvos;
}

export async function semDisparo(c: ContextoPlano, eventos: string[], gatilhos: string[] = []) {
  await acesso(c, "automation_rules");
  const { data } = await c.db
    .from("automation_rules")
    .select("id")
    .eq("organization_id", c.org)
    .eq("is_active", true)
    .in("trigger_event", eventos)
    .limit(1)
    .throwOnError();
  const aviso = "Há outra rotina que pode disparar. Revise o alcance pela tela.";
  if (data.length) throw new Impedimento(aviso);
  if (gatilhos.length) {
    await acesso(c, "followup_flows");
    const f = await c.db
      .from("followup_flow_pointers")
      .select("id")
      .eq("organization_id", c.org)
      .eq("status", "active")
      .in("trigger_config->>kind", gatilhos)
      .limit(1)
      .throwOnError();
    if (f.data.length) throw new Impedimento(aviso);
  }
}
export async function buscarFunilAtivo(c: ContextoPlano, nome: string) {
  await acesso(c, "pipelines");
  const { data } = await c.db
    .from("crm_pipelines")
    .select("id,name,updated_at")
    .eq("organization_id", c.org)
    .eq("is_archived", false)
    .ilike("name", termo(nome))
    .limit(2)
    .throwOnError();
  return unico(data, "Qual é o nome exato do funil?");
}

export async function negocio(
  c: ContextoPlano,
  contato: Comercial["contato"],
  pedido: Extract<
    PedidoDePlano["passos"][number],
    { tipo: "negocio" | "mover_negocio" | "usar_negocio" }
  >,
  moverSeAberto = false,
): Promise<Comercial> {
  await acesso(c, "crm_leads");
  const f = await buscarFunilAtivo(c, pedido.funil);
  const abertos = await c.db
    .from("crm_leads")
    .select("id,stage_id,title,owner_user_id,updated_at")
    .eq("organization_id", c.org)
    .eq("pipeline_id", f.id)
    .eq("contact_id", contato.id)
    .eq("status", "open")
    .limit(2)
    .throwOnError();
  if (abertos.data.length > 1)
    throw new Impedimento("Há mais de um negócio aberto. Revise no funil.");
  const anterior = abertos.data[0];
  if (!anterior && pedido.tipo === "usar_negocio")
    throw new Impedimento(
      "Não encontrei um negócio aberto nesse funil. Confirme o contato e o funil.",
    );
  const titulo = anterior?.title ?? (pedido.tipo === "negocio" ? pedido.titulo : undefined);
  if (titulo === undefined)
    throw new Impedimento("Não encontrei um negócio aberto para mover nesse funil.");
  let etapas = c.db
    .from("crm_stages")
    .select("id,name,agent_id,updated_at")
    .eq("organization_id", c.org)
    .eq("pipeline_id", f.id)
    .eq("is_archived", false)
    .eq("is_lost", false)
    .eq("is_won", false);
  const etapa = pedido.tipo === "usar_negocio" ? null : pedido.etapa;
  if (etapa) etapas = etapas.ilike("name", termo(etapa));
  else if (anterior) etapas = etapas.eq("id", anterior.stage_id);
  const lista = await etapas
    .order("position")
    .order("id")
    .limit(etapa ? 2 : 1)
    .throwOnError();
  const e = unico(lista.data, "Qual etapa aberta do funil devo usar?");
  const mover =
    (pedido.tipo === "mover_negocio" || moverSeAberto) && anterior && e.id !== anterior.stage_id;
  if (anterior && e.id !== anterior.stage_id && !mover)
    throw new Impedimento("Já há um negócio em outra etapa. Revise no funil.");
  if (!anterior || mover) {
    if (e.agent_id)
      throw new Impedimento("Há outra rotina que pode disparar. Revise o alcance pela tela.");
    await semDisparo(
      c,
      mover ? ["lead.stage_changed"] : ["lead.created", "lead.stage_changed"],
      mover ? ["stage_change"] : ["lead_created", "stage_change"],
    );
  }
  let origem: Comercial["origem"];
  if (mover) {
    const { data } = await c.db
      .from("crm_stages")
      .select("id,name,updated_at")
      .eq("organization_id", c.org)
      .eq("pipeline_id", f.id)
      .eq("id", anterior.stage_id)
      .single()
      .throwOnError();
    origem = { id: data.id, nome: data.name, versao: data.updated_at };
  }
  let responsavel: Comercial["responsavel"];
  if (anterior) {
    const id = anterior.owner_user_id;
    if (!id) responsavel = null;
    else if (id === c.usuario) responsavel = { id, nome: null };
    else {
      const { membrosDaEquipe } = await import("./fila-do-operador");
      const membro = (await membrosDaEquipe(c)).find((m) => m.user_id === id);
      if (!membro?.full_name) throw new Impedimento("Confira o responsável pelo negócio no funil.");
      responsavel = { id, nome: membro.full_name };
    }
  }
  return {
    tipo: "negocio",
    ...(anterior && { responsavel }),
    contato,
    funil: { id: f.id, nome: f.name, versao: f.updated_at },
    etapa: { id: e.id, nome: e.name, versao: e.updated_at },
    ...(origem && { origem }),
    titulo,
    existente: anterior
      ? { id: anterior.id, nome: anterior.title, versao: anterior.updated_at }
      : null,
  };
}
export async function proporPlano(
  org: string,
  usuario: string,
  requestId: string,
  _caminho: string,
  fuso: string | undefined,
  pedido: {
    publico: DadosDoPlano["publico"];
    fichas?: Extract<Passo, { tipo: "ficha" }>[];
    passos: (PedidoDePlano["passos"][number] | z.infer<typeof corrigirTratamento>)[];
  },
) {
  try {
    const c: ContextoPlano = { org, usuario, requestId, db: await createClient() };
    const passos: Extract<Passo, { id: string } | { tipo: "tratamento" | "negocio" | "tarefa" }>[] =
      [];
    if ((!pedido.publico && !pedido.fichas?.length) || !fuso)
      throw new Impedimento("Informe os contatos e confira o fuso da aba.");
    new Intl.DateTimeFormat(undefined, { timeZone: fuso });
    const alvos = pedido.fichas ?? (await selecionar(c, pedido.publico!, fuso));
    if (alvos.length * (pedido.passos.length + (pedido.fichas ? 1 : 0)) > 12)
      throw new Impedimento("Reduza o plano para até doze passos.");
    for (const alvo of alvos) {
      if ("tipo" in alvo) passos.push(alvo);
      const contato = { id: alvo.id, nome: alvo.nome, versao: alvo.versao };
      let anterior: number | null = null;
      for (const op of pedido.passos) {
        if (op.tipo === "negocio" || op.tipo === "mover_negocio" || op.tipo === "usar_negocio") {
          anterior = passos.length;
          const mover = op.tipo === "negocio" && op.mover_se_aberto === true;
          if (mover && !op.etapa) throw new Impedimento("Para qual etapa quer levar os negócios?");
          passos.push(await negocio(c, contato, op, mover));
        } else if (op.tipo === "tratamento") {
          const { prepararTratamento } = await import("./tratamento-do-contato");
          if (!contato.versao)
            throw new Impedimento("Cadastre a pessoa antes de alterar o nome de preferência.");
          passos.push(
            await prepararTratamento(
              c,
              { ...contato, versao: contato.versao },
              op.depois,
              op.campo,
            ),
          );
        } else if (op.tipo === "tarefa") {
          await acesso(c, "crm_tasks");
          const prazo = parede(op.dia, op.hora, fuso);
          if (Date.parse(prazo) <= Date.now())
            throw new Impedimento("Escolha outro prazo no futuro.");
          const destino = await destinoDaTarefa(
            c,
            op,
            anterior === null ? undefined : passos[anterior],
          );
          passos.push({
            tipo: "tarefa",
            contato,
            titulo: op.titulo,
            prazo,
            negocio: anterior,
            ...destino,
          });
        }
      }
    }
    // A seleção por nomes diferentes pode resolver o mesmo funil. Recusar
    // antes do primeiro efeito evita contar duas vezes o mesmo recibo.
    const chaves = passos.map((p) =>
      JSON.stringify(
        p.tipo === "negocio"
          ? [p.tipo, p.contato.id, p.funil.id]
          : p.tipo === "tarefa"
            ? [p.tipo, p.contato.id, p.negocio, p.titulo, p.prazo, p.responsavel?.id ?? usuario]
            : p.tipo === "tratamento"
              ? [p.tipo, p.contato.id, p.campo ?? "display_name"]
              : [p.tipo, p.id],
      ),
    );
    if (new Set(chaves).size !== passos.length)
      throw new Impedimento("Há passos repetidos. Revise o pedido.");
    return {
      plano: montarRevisao({
        org,
        usuario,
        id: randomUUID(),
        vence: new Date(Date.now() + 15 * 60000).toISOString(),
        fuso: fuso ?? "UTC",
        publico: pedido.publico,
        passos,
        conferidos: [],
      }),
    };
  } catch (erro) {
    return {
      erro:
        erro instanceof Impedimento
          ? erro.message
          : "Não consegui verificar todos os dados para preparar o plano.",
    };
  }
}

export async function conferirRegra(
  c: ContextoPlano,
  ativa: boolean,
  alvo: { id: string } | { nome: string },
) {
  await acesso(c, "automation_rules");
  const q = c.db
    .from("automation_rules")
    .select("id,name,is_active,updated_at,trigger_event,trigger_config,conditions,actions")
    .eq("organization_id", c.org);
  const { data } = await (
    "id" in alvo ? q.eq("id", alvo.id) : q.ilike("name", "%" + termo(alvo.nome) + "%")
  )
    .limit(2)
    .throwOnError();
  const r = unico(data, "Qual é o nome da regra que devo revisar?");
  return { passo: await revisarRegraComFluxo(c, r, ativa), atual: r.is_active };
}
