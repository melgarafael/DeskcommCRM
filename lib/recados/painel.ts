/**
 * O que a tela recebe (desenho: C12, `GET /api/v1/system/recados`) e o booleano do
 * cabeçalho (C8). Aqui as peças puras se juntam: chaves (C6) → estreia (C5) →
 * busca (C4) → exibição (C2/C3) → faixa (C5a).
 *
 * Quem chama já conferiu `podeVerRecados` — exceto `recadosNoCabecalho`, que
 * confere sozinho para que, a quem não passa, a leitura nem aconteça.
 */
import type { AuthUser } from "@/lib/auth/types";
import { env } from "@/lib/env";

import { atualizarRecados, esquecerRecados, recadosEmMemoria, type RecadosEmMemoria, type SituacaoDaBusca } from "./busca";
import { chavesEmVigor } from "./chaves";
import type { Recado } from "./conteudo";
import { levaAoRepositorioDoProduto } from "./destinos";
import { buscaLiberada, estreiaEmCurso } from "./estreia";
import { lerEstadoDosRecados, type EstadoDosRecados } from "./estado";
import { confirmacaoValida, marcaDe, recadosVisiveis } from "./exibicao";
import { escolherFaixa, type Faixa } from "./faixa";
import { resolverPreferencias, tipoLigado, TIPOS, type AmbienteDosRecados, type Preferencias } from "./preferencias";
import { podeVerRecados, temMarcaPropria } from "./quem-ve";

export function ambienteDosRecados(): AmbienteDosRecados {
  return {
    RECADOS_GERAL: env.RECADOS_GERAL,
    RECADOS_AVISOS: env.RECADOS_AVISOS,
    RECADOS_OPORTUNIDADES: env.RECADOS_OPORTUNIDADES,
  };
}

export interface ContextoDosRecados {
  readonly estado: EstadoDosRecados;
  readonly preferencias: Preferencias;
  /** O que pode aparecer, por tipo, já com a marca própria aplicada. */
  readonly aviso: boolean;
  readonly oportunidade: boolean;
  /** Marca própria, ou marca que não pôde ser lida: a tela nem cita oportunidade. */
  readonly marcaPropria: boolean;
}

/** Uma leitura de `platform_config` e uma da marca. `"erro"` = tudo desligado. */
export async function lerContextoDosRecados(): Promise<ContextoDosRecados | "erro"> {
  const [estado, marcaPropria] = await Promise.all([
    lerEstadoDosRecados(chavesEmVigor().map((c) => c.id)),
    temMarcaPropria(),
  ]);
  if (estado === "erro") return "erro";
  const ambiente = ambienteDosRecados();
  return {
    estado,
    preferencias: resolverPreferencias(estado.linhas, ambiente),
    aviso: tipoLigado(TIPOS.aviso, estado.linhas, ambiente),
    oportunidade: tipoLigado(TIPOS.oportunidade, estado.linhas, ambiente) && !marcaPropria,
    marcaPropria,
  };
}

/** Os recados que aparecem e a faixa escolhida — sem buscar nada. */
export function vistaDosRecados(
  ctx: ContextoDosRecados,
  memoria: RecadosEmMemoria,
  agora: number,
): { readonly visiveis: Recado[]; readonly faixa: Faixa | null } {
  const visiveis =
    memoria.arquivo && confirmacaoValida(memoria.confirmadoEm, agora)
      ? recadosVisiveis(memoria.arquivo.recados, {
          agora,
          aviso: ctx.aviso,
          oportunidade: ctx.oportunidade,
          marcas: ctx.estado.marcas,
        })
      : [];
  const faixa = escolherFaixa(
    {
      visiveis,
      marcas: ctx.estado.marcas,
      // Só se anuncia o canal a quem ele está ligado. Com tudo desligado — pelo
      // `.env`, ou por quem administra, em outra aba — a faixa diria "você
      // escolhe o que recebe" a quem já escolheu, e o "Desfazer" dela não teria
      // o que devolver.
      estreiaEmCurso: (ctx.aviso || ctx.oportunidade) && estreiaEmCurso(ctx.estado, agora),
      avisoExibidoEm: ctx.estado.avisoExibidoEm,
      faixaEmExibicao: ctx.estado.faixaEmExibicao,
      ultimaFaixaOportunidadeEm: ctx.estado.ultimaFaixaOportunidadeEm,
    },
    agora,
  );
  return { visiveis, faixa };
}

export type SituacaoDosRecados =
  | SituacaoDaBusca
  | "nunca_buscou"
  | "ainda_nao_buscou_desde_que_religou"
  | "sem_confirmacao"
  /** Nenhuma chave pública em vigor (um fork que esvaziou `CHAVES_EMBUTIDAS` e não pôs a sua no `.env`): o canal não existe. */
  | "canal_inativo";

export type RecadoNaTela = Recado & { readonly visto: boolean };

