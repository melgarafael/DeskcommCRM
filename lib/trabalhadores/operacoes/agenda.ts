import { z } from "zod";

import {
  alterarTipoDeAgendamento,
  camposDoTipo,
  criarTipoDeAgendamento,
  recusaDoCanalDoLembrete,
  recusaDoModeloDoLembrete,
  slugDe,
  type RecusaDoTipoDeAgendamento,
} from "@/lib/agenda/tipos-de-agendamento";
import { ApiError } from "@/lib/api/types";
import { gravarDisponibilidade } from "@/lib/routing/gravar-disponibilidade";
import { availabilityScheduleSchema, type AvailabilitySchedule } from "@/lib/schemas";

import { atorDe, camposNoAr, idDoItem, itemPrevisto, lerLinha, somarEfeitos } from "./crm-comum";
import type { CtxOperacao, EfeitoPrevisto, Impedimento, ItemPrevisto, Operacao, PropostaGravada, Recibo } from "./tipos";

const camposSchema = z.strictObject(camposDoTipo);

export const agendaTipoSchema = z.union([
  z.strictObject({
    criar: camposSchema,
    /** Desligado, ninguém marca nele até a equipe ligar na tela. */
    ativo: z.boolean().default(false),
  }),
  z.strictObject({ tipo_id: z.uuid(), alterar: camposSchema.partial() }),
]);
export type AgendaTipo = z.infer<typeof agendaTipoSchema>;

type Campos = Partial<z.infer<typeof camposSchema>>;

/** O que o tipo novo traz quando ninguém diz outra coisa. Vai escrito na proposta, e é o que se grava. */
const PADRAO_DO_TIPO: Omit<Required<Campos>, "name" | "category" | "duration_minutes" | "location_kind"> = {
  slot_interval_minutes: null,
  description: null,
  location_details: null,
  default_owner_user_id: null,
  requires_confirmation: false,
  buffer_before_minutes: 0,
  buffer_after_minutes: 0,
  minimum_notice_minutes: 120,
  booking_window_days: 60,
  reminder_enabled: false,
  reminder_email_enabled: false,
  levar_dados_do_negocio: false,
  reminder_channel_session_id: null,
  reminder_meta_template_id: null,
  default_price_cents: null,
  reminder_minutes_before: 1440,
  reminder_extra_offsets_minutes: [],
};

const recusar = (ctx: CtxOperacao, r: RecusaDoTipoDeAgendamento) =>
  new ApiError(r.status, r.code, r.code === "conflict" ? { motivo: "nome_de_tipo_repetido" } : undefined, ctx.requestId, r.message);

async function compromissosFuturos(ctx: CtxOperacao, tipoId: string): Promise<number | null> {
  const { count, error } = await ctx.admin
    .from("calendar_appointments")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", ctx.orgId)
    .eq("event_type_id", tipoId)
    .in("status", ["pending", "confirmed"])
    .gt("starts_at", new Date().toISOString());
  if (error) throw new Error(`calendar_appointments: ${error.message}`);
  return count;
}

async function efeitosDoTipo(ctx: CtxOperacao, campos: Campos, antes: Record<string, unknown> | null, tipoId: string | null) {
  const efeitos: EfeitoPrevisto[] = [];
  const liga = (campo: keyof Campos) => campos[campo] === true && antes?.[campo] !== true;
  // Tudo o que decide o texto, a hora ou o canal do lembrete vale também para quem já está marcado. Desligado, nada sai:
  // o e-mail é só mais um caminho do mesmo lembrete.
  const ligado = (campos.reminder_enabled ?? antes?.reminder_enabled) === true;
  if (ligado && Object.keys(campos).some((c) => c.startsWith("reminder_"))) {
    const marcados = tipoId ? await compromissosFuturos(ctx, tipoId) : 0;
    if (marcados) efeitos.push({ classe: "fala_com_cliente", codigo: "lembrete_de_quem_ja_marcou", quantidade: marcados });
    efeitos.push({ classe: "saida_futura", codigo: "lembrete_do_agendamento", quantidade: null });
  }
  if (liga("levar_dados_do_negocio")) {
    efeitos.push({ classe: "sistema_externo", codigo: "dados_do_negocio_na_agenda_externa", quantidade: null });
  }
  return efeitos;
}

