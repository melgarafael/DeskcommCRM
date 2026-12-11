/**
 * O ROBÔ DE SINCRONIZAÇÃO da hotelaria: para o adaptador de PMS que sabe BUSCAR
 * (`sincronizar`), a cada 10 minutos UMA propriedade relê o que mudou no PMS.
 * Quem chama é `app/api/v1/cron/hotelaria-sincronizar` (T4 do plano).
 *
 * Hoje o conjunto é VAZIO: o universal só recebe webhook. A rodada sai antes de
 * ler qualquer tabela quando nenhum adaptador registrado sincroniza.
 *
 * ─── A fila (anti-morte) ────────────────────────────────────────────────────
 * A vez é de quem está há mais tempo sem ser tentado: `max(ultima_sincronizacao_em,
 * ultimo_erro_em)`, nulos primeiro. A propriedade que falha registra
 * `ultimo_erro_em` e vai para o fim, sem tirar a vez das outras; a que dá certo
 * grava `ultima_sincronizacao_em` com o INÍCIO da rodada. A janela pedida ao PMS
 * começa 10 minutos antes da última sincronização boa: o que chega repetido vira
 * recibo `repetido` (a chave da entrega), nunca evento em dobro.
 *
 * Falhas seguidas somam em `falhas_seguidas` e abrem o MESMO aviso da entrega
 * recusada na travessia do limite. Nunca lança: falha de uma propriedade vira
 * contagem, log e `ultimo_erro`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ADAPTADORES } from "@/lib/hotelaria/adaptadores";
import { MAXIMO_POR_SINCRONIZACAO, type AdaptadorDePms } from "@/lib/hotelaria/adaptadores/porta";
import { abrirAvisoDeFalha, LIMITE_DE_FALHAS, resolverAvisoDeFalha } from "@/lib/hotelaria/avisos";
import type { ReservaCanonica } from "@/lib/hotelaria/contrato";
import { processarEntrega } from "@/lib/hotelaria/ingestao";
import { hotelariaLigada } from "@/lib/hotelaria/modulo";
import {
  COLUNAS_DA_LIDA,
  contextoDoAdaptador,
  propriedadeDaLinha,
  type LinhaDaPropriedade,
} from "@/lib/hotelaria/propriedade";
import { logger } from "@/lib/logger";

/** Quantas candidatas a rodada lê para achar a primeira de empresa ligada. */
const CANDIDATAS_POR_RODADA = 20;
/** Sobreposição da janela: o que o PMS gravou perto da virada não se perde. */
const SOBREPOSICAO_MS = 10 * 60 * 1000;
/** Primeira sincronização: um dia para trás. */
const PRIMEIRA_JANELA_MS = 24 * 60 * 60 * 1000;

export interface ResultadoDaSincronizacao {
  /** Propriedades em que a rodada mexeu (0 ou 1). */
  examinadas: number;
  reservas_lidas: number;
  processadas: number;
  falhas: number;
}

const NADA: ResultadoDaSincronizacao = { examinadas: 0, reservas_lidas: 0, processadas: 0, falhas: 0 };

function instante(texto: unknown): number {
  if (typeof texto !== "string") return -Infinity;
  const t = Date.parse(texto);
  return Number.isNaN(t) ? -Infinity : t;
}

async function registrarFalhaDaRodada(
  admin: SupabaseClient,
  linha: LinhaDaPropriedade,
  motivo: string,
  agora: Date,
  requestId: string,
) {
  const propriedade = propriedadeDaLinha(linha);
  const falhas = propriedade.falhas_seguidas + 1;
  const { error } = await admin
    .from("hotelaria_propriedades")
    .update({ falhas_seguidas: falhas, ultimo_erro: motivo.slice(0, 1000), ultimo_erro_em: agora.toISOString() })
    .eq("organization_id", propriedade.organization_id)
    .eq("id", propriedade.id);
  if (error) {
    logger.error("[hotelaria.sincronizar] falha não foi registrada na propriedade", {
      requestId,
      organization_id: propriedade.organization_id,
      erro: error.message,
    });
  }
  if (falhas === LIMITE_DE_FALHAS) await abrirAvisoDeFalha(admin, propriedade, motivo);
}

/**
 * Uma rodada. `adaptadores` e `agora` são injetáveis para o teste; em produção
 * vêm do registro e do relógio.
 */
