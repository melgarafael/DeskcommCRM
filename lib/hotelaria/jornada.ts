/**
 * A JORNADA PRONTA de um hotel: as automações de hospedagem que a tela cria
 * com um clique, todas DESLIGADAS, para quem configura revisar o texto e ligar
 * uma a uma.
 *
 * Plano: T6 de docs/superpowers/plans/2026-12-03-hotelaria.md ("A jornada
 * pronta") e decisões L2 (seis regras, a sexta fecha o laço da nota baixa) e L7
 * (o pedido de nota vai pela conversa do número do hotel).
 *
 * ─── Por que são regras comuns de automação ─────────────────────────────────
 * O módulo não tem motor próprio (decisão 1 do desenho): confirmação, véspera,
 * boas-vindas, nota e avaliação são regras do motor da casa, editáveis em
 * /app/webhooks. Cada uma passa pelo MESMO `createAutomationRuleSchema` da API
 * antes de ir ao banco — o que a tela não conseguiria salvar, a jornada também
 * não cria.
 *
 * ─── Por que nascem desligadas ──────────────────────────────────────────────
 * Ligar é mandar mensagem a hóspede real. O texto é um ponto de partida; quem
 * decide o que sai em nome do hotel é quem configura, regra por regra.
 *
 * ─── Por que o nome E o filtro do hotel são a chave da idempotência ─────────
 * Clicar duas vezes não pode criar a jornada em dobro (o hóspede receberia a
 * confirmação duas vezes quando alguém ligasse as duas cópias). O nome sozinho
 * não basta: nome de hotel não é único e `nomeDaRegra` trunca nomes longos, então
 * a etapa só conta como existente quando a regra também filtra o `propriedade_id`
 * deste hotel. Quem renomeia uma regra assume que ela é dele: o próximo clique
 * cria de novo só a que sumiu.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { condicoesDeCampo, conditionsSchema } from "@/lib/automation/conditions";
import { GATILHO_DA_ESTADIA } from "@/lib/hotelaria/gatilhos";
import { logger } from "@/lib/logger";
import { autoriaDaMudanca } from "@/lib/operacao/autoria";
import { createAutomationRuleSchema, type CreateAutomationRuleInput } from "@/lib/schemas/webhooks";

/** O que a jornada precisa saber do hotel. */
export interface HotelDaJornada {
  id: string;
  nome: string;
  channel_session_id: string;
  link_de_avaliacao?: string | null;
  /** `time` do banco (`"14:00:00"`) ou `"14:00"`. */
  horario_checkin?: string | null;
}

export interface OpcoesDaJornada {
  /** Quem recebe a tarefa da nota baixa. Sem ele, o dono da carteira do contato. */
  gestorId?: string | null;
}

/** As seis, na ordem da estadia. O texto é o sufixo do nome da regra. */
export const ETAPAS_DA_JORNADA = [
  "Confirmação da reserva",
  "Véspera da chegada",
  "Boas-vindas no check-in",
  "Nota no check-out",
  "Pedido de avaliação",
  "Nota baixa vira tarefa",
] as const;

/** A frase quando o hotel não tem link de avaliação (a quinta regra não nasce). */
export const AVISO_SEM_LINK_DE_AVALIACAO =
  "Cadastre o link de avaliação em Dados para criar o pedido de avaliação.";

const TETO_DO_NOME = 120;
const SEPARADOR = " · ";

/** `"<hotel> · <etapa>"` dentro dos 120 caracteres do nome da regra (o hotel encolhe, a etapa não). */
export function nomeDaRegra(hotel: string, etapa: string): string {
  const espaco = TETO_DO_NOME - SEPARADOR.length - etapa.length;
  return `${hotel.trim().slice(0, Math.max(1, espaco)).trim()}${SEPARADOR}${etapa}`;
}

/** `"14:00:00"` → `"14:00"`; fora do formato → `null`. */
export function horaCurta(horario: string | null | undefined): string | null {
  const m = /^(\d{2}):(\d{2})/.exec(horario ?? "");
  return m ? `${m[1]}:${m[2]}` : null;
}

