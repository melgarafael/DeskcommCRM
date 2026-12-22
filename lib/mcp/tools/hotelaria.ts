/**
 * Leituras da HOTELARIA para a IA e o MCP (T8 do plano da hotelaria).
 *
 * Duas ferramentas, as duas só leitura:
 * - `crm_hotelaria_reservas_do_hospede`: as reservas de UM contato. No turno do
 *   agente, só as do contato da conversa (`fora_da_conversa` antes de ir ao banco,
 *   molde de `crm_list_contact_orders`).
 * - `crm_hotelaria_disponibilidade`: pergunta ao PMS do hotel pelos quartos livres,
 *   quando o adaptador do hotel oferece a consulta. O universal (webhook/API) não
 *   oferece, e a resposta diz ao agente o que fazer em vez de deixá-lo adivinhar.
 *
 * Service role bypassa RLS: TODA query filtra `organization_id`, e a fonte é
 * `ctx.organizationId` (token/cookie), NUNCA o input. Hotelaria desligada na empresa
 * é recusa com motivo, antes de qualquer leitura das tabelas do módulo — que nem
 * existem numa instalação sem ele.
 */
import { z } from "zod";

import { adaptadorDe } from "@/lib/hotelaria/adaptadores";
import { ofertaDeQuartoSchema } from "@/lib/hotelaria/adaptadores/porta";
import { hotelariaLigada } from "@/lib/hotelaria/modulo";
import { contextoDoAdaptador, propriedadeDaLinha, type LinhaDaPropriedade } from "@/lib/hotelaria/propriedade";
import { logger } from "@/lib/logger";

import type { McpToolDefinition } from "../types";
import { falhaInterna } from "../falha-interna";

const DESLIGADA = { error: "A hotelaria está desligada nesta organização." } as const;

/** Quantas reservas a leitura devolve: o hóspede de verdade não tem mais que isso para conversar. */
const TETO_DE_RESERVAS = 10;

const DATA = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------------------
// reservas do hóspede
// ---------------------------------------------------------------------------

const reservasInputShape = {
  contact_id: z.string().uuid().describe("O hóspede (contato) cujas reservas se quer ver."),
};

type LinhaDaReserva = {
  propriedade_id: string;
  status: string;
  chegada: string;
  saida: string;
  quarto: string | null;
  tipo_de_quarto: string | null;
  adultos: number | null;
  criancas: number | null;
  valor_em_aberto_cents: number | null;
  currency: string;
};