export async function sincronizarUmaPropriedade(
  admin: SupabaseClient,
  requestId: string,
  opcoes: { adaptadores?: Readonly<Record<string, AdaptadorDePms>>; agora?: Date } = {},
): Promise<ResultadoDaSincronizacao> {
  const registro = opcoes.adaptadores ?? ADAPTADORES;
  const agora = opcoes.agora ?? new Date();
  const quemSincroniza = Object.values(registro).filter((a) => typeof a.sincronizar === "function");
  if (quemSincroniza.length === 0) return NADA;

  // Varredura da INSTALAÇÃO (é um robô): sem organização no filtro de propósito.
  // A organização de cada linha é a da própria linha, e tudo que vem depois
  // filtra por ela.
  const { data, error } = await admin
    .from("hotelaria_propriedades")
    .select(`${COLUNAS_DA_LIDA}, credenciais_cifradas, ultima_sincronizacao_em, ultimo_erro_em`)
    .eq("ativa", true)
    .in(
      "adaptador",
      quemSincroniza.map((a) => a.id),
    )
    .order("ultima_sincronizacao_em", { ascending: true, nullsFirst: true })
    .limit(CANDIDATAS_POR_RODADA);
  if (error) throw new Error(`hotelaria: leitura das propriedades falhou: ${error.message}`);

  const candidatas = ((data ?? []) as LinhaDaPropriedade[]).sort(
    (a, b) =>
      Math.max(instante(a.ultima_sincronizacao_em), instante(a.ultimo_erro_em)) -
      Math.max(instante(b.ultima_sincronizacao_em), instante(b.ultimo_erro_em)),
  );

  for (const linha of candidatas) {
    const orgId = String(linha.organization_id);
    if (!(await hotelariaLigada(admin, orgId))) continue;
    const adaptador = registro[String(linha.adaptador)];
    if (!adaptador?.sincronizar) continue;
    return sincronizarPropriedade(admin, requestId, linha, adaptador, agora);
  }
  return NADA;
}

async function sincronizarPropriedade(
  admin: SupabaseClient,
  requestId: string,
  linha: LinhaDaPropriedade,
  adaptador: AdaptadorDePms,
  agora: Date,
): Promise<ResultadoDaSincronizacao> {
  const propriedade = propriedadeDaLinha(linha);
  const falhou = async (motivo: string): Promise<ResultadoDaSincronizacao> => {
    logger.warn("[hotelaria.sincronizar] a propriedade não sincronizou; volta ao fim da fila", {
      requestId,
      organization_id: propriedade.organization_id,
      propriedade_id: propriedade.id,
      motivo,
    });
    await registrarFalhaDaRodada(admin, linha, motivo, agora, requestId);
    return { examinadas: 1, reservas_lidas: 0, processadas: 0, falhas: 1 };
  };

  const c = await contextoDoAdaptador(
    admin,
    { ...propriedade, credenciais_cifradas: (linha.credenciais_cifradas as string | null) ?? null },
    adaptador,
  );
  if (!c.ok) return falhou(c.motivo);

  const ultima = instante(linha.ultima_sincronizacao_em);
  const desde = new Date(Number.isFinite(ultima) ? ultima - SOBREPOSICAO_MS : agora.getTime() - PRIMEIRA_JANELA_MS);
  const contexto = { ...c.contexto, agora: () => agora };

  const reservas: ReservaCanonica[] = [];
  try {
    for await (const r of adaptador.sincronizar!(
      { ...contexto, propriedadeId: propriedade.id, mapeamento: propriedade.mapeamento },
      desde,
    )) {
      reservas.push(r);
      if (reservas.length >= MAXIMO_POR_SINCRONIZACAO) break;
    }
  } catch (err) {
    return falhou(`o sistema do hotel não respondeu à sincronização: ${err instanceof Error ? err.message : String(err)}`);
  }

  let processadas = 0;
  if (reservas.length > 0) {
    let resultado;
    try {
      resultado = await processarEntrega(admin, {
        propriedade,
        origem: "sincronizacao",
        canonico: true,
        payload: reservas,
        requestId,
        contexto,
      });
    } catch (err) {
      return falhou(`a gravação das reservas falhou: ${err instanceof Error ? err.message : String(err)}`);
    }
    // 422: a ingestão já registrou a falha (recibo, `falhas_seguidas`,
    // `ultimo_erro_em`): a janela fica onde estava e a vez passa.
    if (resultado.http === 422) return { examinadas: 1, reservas_lidas: reservas.length, processadas: 0, falhas: 1 };
    processadas = resultado.recibos.filter((r) => r.estado === "processado").length;
  }

  // Com reservas, a ingestão já zerou as falhas e fechou o aviso; sem nenhuma,
  // a rodada que deu certo faz o mesmo aqui.
  const zerarFalhas = reservas.length === 0 && propriedade.falhas_seguidas > 0;
  const { error } = await admin
    .from("hotelaria_propriedades")
    .update({ ultima_sincronizacao_em: agora.toISOString(), ...(zerarFalhas ? { falhas_seguidas: 0 } : {}) })
    .eq("organization_id", propriedade.organization_id)
    .eq("id", propriedade.id);
  if (error) {
    logger.error("[hotelaria.sincronizar] a marca da sincronização não foi gravada", {
      requestId,
      organization_id: propriedade.organization_id,
      erro: error.message,
    });
  }
  if (zerarFalhas) await resolverAvisoDeFalha(admin, propriedade);
  return { examinadas: 1, reservas_lidas: reservas.length, processadas, falhas: 0 };
}