export interface PainelDosRecados {
  /** Marca própria (ou ilegível): só avisos sobre o sistema, e a tela não cita nem oferece oportunidade. */
  readonly marca_propria: boolean;
  readonly preferencias: Preferencias;
  readonly estreia: { readonly apresentacao_vista: boolean; readonly busca_liberada: boolean; readonly ja_buscou: boolean };
  readonly faixa: Faixa | null;
  readonly estado: {
    readonly ultima_confirmacao: string | null;
    /** A hora do último pedido que saiu, tenha dado certo ou não. Mora na memória do processo, como a situação. */
    readonly ultima_tentativa: string | null;
    readonly situacao: SituacaoDosRecados;
  };
  readonly recados: readonly RecadoNaTela[];
}

function situacaoDe(memoria: RecadosEmMemoria, estado: EstadoDosRecados, agora: number): SituacaoDosRecados {
  const tentativa = memoria.ultimaTentativa;
  if (!tentativa) return estado.primeiraBuscaEm === null ? "nunca_buscou" : "ainda_nao_buscou_desde_que_religou";
  if (tentativa.situacao === "recusado") return "recusado";
  if (memoria.confirmadoEm !== null && !confirmacaoValida(memoria.confirmadoEm, agora)) return "sem_confirmacao";
  return tentativa.situacao;
}

/** Nada buscado, nada mostrado, tudo desligado — o canal dormente e a leitura que falhou. */
function painelVazio(situacao: "canal_inativo" | "erro_interno"): PainelDosRecados {
  const travadas = resolverPreferencias(new Map(), ambienteDosRecados()).travadas;
  return {
    // Sem leitura da marca, vale a falha fechada de `temMarcaPropria`.
    marca_propria: true,
    preferencias: { geral: false, avisos: false, oportunidades: false, travadas },
    estreia: { apresentacao_vista: false, busca_liberada: false, ja_buscou: false },
    faixa: null,
    estado: { ultima_confirmacao: null, ultima_tentativa: null, situacao },
    recados: [],
  };
}

/**
 * O painel inteiro. Pode buscar (no máximo 5 s de espera), e só se: o canal está
 * ativo, a leitura das chaves deu certo, algum tipo está ligado e a estreia
 * liberou. Com tudo desligado, a memória é apagada.
 */
export async function lerPainelDosRecados(agora: number = Date.now()): Promise<PainelDosRecados> {
  // Canal dormente (nenhuma chave pública): nem o banco é lido.
  if (chavesEmVigor().length === 0) return painelVazio("canal_inativo");
  const ctx = await lerContextoDosRecados();
  if (ctx === "erro") return painelVazio("erro_interno");

  const liberada = buscaLiberada(ctx.estado, agora);
  if (!ctx.aviso && !ctx.oportunidade) esquecerRecados();
  else if (liberada) await atualizarRecados(ctx.estado, agora);

  const memoria = recadosEmMemoria();
  const { visiveis, faixa } = vistaDosRecados(ctx, memoria, agora);
  return {
    marca_propria: ctx.marcaPropria,
    preferencias: ctx.preferencias,
    estreia: {
      apresentacao_vista: ctx.estado.apresentacaoVistaEm !== null,
      busca_liberada: liberada,
      ja_buscou: ctx.estado.primeiraBuscaEm !== null || memoria.ultimaTentativa !== null,
    },
    faixa,
    estado: {
      ultima_confirmacao: memoria.confirmadoEm === null ? null : new Date(memoria.confirmadoEm).toISOString(),
      ultima_tentativa: memoria.ultimaTentativa === null ? null : new Date(memoria.ultimaTentativa.em).toISOString(),
      situacao: situacaoDe(memoria, ctx.estado, agora),
    },
    recados: visiveis.map((r) => ({ ...semLinkDoProduto(r, ctx.marcaPropria), visto: marcaDe(ctx.estado.marcas, r.id) === "visto" })),
  };
}

/**
 * Com marca própria, o endereço do produto não chega à tela — a mesma regra do
 * pedido de estrela (`lib/branding.ts`). O aviso fica; o link dele sai.
 */
function semLinkDoProduto(recado: Recado, marcaPropria: boolean): Recado {
  if (!marcaPropria || !recado.acao || !levaAoRepositorioDoProduto(recado.acao.url)) return recado;
  return { ...recado, acao: undefined };
}

/**
 * O ícone de recados entra no cabeçalho? Calculado no servidor (no layout) para o
 * cabeçalho não pular. Nenhuma busca; para quem não vê, nenhuma leitura.
 */
export async function recadosNoCabecalho(
  user: Pick<AuthUser, "is_platform_admin" | "platform_admin_scope" | "support">,
): Promise<boolean> {
  if (!podeVerRecados(user)) return false;
  const ctx = await lerContextoDosRecados();
  return ctx !== "erro" && (ctx.aviso || ctx.oportunidade);
}
