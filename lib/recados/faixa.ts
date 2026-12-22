/**
 * A faixa de recado no topo e as marcas de cada recado (desenho: C5a). Puro,
 * com o relógio injetado.
 *
 * O SERVIDOR escolhe qual faixa existe — nunca há duas — e a tela decide quando
 * desenhá-la. "Uma vez por recado" e "oportunidade só 1 vez a cada 7 dias" moram
 * aqui, onde quem publica não os contorna: a hora da última faixa de
 * oportunidade é da instalação, e não o `publicado_em`, que quem publica escolhe.
 */
import type { Recado } from "./conteudo";
import type { FaixaEmExibicao, Marca } from "./estado";
import { marcaDe } from "./exibicao";

const UM_DIA_MS = 24 * 60 * 60 * 1000;
const SETE_DIAS_MS = 7 * UM_DIA_MS;

export type TipoDaFaixa = "seguranca" | "estreia" | "aviso" | "oportunidade" | "contagem";

export interface Faixa {
  readonly tipo: TipoDaFaixa;
  /** Os ids que ela anuncia (vazio na estreia). */
  readonly ids: readonly string[];
  readonly avisos: number;
  readonly oportunidades: number;
  /** ISO; `null` enquanto ela não foi desenhada. */
  readonly desde: string | null;
}

export interface EntradaDaFaixa {
  /** Já filtrados por `recadosVisiveis`. */
  readonly visiveis: readonly Recado[];
  readonly marcas: Readonly<Record<string, Marca>>;
  readonly estreiaEmCurso: boolean;
  readonly avisoExibidoEm: number | null;
  readonly faixaEmExibicao: FaixaEmExibicao | null;
  readonly ultimaFaixaOportunidadeEm: number | null;
}

const naoVisto = (marca: Marca | undefined) => marca === undefined || marca === "anunciado";

function faixaDe(recados: readonly Recado[], desde: string | null): Faixa {
  const avisos = recados.filter((r) => r.tipo === "aviso").length;
  const oportunidades = recados.length - avisos;
  const tipo: TipoDaFaixa = recados.length > 1 ? "contagem" : avisos === 1 ? "aviso" : "oportunidade";
  return { tipo, ids: recados.map((r) => r.id), avisos, oportunidades, desde };
}

export function escolherFaixa(e: EntradaDaFaixa, agora: number): Faixa | null {
  // 1. Segurança: aviso crítico visível e ainda não aberto. Enquanto existir, é só ela.
  const critico = e.visiveis.find((r) => r.tipo === "aviso" && r.gravidade === "critico" && naoVisto(marcaDe(e.marcas, r.id)));
  if (critico) return { tipo: "seguranca", ids: [critico.id], avisos: 1, oportunidades: 0, desde: null };

  // 2. Estreia.
  if (e.estreiaEmCurso) {
    return {
      tipo: "estreia",
      ids: [],
      avisos: 0,
      oportunidades: 0,
      desde: e.avisoExibidoEm === null ? null : new Date(e.avisoExibidoEm).toISOString(),
    };
  }

  // 3. A faixa em exibição sobrevive à troca de tela, de sessão e de aparelho, por 24 h.
  const emExibicao = e.faixaEmExibicao;
  if (emExibicao && agora < emExibicao.desde + UM_DIA_MS) {
    const ainda = e.visiveis.filter((r) => emExibicao.ids.includes(r.id) && naoVisto(marcaDe(e.marcas, r.id)));
    if (ainda.length > 0) return faixaDe(ainda, new Date(emExibicao.desde).toISOString());
  }

  // 4. Novos: sem marca nenhuma. A oportunidade fora da janela de 7 dias fica só na
  //    gaveta — e ganha a faixa dela quando a janela abrir, se ninguém a viu antes.
  const janelaFechada =
    e.ultimaFaixaOportunidadeEm !== null && agora < e.ultimaFaixaOportunidadeEm + SETE_DIAS_MS;
  const novos = e.visiveis.filter(
    (r) => marcaDe(e.marcas, r.id) === undefined && !(r.tipo === "oportunidade" && janelaFechada),
  );
  return novos.length > 0 ? faixaDe(novos, null) : null;
}