const COLUNAS_DO_TIPO = ["id", "is_active", ...Object.keys(camposDoTipo)].join(", ");

/** Lista e número voltam do banco em outra forma; o texto do JSON é o que se compara. */
const mesmosValores = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  Object.keys(b).every((k) => JSON.stringify(a[k] ?? null) === JSON.stringify(b[k] ?? null));

export const agendaTipo: Operacao<AgendaTipo> = {
  chave: "agenda.tipo",
  rotulo: "Tipo de agendamento",
  versao: 1,
  funcoes: ["treinador", "operador"],
  papelParaAprovar: "manager",
  aceitaMandato: false,
  conteudo: agendaTipoSchema,

  async prever(ctx, c) {
    const impedimentos: Impedimento[] = [];
    const itens: ItemPrevisto[] = [];
    const campos: Campos = "criar" in c ? c.criar : c.alterar;
    const linha = "criar" in c ? null : await lerLinha<Record<string, unknown>>(ctx, "calendar_event_types", c.tipo_id, COLUNAS_DO_TIPO);
    // O canal e o modelo valem juntos: o que o pedido não troca é o que está gravado.
    const trocaOPar = "reminder_channel_session_id" in campos || "reminder_meta_template_id" in campos;
    const doLembrete: Campos = trocaOPar ? { ...linha, ...campos } : campos;
    for (const recusa of [
      await recusaDoCanalDoLembrete(ctx.admin, ctx.orgId, campos, (t) => t),
      await recusaDoModeloDoLembrete(ctx.admin, ctx.orgId, doLembrete, (t) => t),
    ]) {
      if (recusa) impedimentos.push({ codigo: "lembrete_recusado", detalhe: recusa.message });
    }
    if (campos.default_owner_user_id && !(await ehDaEquipe(ctx, campos.default_owner_user_id))) {
      impedimentos.push({ codigo: "pessoa_fora_da_equipe", onde: "default_owner_user_id" });
    }
    if ("criar" in c) {
      const { data, error } = await ctx.admin
        .from("calendar_event_types")
        .select("id")
        .eq("organization_id", ctx.orgId)
        .eq("slug", slugDe(c.criar.name))
        .maybeSingle();
      if (error) throw new Error(`calendar_event_types: ${error.message}`);
      if (data) impedimentos.push({ codigo: "nome_de_tipo_repetido", onde: "criar.name", detalhe: c.criar.name });
      const efeitos = await efeitosDoTipo(ctx, campos, null, null);
      if (c.ativo) efeitos.push({ classe: "muda_atendimento_da_ia", codigo: "tipo_passa_a_ser_oferecido", quantidade: 1 });
      itens.push(
        itemPrevisto({ alvo_tipo: "tipo_de_agendamento", acao: "criar", depois: { ...PADRAO_DO_TIPO, ...c.criar, is_active: c.ativo }, efeitos }),
      );
    } else {
      if (!linha) impedimentos.push({ codigo: "tipo_nao_encontrado", onde: "tipo_id" });
      else if (Object.keys(campos).length === 0) impedimentos.push({ codigo: "nada_a_fazer", onde: "alterar" });
      else {
        const antes = Object.fromEntries(Object.keys(campos).map((k) => [k, linha[k] ?? null]));
        const igual = mesmosValores(antes, campos);
        itens.push(
          itemPrevisto({
            alvo_tipo: "tipo_de_agendamento",
            alvo_id: c.tipo_id,
            acao: "alterar",
            antes,
            depois: { ...campos },
            efeitos: igual ? [] : await efeitosDoTipo(ctx, campos, linha, c.tipo_id),
            ...(igual ? { situacao: "pulado", motivo: "ja_esta_assim" } : {}),
          }),
        );
      }
    }
    return {
      conteudo: c,
      base: {},
      itens,
      efeitos: somarEfeitos(itens.flatMap((i) => i.efeitos)),
      impedimentos,
      reversivel: !("criar" in c),
    };
  },

  async conferir(ctx, _proposta, item) {
    if (item.acao === "criar") return { ok: true };
    const linha = await lerLinha<Record<string, unknown>>(ctx, "calendar_event_types", item.alvo_id as string, COLUNAS_DO_TIPO);
    if (!linha) return { ok: false, situacao: "recusado", motivo: "tipo_nao_encontrado" };
    if (mesmosValores(linha, item.depois)) return { ok: false, situacao: "pulado", motivo: "ja_esta_assim" };
    return mesmosValores(linha, item.antes ?? {})
      ? { ok: true }
      : { ok: false, situacao: "recusado", motivo: "mudou_desde_a_previa" };
  },

  async aplicar(ctx, proposta, item) {
    const feito = await agendaTipo.localizar(ctx, proposta, item);
    if (feito) return feito;
    const ator = { organizationId: ctx.orgId, actor: atorDe(ctx), apiTokenId: null };
    const r =
      item.acao === "criar"
        ? await criarTipoDeAgendamento(ctx.admin, ator, {
            ...(item.depois as z.infer<typeof camposSchema> & { is_active: boolean }),
            id: idDoItem(item, "tipo"),
          })
        : await trocarSeNinguemMexeu(ctx, item.alvo_id as string, item.antes ?? {}, item.depois, "mudou_desde_a_previa");
    if (!r.ok) throw recusar(ctx, r);
    return reciboDoTipo(item, r.data.id);
  },

  async localizar(ctx, _proposta, item) {
    const id = item.acao === "criar" ? idDoItem(item, "tipo") : (item.alvo_id as string);
    const linha = await lerLinha<Record<string, unknown>>(ctx, "calendar_event_types", id, COLUNAS_DO_TIPO);
    if (!linha || (item.acao !== "criar" && !mesmosValores(linha, item.depois))) return null;
    return reciboDoTipo(item, id);
  },

  async noAr(ctx, _proposta, item) {
    const linha = item.alvo_id ? await lerLinha<Record<string, unknown>>(ctx, "calendar_event_types", item.alvo_id, COLUNAS_DO_TIPO) : null;
    return linha ? camposNoAr(linha, item.antes ?? {}, item.depois, mesmosValores) : "nada";
  },

  async reverter(ctx, _proposta, item) {
    const r = await trocarSeNinguemMexeu(ctx, item.alvo_id as string, item.depois, item.antes ?? {}, "mudou_desde_a_aplicacao");
    if (!r.ok) throw recusar(ctx, r);
    return { alvo_tipo: "tipo_de_agendamento", alvo_id: r.data.id, detalhe: { antes: item.depois } };
  },
};

