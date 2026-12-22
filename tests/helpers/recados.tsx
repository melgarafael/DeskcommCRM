import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";

import type { PainelDosRecados, RecadoNaTela } from "@/lib/recados/painel";

type AvisoNaTela = Extract<RecadoNaTela, { tipo: "aviso" }>;
type OportunidadeNaTela = Extract<RecadoNaTela, { tipo: "oportunidade" }>;

const comum = (id: string) => ({
  id,
  titulo: `Título de ${id}`,
  resumo: `Resumo de ${id}`,
  corpo: `Corpo de ${id}`,
  publicado_em: "2026-12-01T12:00:00.000Z",
  expira_em: "2027-01-15T12:00:00.000Z",
  visto: false,
});

export function aviso(id: string, mudancas: Partial<Omit<AvisoNaTela, "tipo">> = {}): RecadoNaTela {
  return { ...comum(id), tipo: "aviso", gravidade: "normal", ...mudancas };
}

export function oportunidade(id: string, mudancas: Partial<Omit<OportunidadeNaTela, "tipo">> = {}): RecadoNaTela {
  return { ...comum(id), tipo: "oportunidade", ...mudancas };
}

/** O `estado` do painel numa situação; `em` é a hora do último pedido (e da confirmação, se deu certo). */
export function situacaoDeTeste(
  situacao: PainelDosRecados["estado"]["situacao"],
  em: string | null = null,
): PainelDosRecados["estado"] {
  return { ultima_confirmacao: situacao === "ok" ? em : null, ultima_tentativa: em, situacao };
}

/** O painel de quem já passou da estreia, com a marca do produto, tudo ligado, a busca em dia e nenhum recado. */
export function painelDeTeste(mudancas: Partial<PainelDosRecados> = {}): PainelDosRecados {
  return {
    marca_propria: false,
    preferencias: {
      geral: true,
      avisos: true,
      oportunidades: true,
      travadas: { geral: false, avisos: false, oportunidades: false },
    },
    estreia: { apresentacao_vista: true, busca_liberada: true, ja_buscou: true },
    faixa: null,
    estado: situacaoDeTeste("ok", "2026-12-21T14:32:00.000Z"),
    recados: [],
    ...mudancas,
  };
}

/**
 * O painel depois de um `PATCH .../preferencias`, como o servidor o aplica: só as
 * chaves que o corpo NOMEOU mudam. O dublê da API usa isto para a releitura
 * devolver o que ficou gravado — é contra ela que a tela mede o gesto seguinte.
 */
export function comChavesAplicadas(painel: PainelDosRecados, corpo: unknown): PainelDosRecados {
  const pedido = corpo as Partial<Record<"geral" | "avisos" | "oportunidades", boolean>>;
  const nomeadas = Object.fromEntries(
    (["geral", "avisos", "oportunidades"] as const).flatMap((chave) =>
      pedido[chave] === undefined ? [] : [[chave, pedido[chave]]],
    ),
  );
  return { ...painel, preferencias: { ...painel.preferencias, ...nomeadas } };
}

export function renderComConsultas(ui: ReactElement) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const embrulhar = (no: ReactElement) => <QueryClientProvider client={cliente}>{no}</QueryClientProvider>;
  const tela = render(embrulhar(ui));
  return { ...tela, cliente, rerender: (no: ReactElement) => tela.rerender(embrulhar(no)) };
}
