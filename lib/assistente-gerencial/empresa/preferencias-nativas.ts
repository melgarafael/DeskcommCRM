import "server-only";
import { createClient } from "@/lib/supabase/server";
import {
  corPorCanalLigada,
  duplicadosPorNomeLigado,
  telefoneDeFichaVaziaLigado,
  nomeInformadoLigado,
  avisoDeTransferenciaLigado,
  avisoDeTransferenciaComNomeLigado,
  limiteDoPesoDaMemoria,
} from "@/lib/schemas/settings";
import { origemPorHorarioLigada } from "@/lib/leads/origem-por-horario";
import { bloqueioDeChamadasLigado } from "@/lib/organizacao/bloqueio-de-chamadas";
import { Impedimento } from "../catalogo/preparar-plano";
import type { Sessao } from "./acesso";
import type { ChaveDePreferencia } from "./preferencias-nativas-schema";
const acoes = {
  cor_por_canal: {
    ler: corPorCanalLigada,
    gravar: async (v: unknown) =>
      typeof v === "boolean" &&
      (await (await import("@/app/actions/settings/definirCorPorCanal")).definirCorPorCanal(v)).ok,
  },
  duplicados_por_nome: {
    ler: duplicadosPorNomeLigado,
    gravar: async (v: unknown) =>
      typeof v === "boolean" &&
      (
        await (
          await import("@/app/actions/settings/definirDuplicadosPorNome")
        ).definirDuplicadosPorNome(v)
      ).ok,
  },
  telefone_ficha_vazia: {
    ler: telefoneDeFichaVaziaLigado,
    gravar: async (v: unknown) =>
      typeof v === "boolean" &&
      (
        await (
          await import("@/app/actions/settings/definirTelefoneDeFichaVazia")
        ).definirTelefoneDeFichaVazia(v)
      ).ok,
  },
  nome_informado: {
    ler: nomeInformadoLigado,
    gravar: async (v: unknown) =>
      typeof v === "boolean" &&
      (await (await import("@/app/actions/settings/definirNomeInformado")).definirNomeInformado(v))
        .ok,
  },
  aviso_transferencia: {
    ler: avisoDeTransferenciaLigado,
    gravar: async (v: unknown) =>
      typeof v === "boolean" &&
      (
        await (
          await import("@/app/actions/settings/definirAvisoDeTransferencia")
        ).definirAvisoDeTransferencia(v)
      ).ok,
  },
  nome_na_transferencia: {
    ler: avisoDeTransferenciaComNomeLigado,
    gravar: async (v: unknown) =>
      typeof v === "boolean" &&
      (
        await (
          await import("@/app/actions/settings/definirNomeNaTransferencia")
        ).definirNomeNaTransferencia(v)
      ).ok,
  },
  origem_por_horario: {
    ler: origemPorHorarioLigada,
    gravar: async (v: unknown) =>
      typeof v === "boolean" &&
      (
        await (
          await import("@/app/actions/settings/definirOrigemPorHorario")
        ).definirOrigemPorHorario(v)
      ).ok,
  },
  bloqueio_chamadas: {
    ler: bloqueioDeChamadasLigado,
    gravar: async (v: unknown) =>
      typeof v === "boolean" &&
      (
        await (
          await import("@/app/actions/settings/definirBloqueioDeChamadas")
        ).definirBloqueioDeChamadas(v)
      ).ok,
  },
  aviso_peso_memoria_tokens: {
    ler: limiteDoPesoDaMemoria,
    gravar: async (v: unknown) =>
      typeof v === "number" &&
      (
        await (
          await import("@/app/actions/settings/definirLimiteDoPesoDaMemoria")
        ).definirLimiteDoPesoDaMemoria(v)
      ).ok,
  },
} satisfies Record<
  ChaveDePreferencia,
  { ler: (s: unknown) => number | boolean; gravar: (v: unknown) => Promise<boolean> }
>;
export async function lerPreferencia(c: Sessao, g: ChaveDePreferencia) {
  const db = await createClient();
  const { data, error } = await db
    .from("organizations")
    .select("settings")
    .eq("id", c.org)
    .single();
  if (error || !data) throw new Impedimento("Não consegui conferir as preferências da empresa.");
  const acao = acoes[g];
  return {
    d: { valor: acao.ler(data.settings) } as Record<string, unknown>,
    executar: (corpo: Record<string, unknown>) => acao.gravar(corpo.valor),
  };
}