/** A edição salva na tela entre a conferência e esta gravação fica: compara os valores, e grava só sobre a linha que leu. */
async function trocarSeNinguemMexeu(
  ctx: CtxOperacao, id: string, de: Record<string, unknown>, para: Record<string, unknown>,
  motivo: "mudou_desde_a_previa" | "mudou_desde_a_aplicacao",
) {
  const mexeram = () => new ApiError(409, "state_conflict", { motivo }, ctx.requestId);
  const linha = await lerLinha<Record<string, unknown> & { updated_at: string }>(ctx, "calendar_event_types", id, `${COLUNAS_DO_TIPO}, updated_at`);
  if (linha && !mesmosValores(linha, de)) throw mexeram();
  const r = await alterarTipoDeAgendamento(
    ctx.admin,
    { organizationId: ctx.orgId, actor: atorDe(ctx), apiTokenId: null },
    { ...(para as Campos), id },
    linha?.updated_at,
  );
  if (!r.ok && r.code === "state_conflict") throw mexeram();
  return r;
}

const reciboDoTipo = (item: { antes: Record<string, unknown> | null }, id: string): Recibo => ({
  alvo_tipo: "tipo_de_agendamento",
  alvo_id: id,
  ...(item.antes ? { detalhe: { antes: item.antes } } : {}),
});