export const crmHotelariaReservasDoHospede: McpToolDefinition<typeof reservasInputShape> = {
  name: "crm_hotelaria_reservas_do_hospede",
  description:
    "Lista as reservas de hotel de um contato (até 10, a chegada mais recente primeiro): hotel, " +
    "status (pendente, confirmada, hospedada, finalizada, cancelada, nao_compareceu), chegada e " +
    "saída (AAAA-MM-DD), quarto, tipo de quarto, adultos, crianças e o valor em aberto em " +
    "centavos (negativo é crédito do hóspede). Use antes de responder sobre datas, quarto ou " +
    "valor da estadia — nunca de memória." +
    " Em conversa de atendimento, devolve apenas as reservas do contato desta conversa.",
  inputSchema: reservasInputShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    // ── AS RESERVAS DE QUEM NÃO É DESTA CONVERSA NÃO SÃO DESTA LEITURA ──────
    // A mesma recusa de `crm_list_contact_orders` (#2178), e ANTES da consulta:
    // datas, quarto e valor de outro hóspede, lidos aqui, iriam para o WhatsApp
    // de quem está do outro lado. Recusa, não tradução.
    if (ctx.contatoDoTurno && input.contact_id !== ctx.contatoDoTurno) {
      return {
        permitido: false,
        motivo: "fora_da_conversa",
        mensagem:
          "esta conversa é com outra pessoa — as reservas de um hóspede que não é o desta " +
          "conversa não são suas para ver; siga a conversa com quem está falando.",
      };
    }
    if (!(await hotelariaLigada(ctx.supabase, ctx.organizationId))) return DESLIGADA;

    // `observacoes` fica de fora de propósito: é o texto livre da recepção
    // ("alergia", "cliente difícil"), que não é para o hóspede ler de volta.
    const { data, error } = await ctx.supabase
      .from("hotelaria_reservas")
      .select(
        "propriedade_id, status, chegada, saida, quarto, tipo_de_quarto, adultos, criancas, valor_em_aberto_cents, currency",
      )
      .eq("organization_id", ctx.organizationId)
      .eq("contact_id", input.contact_id)
      .order("chegada", { ascending: false })
      .limit(TETO_DE_RESERVAS);
    if (error) throw new Error(`hotelaria_reservas_falhou: ${falhaInterna(ctx, "hotelaria_reservas_falhou", error)}`);
    const reservas = (data ?? []) as LinhaDaReserva[];
    if (reservas.length === 0) return { reservas: [] };

    const ids = [...new Set(reservas.map((r) => r.propriedade_id))];
    const { data: hoteis, error: erroDosHoteis } = await ctx.supabase
      .from("hotelaria_propriedades")
      .select("id, nome")
      .eq("organization_id", ctx.organizationId)
      .in("id", ids);
    if (erroDosHoteis) throw new Error(`hotelaria_reservas_falhou: ${falhaInterna(ctx, "hotelaria_reservas_falhou", erroDosHoteis)}`);
    const nomes = new Map(((hoteis ?? []) as { id: string; nome: string }[]).map((h) => [h.id, h.nome]));

    return {
      reservas: reservas.map((r) => ({
        hotel: nomes.get(r.propriedade_id) ?? "",
        status: r.status,
        chegada: r.chegada,
        saida: r.saida,
        quarto: r.quarto,
        tipo_de_quarto: r.tipo_de_quarto,
        adultos: r.adultos,
        criancas: r.criancas,
        valor_em_aberto_cents: r.valor_em_aberto_cents,
        currency: r.currency,
      })),
    };
  },
};

// ---------------------------------------------------------------------------
// disponibilidade
// ---------------------------------------------------------------------------

const disponibilidadeInputShape = {
  propriedade_id: z
    .string()
    .uuid()
    .optional()
    .describe("O hotel da rede. Sem ele, vale o único hotel ativo da empresa."),
  chegada: z.string().regex(DATA).describe("Dia da chegada, AAAA-MM-DD."),
  saida: z.string().regex(DATA).describe("Dia da saída, AAAA-MM-DD (depois da chegada)."),
  adultos: z.number().int().min(1).max(20),
  criancas: z.number().int().min(0).max(20),
};

export const ORIENTACAO_SEM_CONSULTA =
  "Este hotel não tem consulta automática de quartos. Diga ao hóspede que a recepção confirma a disponibilidade e passe a conversa para a equipe.";

const ORIENTACAO_FALHOU =
  "O sistema do hotel não respondeu à consulta agora. Não afirme que há ou que não há quarto: diga ao hóspede que a recepção confirma a disponibilidade e passe a conversa para a equipe.";

/** O que a ferramenta lê do hotel (credencial cifrada: só o servidor, nunca volta ao modelo). */
const COLUNAS_DO_HOTEL =
  "id, organization_id, nome, fuso, adaptador, mapeamento, funil_id, etapa_por_status, falhas_seguidas, capturando_amostra, channel_session_id, credenciais_cifradas";