/**
 * As regras da jornada de UM hotel, prontas para o schema da API. Pura.
 *
 * Toda regra é filtrada pelo hotel: `event.propriedade_id` nos eventos da
 * reserva; `reserva.propriedade_id` na nota (`satisfaction.rated` só traz o
 * contato — a reserva de referência vem do contexto da T5).
 */
export function regrasDaJornada(hotel: HotelDaJornada, opcoes: OpcoesDaJornada = {}): CreateAutomationRuleInput[] {
  const doHotel = { field: "event.propriedade_id", op: "eq" as const, value: hotel.id };
  const daReserva = { field: "reserva.propriedade_id", op: "eq" as const, value: hotel.id };
  const whatsapp = (template: string) => ({
    type: "send_whatsapp_message" as const,
    config: { channel_session_id: hotel.channel_session_id, template },
  });
  const checkin = horaCurta(hotel.horario_checkin);
  const nome = (etapa: (typeof ETAPAS_DA_JORNADA)[number]) => nomeDaRegra(hotel.nome, etapa);

  const regras: Array<Record<string, unknown>> = [
    {
      name: nome("Confirmação da reserva"),
      trigger_event: "hotelaria.reserva_confirmada",
      conditions: [doHotel],
      actions: [
        whatsapp(
          "Olá, {{primeiro_nome}}! Sua reserva no {{reserva.hotel}} está confirmada: chegada em {{reserva.chegada|data}}, saída em {{reserva.saida|data}}. Qualquer dúvida, é só responder aqui.",
        ),
      ],
    },
    {
      name: nome("Véspera da chegada"),
      trigger_event: GATILHO_DA_ESTADIA,
      trigger_config: { ancora: "chegada", dias: -1 },
      conditions: [doHotel],
      actions: [
        whatsapp(
          `{{primeiro_nome}}, amanhã é dia de chegar ao {{reserva.hotel}}!${
            checkin ? ` O check-in começa às ${checkin}.` : ""
          } Precisa de algo antes?`,
        ),
      ],
    },
    {
      name: nome("Boas-vindas no check-in"),
      trigger_event: "hotelaria.checkin",
      conditions: [doHotel],
      actions: [
        whatsapp(
          "Bem-vindo(a) ao {{reserva.hotel}}, {{primeiro_nome}}! Você está no quarto {{reserva.quarto}}. Este é o nosso canal durante toda a estadia.",
        ),
      ],
    },
    {
      name: nome("Nota no check-out"),
      trigger_event: "hotelaria.checkout",
      conditions: [doHotel],
      actions: [
        {
          type: "request_satisfaction",
          config: {
            pergunta: "De 1 a 5, como foi sua estadia no {{reserva.hotel}}? Responda só com o número.",
            // L7: a nota é pedida na conversa do número do hotel.
            channel_session_id: hotel.channel_session_id,
          },
        },
      ],
    },
  ];

  if (hotel.link_de_avaliacao) {
    regras.push({
      name: nome("Pedido de avaliação"),
      trigger_event: "satisfaction.rated",
      conditions: [daReserva, { field: "event.nota", op: "gte", value: "4" }],
      actions: [
        whatsapp(
          "Que bom que gostou, {{primeiro_nome}}! Se puder, conte como foi para outros viajantes: {{reserva.link_de_avaliacao}}",
        ),
      ],
    });
  }

  regras.push({
    name: nome("Nota baixa vira tarefa"),
    trigger_event: "satisfaction.rated",
    conditions: [daReserva, { field: "event.nota", op: "lte", value: "2" }],
    actions: [
      {
        type: "create_task",
        config: {
          titulo: "Hóspede deu nota {{event.nota}} ao {{reserva.hotel}} — ligar hoje",
          vence_em_dias: 0,
          atribuir_a: opcoes.gestorId ? { usuario_id: opcoes.gestorId } : "dono_da_carteira",
          prioridade: "high",
        },
      },
    ],
  });

  // O mesmo schema da API: regra que a tela não salvaria não nasce aqui.
  return regras.map((r) => createAutomationRuleSchema.parse(r));
}