async function ehDaEquipe(ctx: CtxOperacao, userId: string): Promise<boolean> {
  const { data, error } = await ctx.admin
    .from("user_organizations")
    .select("user_id")
    .eq("organization_id", ctx.orgId)
    .eq("user_id", userId)
    .is("revoked_at", null)
    .maybeSingle();
  if (error) throw new Error(`user_organizations: ${error.message}`);
  return data !== null;
}

export const agendaJornadaSchema = z.strictObject({
  jornadas: z
    .array(
      z.strictObject({
        /** Vazio: a pessoa que pediu a mudança. */
        pessoa_id: z.uuid().optional(),
        jornada: availabilityScheduleSchema,
      }),
    )
    .min(1)
    .max(50),
});
export type AgendaJornada = z.infer<typeof agendaJornadaSchema>;

/** O que o banco põe em quem ainda não tem disponibilidade gravada: a jornada sozinha não liga o plantão. */
const PLANTAO_DE_QUEM_COMECA = { is_available: false, capacity: 5 };

/** `gravada` é a coluna como está: nula em quem nunca abriu a tela, `{}` em quem abriu e não pôs horário. */
async function jornadaAtual(ctx: CtxOperacao, userId: string): Promise<{ jornada: AvailabilitySchedule; gravada: unknown }> {
  const { data, error } = await ctx.admin
    .from("attendant_availability")
    .select("schedule")
    .eq("organization_id", ctx.orgId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`attendant_availability: ${error.message}`);
  const gravada = data ? ((data as { schedule: unknown }).schedule ?? {}) : null;
  return { jornada: lida(gravada), gravada };
}

/** Sem linha e linha vazia são a mesma coisa para quem compara: sem jornada. */
const lida = (gravada: unknown): AvailabilitySchedule => availabilityScheduleSchema.parse(gravada ?? {});

const mesmaJornada = (a: AvailabilitySchedule, b: AvailabilitySchedule) => {
  const forma = (j: AvailabilitySchedule) =>
    JSON.stringify([j.timezone, j.windows.map((w) => `${w.dow} ${w.start} ${w.end}`).sort()]);
  return forma(a) === forma(b);
};

async function gravarJornada(ctx: CtxOperacao, userId: string, schedule: AvailabilitySchedule): Promise<void> {
  const r = await gravarDisponibilidade(
    ctx.admin,
    { organizationId: ctx.orgId, actorUserId: ctx.ator.userId, requestId: ctx.requestId },
    userId,
    { schedule },
  );
  if (r.ok) return;
  if (r.motivo === "fora_da_equipe") throw new ApiError(404, "not_found", { motivo: "pessoa_fora_da_equipe" }, ctx.requestId, "Essa pessoa não está mais na equipe.");
  throw new Error(`attendant_availability: ${r.detalhe}`);
}

/** Quem não tinha linha volta a não ter, menos se alguém já usou a que nasceu (ligou o plantão ou mudou a capacidade). */
async function apagarPlantaoQueNasceuAqui(ctx: CtxOperacao, userId: string): Promise<void> {
  const { error } = await ctx.admin
    .from("attendant_availability")
    .delete()
    .eq("organization_id", ctx.orgId)
    .eq("user_id", userId)
    .eq("is_available", PLANTAO_DE_QUEM_COMECA.is_available)
    .eq("capacity", PLANTAO_DE_QUEM_COMECA.capacity)
    .eq("capacity_unlimited", false)
    .eq("online_any_time", false);
  if (error) throw new Error(`attendant_availability: ${error.message}`);
}

const reciboDaJornada = (userId: string, antes: unknown): Recibo => ({
  alvo_tipo: "jornada",
  alvo_id: userId,
  detalhe: { antes },
});