export const crmHotelariaDisponibilidade: McpToolDefinition<typeof disponibilidadeInputShape> = {
  name: "crm_hotelaria_disponibilidade",
  description:
    "Consulta no sistema do hotel os quartos livres entre a chegada e a saída para o número de " +
    "adultos e crianças. Responda o que voltar aqui — nunca prometa quarto de memória. Se voltar " +
    "`disponivel: false` com `orientacao`, siga a orientação. Rede com vários hotéis: sem " +
    "`propriedade_id`, a resposta lista os hotéis para você perguntar qual.",
  inputSchema: disponibilidadeInputShape,
  category: "read",
  requiresRole: "agent",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    if (input.saida <= input.chegada) {
      return { error: "A saída precisa ser depois da chegada." };
    }
    if (!(await hotelariaLigada(ctx.supabase, ctx.organizationId))) return DESLIGADA;

    let consulta = ctx.supabase
      .from("hotelaria_propriedades")
      .select(COLUNAS_DO_HOTEL)
      .eq("organization_id", ctx.organizationId)
      .eq("ativa", true);
    if (input.propriedade_id) consulta = consulta.eq("id", input.propriedade_id);
    const { data, error } = await consulta.order("nome", { ascending: true }).limit(50);
    if (error) throw new Error(`hotelaria_disponibilidade_falhou: ${falhaInterna(ctx, "hotelaria_disponibilidade_falhou", error)}`);
    const hoteis = (data ?? []) as LinhaDaPropriedade[];

    if (hoteis.length === 0) {
      return input.propriedade_id
        ? {
            disponivel: false,
            motivo: "hotel_nao_encontrado",
            orientacao: "Este hotel não está entre os hotéis ativos da empresa. Pergunte ao hóspede qual hotel ele quer.",
          }
        : { disponivel: false, motivo: "sem_hotel", orientacao: ORIENTACAO_SEM_CONSULTA };
    }
    if (hoteis.length > 1) {
      return {
        disponivel: false,
        motivo: "escolha_o_hotel",
        orientacao: "A empresa tem mais de um hotel. Pergunte ao hóspede qual deles e consulte de novo com o propriedade_id.",
        hoteis: hoteis.map((h) => ({ id: String(h.id), nome: String(h.nome ?? "") })),
      };
    }

    const linha = hoteis[0]!;
    const propriedade = propriedadeDaLinha(linha);
    const adaptador = adaptadorDe(propriedade.adaptador);
    if (!adaptador?.disponibilidade) {
      return { disponivel: false, motivo: "sem_consulta_automatica", orientacao: ORIENTACAO_SEM_CONSULTA };
    }

    const falhou = (motivo: string) => {
      logger.warn("[hotelaria] consulta de disponibilidade falhou", {
        organization_id: ctx.organizationId,
        propriedade_id: propriedade.id,
        adaptador: adaptador.id,
        motivo: motivo.slice(0, 200),
      });
      return { disponivel: false, motivo: "consulta_falhou", orientacao: ORIENTACAO_FALHOU };
    };

    const c = await contextoDoAdaptador(
      ctx.supabase,
      { ...propriedade, credenciais_cifradas: (linha.credenciais_cifradas as string | null) ?? null },
      adaptador,
    );
    if (!c.ok) return falhou(c.motivo);

    let bruto: unknown;
    try {
      bruto = await adaptador.disponibilidade(
        { ...c.contexto, agora: () => new Date(), propriedadeId: propriedade.id, mapeamento: propriedade.mapeamento },
        { chegada: input.chegada, saida: input.saida, adultos: input.adultos, criancas: input.criancas },
      );
    } catch (err) {
      return falhou(err instanceof Error ? err.message : String(err));
    }
    // O adaptador é código de contribuidor: o que ele devolve passa pelo contrato
    // antes de virar resposta ao hóspede.
    const ofertas = z.array(ofertaDeQuartoSchema).safeParse(bruto);
    if (!ofertas.success) return falhou("resposta do adaptador fora do contrato");

    return {
      disponivel: ofertas.data.some((o) => o.disponiveis > 0),
      hotel: propriedade.nome,
      ofertas: ofertas.data,
    };
  },
};

/** Para o agregador (`./index.ts`). Fora do catálogo quando o módulo ou a capacidade está desligada. */
export const hotelariaTools = [crmHotelariaReservasDoHospede, crmHotelariaDisponibilidade] as const;