export interface MudancaDaFaixa {
  readonly mudou: boolean;
  readonly marcas: Readonly<Record<string, Marca>>;
  /** `undefined` = não mexe; `null` = apaga a linha. */
  readonly faixaEmExibicao: FaixaEmExibicao | null | undefined;
  readonly ultimaFaixaOportunidadeEm: number | undefined;
  /** Os ids aceitos — só os da faixa escolhida agora. */
  readonly ids: readonly string[];
}

/**
 * O que a tela avisou: `exibida` (desenhou de verdade) ou `encerrada` (o X ou o
 * "Ver"). Ids que não são os da faixa escolhida AGORA são ignorados — a tela não
 * escolhe faixa, nem marca recado que não anunciou.
 */
export function aplicarEventoDaFaixa(
  evento: "exibida" | "encerrada",
  idsPedidos: readonly string[],
  faixa: Faixa | null,
  atual: Pick<EntradaDaFaixa, "marcas" | "faixaEmExibicao" | "visiveis">,
  agora: number,
): MudancaDaFaixa {
  const ids = faixa ? faixa.ids.filter((id) => idsPedidos.includes(id)) : [];
  const nada: MudancaDaFaixa = {
    mudou: false,
    marcas: atual.marcas,
    faixaEmExibicao: undefined,
    ultimaFaixaOportunidadeEm: undefined,
    ids,
  };
  if (!faixa || ids.length === 0) return nada;

  if (evento === "encerrada") {
    // A de segurança não encerra: sai de vez quando o aviso é aberto.
    if (faixa.tipo === "seguranca" || !atual.faixaEmExibicao) return nada;
    return { ...nada, mudou: true, faixaEmExibicao: null };
  }

  const marcas = { ...atual.marcas };
  let mudou = false;
  for (const id of ids) {
    if (marcaDe(marcas, id) === undefined) {
      marcas[id] = "anunciado";
      mudou = true;
    }
  }
  if (faixa.tipo === "seguranca") return { ...nada, mudou, marcas };

  // A faixa em exibição desenhada de novo (outra tela, outro aparelho, ou com um
  // recado a menos porque foi visto) mantém o `desde` e não reabre a janela de 7 dias.
  const emExibicao = atual.faixaEmExibicao;
  if (emExibicao && agora < emExibicao.desde + UM_DIA_MS && ids.every((id) => emExibicao.ids.includes(id))) {
    return { ...nada, mudou, marcas };
  }

  const temOportunidade = atual.visiveis.some((r) => ids.includes(r.id) && r.tipo === "oportunidade");
  return {
    mudou: true,
    marcas,
    faixaEmExibicao: { ids, desde: agora },
    ultimaFaixaOportunidadeEm: temOportunidade ? agora : undefined,
    ids,
  };
}

const PODE_IR_PARA: Readonly<Record<Marca | "nenhuma", readonly Marca[]>> = {
  nenhuma: ["visto", "dispensado"],
  anunciado: ["visto", "dispensado"],
  visto: ["dispensado"],
  // A única volta: o "Desfazer" de dispensar devolve a `visto`.
  dispensado: ["visto"],
};

/** O que a tela pode pedir: `anunciado` é só do servidor, quando a faixa aparece. */
export type MarcaPedida = Exclude<Marca, "anunciado">;

/**
 * Marcas pedidas pela tela (abrir a gaveta, abrir um recado, dispensar). Só para
 * a frente; recado que não está no arquivo atual é ignorado.
 */
export function aplicarMarcas(
  atuais: Readonly<Record<string, Marca>>,
  pedidas: Readonly<Record<string, MarcaPedida>>,
  idsDoArquivo: ReadonlySet<string>,
): {
  readonly mudou: boolean;
  readonly marcas: Readonly<Record<string, Marca>>;
  readonly aplicadas: Readonly<Record<string, MarcaPedida>>;
} {
  const marcas = { ...atuais };
  const aplicadas: Record<string, MarcaPedida> = {};
  for (const [id, pedida] of Object.entries(pedidas)) {
    if (!idsDoArquivo.has(id)) continue;
    if (!PODE_IR_PARA[marcaDe(atuais, id) ?? "nenhuma"].includes(pedida)) continue;
    marcas[id] = pedida;
    aplicadas[id] = pedida;
  }
  return { mudou: Object.keys(aplicadas).length > 0, marcas, aplicadas };
}
