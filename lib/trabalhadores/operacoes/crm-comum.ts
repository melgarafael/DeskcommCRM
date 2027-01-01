import { z } from "zod";

import type { Actor } from "@/lib/api/handlers/types";
import { ApiError } from "@/lib/api/types";
import { uuidV5 } from "@/lib/automation/actions/call-webhook";
import { fluxoPedeAgente } from "@/lib/followup/agent-followup-gate";
import type { TriggerConfig } from "@/lib/followup/api-schemas";
import type { FlowGraph } from "@/lib/followup/graph-schema";

import type { ClasseDeEfeito } from "../contratos";
import type { CtxOperacao, EfeitoPrevisto, Impedimento, ItemDaProposta, ItemPrevisto, OQueEstaNoAr } from "./tipos";

export const atorDe = (ctx: CtxOperacao): Actor => ({ type: "user", id: ctx.ator.userId });

/**
 * O id do que um item cria sai do próprio item: repetir a aplicação esbarra na chave
 * primária, e depois de uma queda dá para perguntar ao banco se o efeito já existe.
 */
export const idDoItem = (item: Pick<ItemDaProposta, "id">, papel: string): string => uuidV5(papel, item.id);

/** Nome que uma parte da planta dá a si mesma, para outra parte citar antes de existir. */
export const chaveLocalSchema = z.string().trim().regex(/^[a-z0-9_-]{1,40}$/);

export function itemPrevisto(
  item: Pick<ItemPrevisto, "alvo_tipo" | "acao" | "depois"> & Partial<ItemPrevisto>,
): ItemPrevisto {
  return { alvo_id: null, antes: null, efeitos: [], situacao: "pendente", motivo: null, ...item };
}

/** Recusa que a pessoa pode corrigir vira impedimento da prévia; falha de sistema continua falha. */
export async function impedimentosDe(conferir: () => Promise<unknown>, onde?: string): Promise<Impedimento[]> {
  try {
    await conferir();
    return [];
  } catch (erro) {
    if (!(erro instanceof ApiError) || erro.status >= 500) throw erro;
    const erros = erro.details?.errors as Array<{ node_id: string | null; code: string; message: string }> | undefined;
    if (!erros?.length) return [{ codigo: erro.code, detalhe: erro.message, ...(onde ? { onde } : {}) }];
    return erros.map((e) => {
      const lugar = e.node_id ?? onde;
      return { codigo: e.code, detalhe: e.message, ...(lugar ? { onde: lugar } : {}) };
    });
  }
}

/** Uma linha da empresa, ou nada. Toda leitura por id daqui passa pela empresa. */
export async function lerLinha<T>(ctx: Pick<CtxOperacao, "admin" | "orgId">, tabela: string, id: string, colunas: string): Promise<T | null> {
  const { data, error } = await ctx.admin
    .from(tabela)
    .select(colunas)
    .eq("id", id)
    .eq("organization_id", ctx.orgId)
    .maybeSingle();
  if (error) throw new Error(`${tabela}: ${error.message}`);
  return data as T | null;
}

type Campos = Record<string, unknown>;

/**
 * Item que só troca campos: um valor novo no ar é ele; nenhum novo e algum de antes é como era. Todos com outro valor não
 * dizem se a mudança passou por ali. `iguais(a, b)` compara só os campos de `b`.
 */
export function camposNoAr(agora: Campos, antes: Campos, depois: Campos, iguais: (a: Campos, b: Campos) => boolean): OQueEstaNoAr {
  const trocados = Object.keys(depois).filter((c) => !iguais(antes, { [c]: depois[c] }));
  const algum = (valores: Campos) => trocados.some((c) => iguais(agora, { [c]: valores[c] }));
  return algum(depois) ? "parte" : algum(antes) ? "nada" : "nao_da_para_saber";
}

/** O que uma sequência faz além de escrever ao cliente. */
const PASSOS_COM_EFEITO: Partial<Record<FlowGraph["nodes"][number]["type"], readonly [ClasseDeEfeito, string]>> = {
  // Entrar em outra etapa põe para rodar o que estiver ligado lá na hora.
  move_lead: ["dispara_automacao", "sequencia_move_o_negocio"],
  edit_lead_tag: ["dispara_automacao", "sequencia_muda_etiqueta"],
  internal_task: ["aviso_interno", "sequencia_cria_tarefa"],
};

export function efeitosDosPassos(
  grafo: FlowGraph, quantidade: number | null, origem: Pick<EfeitoPrevisto, "origem" | "origem_id">, gatilho?: TriggerConfig | null,
): EfeitoPrevisto[] {
  // Mover o negócio quando o cliente responde é ajuste do gatilho, e não passo do desenho: a consequência é a mesma.
  const moveAoResponder = gatilho?.kind === "stage_change" && gatilho.move_to_stage_on_reply;
  const tipos = new Set([...(moveAoResponder ? (["move_lead"] as const) : []), ...grafo.nodes.map((n) => n.type)]);
  const passos = [...tipos].flatMap((tipo): EfeitoPrevisto[] => {
    const efeito = PASSOS_COM_EFEITO[tipo];
    return efeito ? [{ classe: efeito[0], codigo: efeito[1], quantidade, ...origem }] : [];
  });
  const encadeia = grafo.nodes.some((n) => n.type === "end" && n.config.ao_finalizar?.tipo === "proximo_fluxo");
  return encadeia ? [...passos, { classe: "fala_com_cliente", codigo: "sequencia_chama_outra", quantidade, ...origem }] : passos;
}

/** Tudo o que uma sequência provoca além de falar com o cliente: o crédito de quando a IA escreve, e os passos dela. */
export const efeitosDaSequencia = (...[grafo, quantidade, origem, gatilho]: Parameters<typeof efeitosDosPassos>): EfeitoPrevisto[] => [
  ...(fluxoPedeAgente(grafo) ? [{ classe: "gasta_credito" as const, codigo: "ia_escreve_a_mensagem", quantidade, ...origem }] : []),
  ...efeitosDosPassos(grafo, quantidade, origem, gatilho),
];

/** O total da proposta: um efeito por origem. Quantidade que não se conta não vira número somada a outra. */
export function somarEfeitos(efeitos: readonly EfeitoPrevisto[]): EfeitoPrevisto[] {
  const total = new Map<string, EfeitoPrevisto>();
  for (const e of efeitos) {
    const chave = `${e.classe}|${e.codigo}|${e.origem_id ?? e.origem ?? ""}`;
    const atual = total.get(chave);
    if (!atual) total.set(chave, { ...e });
    else atual.quantidade = atual.quantidade === null || e.quantidade === null ? null : atual.quantidade + e.quantidade;
  }
  return [...total.values()];
}