export const agendaJornada: Operacao<AgendaJornada> = {
  chave: "agenda.jornada",
  rotulo: "Horário de trabalho da equipe",
  versao: 1,
  funcoes: ["treinador", "operador"],
  papelParaAprovar: "manager",
  aceitaMandato: false,
  conteudo: agendaJornadaSchema,

  async prever(ctx, c) {
    const impedimentos: Impedimento[] = [];
    const itens: ItemPrevisto[] = [];
    // Quem confere depois é quem aprovou: a pessoa de quem se fala fica escrita na proposta, e não volta a ser "quem está lendo".
    const jornadas = c.jornadas.map((j) => ({ ...j, pessoa_id: j.pessoa_id ?? ctx.ator.userId }));
    for (const [i, j] of jornadas.entries()) {
      const pessoa = j.pessoa_id;
      const onde = `jornadas.${i}`;
      if (itens.some((x) => x.alvo_id === pessoa)) impedimentos.push({ codigo: "pessoa_repetida", onde });
      if (!(await ehDaEquipe(ctx, pessoa))) impedimentos.push({ codigo: "pessoa_fora_da_equipe", onde });
      const { jornada: antes, gravada } = await jornadaAtual(ctx, pessoa);
      const igual = mesmaJornada(antes, j.jornada);
      itens.push(
        itemPrevisto({
          alvo_tipo: "jornada",
          alvo_id: pessoa,
          acao: "alterar",
          antes: { jornada: gravada },
          depois: { jornada: j.jornada, ...(gravada === null ? PLANTAO_DE_QUEM_COMECA : {}) },
          // A mesma jornada decide quem recebe conversa e que horário a IA oferece.
          efeitos: igual ? [] : [{ classe: "muda_atendimento_da_ia", codigo: "jornada_da_equipe", quantidade: 1 }],
          ...(igual ? { situacao: "pulado", motivo: "ja_esta_assim" } : {}),
        }),
      );
    }
    return {
      conteudo: { jornadas },
      base: {},
      itens,
      efeitos: somarEfeitos(itens.flatMap((i) => i.efeitos)),
      impedimentos,
      reversivel: true,
    };
  },

  async conferir(ctx, _proposta, item) {
    const pessoa = item.alvo_id as string;
    if (!(await ehDaEquipe(ctx, pessoa))) return { ok: false, situacao: "recusado", motivo: "pessoa_fora_da_equipe" };
    const { jornada: agora, gravada } = await jornadaAtual(ctx, pessoa);
    if (mesmaJornada(agora, item.depois.jornada as AvailabilitySchedule)) {
      return { ok: false, situacao: "pulado", motivo: "ja_esta_assim" };
    }
    return (gravada === null) === "capacity" in item.depois && mesmaJornada(agora, lida(item.antes?.jornada))
      ? { ok: true }
      : { ok: false, situacao: "recusado", motivo: "mudou_desde_a_previa" };
  },

  async aplicar(ctx, _proposta, item) {
    await gravarJornada(ctx, item.alvo_id as string, item.depois.jornada as AvailabilitySchedule);
    return reciboDaJornada(item.alvo_id as string, item.antes);
  },

  async localizar(ctx, _proposta: PropostaGravada<AgendaJornada>, item) {
    const { jornada: agora } = await jornadaAtual(ctx, item.alvo_id as string);
    return mesmaJornada(agora, item.depois.jornada as AvailabilitySchedule)
      ? reciboDaJornada(item.alvo_id as string, item.antes)
      : null;
  },

  async noAr(ctx, _proposta, item) {
    const { jornada: agora } = await jornadaAtual(ctx, item.alvo_id as string);
    return mesmaJornada(agora, lida(item.antes?.jornada)) ? "nada" : "nao_da_para_saber";
  },

  async reverter(ctx, _proposta, item) {
    const [pessoa, antes] = [item.alvo_id as string, item.antes?.jornada ?? null];
    // A forma gravada volta como era: `{}` é "sem jornada", e o tipo só conhece a forma completa.
    await gravarJornada(ctx, pessoa, (antes ?? {}) as AvailabilitySchedule);
    if (antes === null) await apagarPlantaoQueNasceuAqui(ctx, pessoa);
    return reciboDaJornada(item.alvo_id as string, item.depois);
  },
};