export type ResultadoDaJornada =
  | { ok: true; criadas: number; ja_existiam: number; sem_link_de_avaliacao: boolean }
  | { ok: false; motivo: "propriedade_desconhecida" | "sem_numero" };

export interface ContextoDaJornada {
  orgId: string;
  /** Quem clicou (sessão de gerente): autor das regras e gestor da tarefa da nota baixa. */
  userId: string;
}

/**
 * Cria a jornada de UM hotel desta organização, desligada. Idempotente pelo
 * nome e pelo filtro do hotel. Erro de banco LANÇA (a rota responde 500 e nada foi prometido).
 */
export async function criarJornada(
  admin: SupabaseClient,
  ctx: ContextoDaJornada,
  propriedadeId: string,
): Promise<ResultadoDaJornada> {
  const { data: linha, error } = await admin
    .from("hotelaria_propriedades")
    .select("id, nome, channel_session_id, link_de_avaliacao, horario_checkin")
    .eq("organization_id", ctx.orgId)
    .eq("id", propriedadeId)
    .maybeSingle();
  if (error) throw new Error(`hotelaria: leitura da propriedade falhou: ${error.message}`);
  if (!linha) return { ok: false, motivo: "propriedade_desconhecida" };
  const hotel = linha as {
    id: string;
    nome: string;
    channel_session_id: string | null;
    link_de_avaliacao: string | null;
    horario_checkin: string | null;
  };
  if (!hotel.channel_session_id) return { ok: false, motivo: "sem_numero" };

  // O número tem de ser DESTA organização: a FK não sabe de empresa.
  const { data: numero, error: erroDoNumero } = await admin
    .from("channel_sessions")
    .select("id")
    .eq("organization_id", ctx.orgId)
    .eq("id", hotel.channel_session_id)
    .maybeSingle();
  if (erroDoNumero) throw new Error(`hotelaria: leitura do número falhou: ${erroDoNumero.message}`);
  if (!numero) return { ok: false, motivo: "sem_numero" };

  const regras = regrasDaJornada(
    { ...hotel, channel_session_id: hotel.channel_session_id },
    { gestorId: ctx.userId },
  );

  const { data: existentes, error: erroDasExistentes } = await admin
    .from("automation_rules")
    .select("name, conditions")
    .eq("organization_id", ctx.orgId)
    .in(
      "name",
      regras.map((r) => r.name),
    );
  if (erroDasExistentes) throw new Error(`hotelaria: leitura das regras falhou: ${erroDasExistentes.message}`);
  const jaTem = new Set(
    ((existentes ?? []) as Array<{ name: string; conditions: unknown }>)
      .filter((regra) => {
        const lidas = conditionsSchema.safeParse(regra.conditions);
        return lidas.success && condicoesDeCampo(lidas.data).some((condicao) => (
          (condicao.field === "event.propriedade_id" || condicao.field === "reserva.propriedade_id") &&
          condicao.op === "eq" && condicao.value === hotel.id
        ));
      })
      .map((regra) => regra.name),
  );

  const novas = regras.filter((r) => !jaTem.has(r.name));
  if (novas.length > 0) {
    const autoria = autoriaDaMudanca({ type: "user", id: ctx.userId });
    const { error: erroDaGravacao } = await admin.from("automation_rules").insert(
      novas.map((r) => ({
        organization_id: ctx.orgId,
        created_by_user_id: ctx.userId,
        name: r.name,
        trigger_event: r.trigger_event,
        conditions: r.conditions,
        actions: r.actions,
        trigger_config: r.trigger_config ?? {},
        is_active: false,
        ...autoria,
      })),
    );
    if (erroDaGravacao) {
      logger.error("[hotelaria] a jornada pronta não foi gravada", {
        organization_id: ctx.orgId,
        propriedade_id: hotel.id,
        erro: erroDaGravacao.message,
      });
      throw new Error(`hotelaria: gravação da jornada falhou: ${erroDaGravacao.message}`);
    }
  }

  return {
    ok: true,
    criadas: novas.length,
    ja_existiam: regras.length - novas.length,
    sem_link_de_avaliacao: !hotel.link_de_avaliacao,
  };
}
