// @vitest-environment node
/**
 * A escolha da faixa no topo e as marcas (desenho: C5a), com o relógio injetado.
 */
import { describe, expect, it } from "vitest";

import { lerRecado, type Recado } from "./conteudo";
import type { Marca } from "./estado";
import { recadosVisiveis } from "./exibicao";
import { aplicarEventoDaFaixa, aplicarMarcas, escolherFaixa, type EntradaDaFaixa } from "./faixa";

const HORA = 60 * 60 * 1000;
const DIA = 24 * HORA;
const AGORA = Date.parse("2027-01-20T12:00:00Z");

function recado(id: string, tipo: "aviso" | "oportunidade" | "critico"): Recado {
  const campos = {
    id,
    titulo: "t",
    resumo: "r",
    corpo: "c",
    publicado_em: "2027-01-19T12:00:00Z",
    expira_em: "2027-03-01T00:00:00Z",
  };
  if (tipo === "oportunidade") return { ...campos, tipo };
  return { ...campos, tipo: "aviso", gravidade: tipo === "critico" ? "critico" : "normal" };
}

const AV = recado("aviso-um", "aviso");
const OP = recado("oportunidade-um", "oportunidade");
const CR = recado("critico-um", "critico");

function entrada(extra: Partial<EntradaDaFaixa> = {}): EntradaDaFaixa {
  return {
    visiveis: [],
    marcas: {},
    estreiaEmCurso: false,
    avisoExibidoEm: null,
    faixaEmExibicao: null,
    ultimaFaixaOportunidadeEm: null,
    ...extra,
  };
}

describe("escolherFaixa", () => {
  it("crítico não aberto → só a de segurança, mesmo com estreia e avisos novos", () => {
    const f = escolherFaixa(entrada({ visiveis: [AV, CR, OP], estreiaEmCurso: true }), AGORA);
    expect(f).toMatchObject({ tipo: "seguranca", ids: ["critico-um"] });
    // `anunciado` não basta: só `visto` (aberto) tira a faixa de segurança.
    expect(escolherFaixa(entrada({ visiveis: [CR], marcas: { "critico-um": "anunciado" } }), AGORA)?.tipo).toBe(
      "seguranca",
    );
    expect(escolherFaixa(entrada({ visiveis: [CR], marcas: { "critico-um": "visto" } }), AGORA)).toBeNull();
  });

  it("a estreia vem antes de aviso novo", () => {
    expect(escolherFaixa(entrada({ visiveis: [AV], estreiaEmCurso: true }), AGORA)?.tipo).toBe("estreia");
  });

  it("um aviso e uma oportunidade novos → contagem 1 e 1; um só → o tipo dele", () => {
    expect(escolherFaixa(entrada({ visiveis: [AV, OP] }), AGORA)).toMatchObject({
      tipo: "contagem",
      avisos: 1,
      oportunidades: 1,
      desde: null,
    });
    expect(escolherFaixa(entrada({ visiveis: [OP] }), AGORA)?.tipo).toBe("oportunidade");
    expect(escolherFaixa(entrada({ visiveis: [AV] }), AGORA)?.tipo).toBe("aviso");
  });

  it("recado `anunciado` ou `visto` não ganha faixa", () => {
    expect(escolherFaixa(entrada({ visiveis: [AV], marcas: { "aviso-um": "anunciado" } }), AGORA)).toBeNull();
    expect(escolherFaixa(entrada({ visiveis: [AV], marcas: { "aviso-um": "visto" } }), AGORA)).toBeNull();
  });

  it("a faixa em exibição volta igual até desde + 24 h, e some depois com os recados ainda não vistos", () => {
    const marcas: Record<string, Marca> = { "aviso-um": "anunciado", "oportunidade-um": "anunciado" };
    const emExibicao = { ids: ["aviso-um", "oportunidade-um"], desde: AGORA - 23 * HORA };
    const volta = escolherFaixa(entrada({ visiveis: [AV, OP], marcas, faixaEmExibicao: emExibicao }), AGORA);
    expect(volta).toMatchObject({ tipo: "contagem", ids: ["aviso-um", "oportunidade-um"] });
    expect(volta?.desde).toBe(new Date(emExibicao.desde).toISOString());

    const vencida = { ...emExibicao, desde: AGORA - DIA };
    expect(escolherFaixa(entrada({ visiveis: [AV, OP], marcas, faixaEmExibicao: vencida }), AGORA)).toBeNull();
  });

  it("a faixa em exibição recalcula o tipo sobre o que ainda não foi visto", () => {
    const marcas: Record<string, Marca> = { "aviso-um": "visto", "oportunidade-um": "anunciado" };
    const emExibicao = { ids: ["aviso-um", "oportunidade-um"], desde: AGORA - HORA };
    expect(escolherFaixa(entrada({ visiveis: [AV, OP], marcas, faixaEmExibicao: emExibicao }), AGORA)).toMatchObject({
      tipo: "oportunidade",
      ids: ["oportunidade-um"],
    });
  });
});

describe("faixa de oportunidade: 1 vez a cada 7 dias", () => {
  it("6 dias e 23 h depois da última → fora da faixa, e o aviso novo junto ganha a faixa sozinho", () => {
    const ultima = AGORA - (6 * DIA + 23 * HORA);
    expect(escolherFaixa(entrada({ visiveis: [OP], ultimaFaixaOportunidadeEm: ultima }), AGORA)).toBeNull();
    expect(escolherFaixa(entrada({ visiveis: [AV, OP], ultimaFaixaOportunidadeEm: ultima }), AGORA)).toMatchObject({
      tipo: "aviso",
      ids: ["aviso-um"],
    });
  });

  it("7 dias depois → entra; a que esperou a semana ganha a faixa se ninguém a viu", () => {
    expect(
      escolherFaixa(entrada({ visiveis: [OP], ultimaFaixaOportunidadeEm: AGORA - 7 * DIA }), AGORA)?.tipo,
    ).toBe("oportunidade");
    expect(
      escolherFaixa(
        entrada({ visiveis: [OP], marcas: { "oportunidade-um": "visto" }, ultimaFaixaOportunidadeEm: AGORA - 7 * DIA }),
        AGORA,
      ),
    ).toBeNull();
  });

  it("`exibida` com uma oportunidade grava a hora; o `publicado_em` antigo não fura a janela", () => {
    const faixa = escolherFaixa(entrada({ visiveis: [OP] }), AGORA);
    const m = aplicarEventoDaFaixa("exibida", ["oportunidade-um"], faixa, { marcas: {}, faixaEmExibicao: null, visiveis: [OP] }, AGORA);
    expect(m.ultimaFaixaOportunidadeEm).toBe(AGORA);

    const antiga = { ...recado("oportunidade-dois", "oportunidade"), publicado_em: "2026-12-01T00:00:00Z" };
    expect(
      escolherFaixa(entrada({ visiveis: [antiga], ultimaFaixaOportunidadeEm: AGORA - DIA }), AGORA + HORA),
    ).toBeNull();
  });
});

describe("aplicarEventoDaFaixa", () => {
  const atual = { marcas: {}, faixaEmExibicao: null, visiveis: [AV, OP] };

  it("`exibida` marca `anunciado` e grava a faixa em exibição", () => {
    const faixa = escolherFaixa(entrada({ visiveis: [AV, OP] }), AGORA);
    const m = aplicarEventoDaFaixa("exibida", ["aviso-um", "oportunidade-um"], faixa, atual, AGORA);
    expect(m.mudou).toBe(true);
    expect(m.marcas).toEqual({ "aviso-um": "anunciado", "oportunidade-um": "anunciado" });
    expect(m.faixaEmExibicao).toEqual({ ids: ["aviso-um", "oportunidade-um"], desde: AGORA });
  });

  it("ids que não são os da faixa escolhida agora → nada muda", () => {
    const faixa = escolherFaixa(entrada({ visiveis: [AV] }), AGORA);
    const m = aplicarEventoDaFaixa("exibida", ["oportunidade-um", "inventado"], faixa, atual, AGORA);
    expect(m.mudou).toBe(false);
    expect(m.ids).toEqual([]);
  });

  it("a mesma faixa desenhada de novo não muda o `desde` nem reabre a janela de 7 dias", () => {
    const emExibicao = { ids: ["oportunidade-um"], desde: AGORA - HORA };
    const marcas: Record<string, Marca> = { "oportunidade-um": "anunciado" };
    const faixa = escolherFaixa(entrada({ visiveis: [OP], marcas, faixaEmExibicao: emExibicao }), AGORA);
    const m = aplicarEventoDaFaixa("exibida", ["oportunidade-um"], faixa, { marcas, faixaEmExibicao: emExibicao, visiveis: [OP] }, AGORA);
    expect(m).toMatchObject({ mudou: false, faixaEmExibicao: undefined, ultimaFaixaOportunidadeEm: undefined });
  });

  it("`encerrada` apaga a faixa em exibição; os recados continuam `anunciado`", () => {
    const emExibicao = { ids: ["aviso-um"], desde: AGORA - HORA };
    const marcas: Record<string, Marca> = { "aviso-um": "anunciado" };
    const faixa = escolherFaixa(entrada({ visiveis: [AV], marcas, faixaEmExibicao: emExibicao }), AGORA);
    const m = aplicarEventoDaFaixa("encerrada", ["aviso-um"], faixa, { marcas, faixaEmExibicao: emExibicao, visiveis: [AV] }, AGORA);
    expect(m).toMatchObject({ mudou: true, faixaEmExibicao: null, marcas });
    expect(escolherFaixa(entrada({ visiveis: [AV], marcas }), AGORA)).toBeNull();
  });

  it("a de segurança não encerra; sai de vez só quando o aviso é aberto", () => {
    const faixa = escolherFaixa(entrada({ visiveis: [CR] }), AGORA);
    const m = aplicarEventoDaFaixa("encerrada", ["critico-um"], faixa, { marcas: {}, faixaEmExibicao: null, visiveis: [CR] }, AGORA);
    expect(m.mudou).toBe(false);
    expect(escolherFaixa(entrada({ visiveis: [CR] }), AGORA)?.tipo).toBe("seguranca");
  });

  it("a estreia não aceita ids", () => {
    const faixa = escolherFaixa(entrada({ estreiaEmCurso: true }), AGORA);
    expect(aplicarEventoDaFaixa("exibida", ["aviso-um"], faixa, atual, AGORA).mudou).toBe(false);
  });
});

describe("aplicarMarcas", () => {
  const ids = new Set(["a-a-a", "b-b-b"]);

  it("só anda para a frente; a única volta é dispensado → visto (o Desfazer)", () => {
    expect(aplicarMarcas({}, { "a-a-a": "visto" }, ids).marcas).toEqual({ "a-a-a": "visto" });
    expect(aplicarMarcas({ "a-a-a": "visto" }, { "a-a-a": "dispensado" }, ids).mudou).toBe(true);
    expect(aplicarMarcas({ "a-a-a": "dispensado" }, { "a-a-a": "visto" }, ids).marcas).toEqual({ "a-a-a": "visto" });
    expect(aplicarMarcas({ "a-a-a": "visto" }, { "a-a-a": "visto" }, ids).mudou).toBe(false);
  });

  it("recado fora do arquivo atual é ignorado", () => {
    const r = aplicarMarcas({}, { "c-c-c": "visto" }, ids);
    expect(r.mudou).toBe(false);
    expect(r.marcas).toEqual({});
  });
});

/**
 * O id é só um nome, e vem do arquivo publicado. `constructor` cabe no formato do
 * id e é o nome de algo que todo objeto comum herda: lido sem cuidado, o
 * dicionário de marcas devolveria esse algo no lugar de "sem marca". Os
 * dicionários daqui são literais `{}` de propósito — é o caso mais exposto.
 */
describe("id de recado igual ao nome de algo que todo objeto herda", () => {
  // `string`, e não o literal: com o literal, o próprio TypeScript lê `{ [HERDADO]: … }`
  // como o `constructor` que todo objeto herda, e não como uma chave do dicionário.
  const HERDADO = "constructor" as string;
  const critico = recado(HERDADO, "critico");
  const comum = recado(HERDADO, "aviso");
  const semMarcas: Record<string, Marca> = {};

  it("é um id que o leitor do arquivo aceita — a defesa está em quem lê as marcas, não numa lista de ids", () => {
    expect(lerRecado({ ...comum })?.id).toBe(HERDADO);
  });

  it("aviso crítico com esse id ganha a faixa de segurança, e sai dela quando é aberto", () => {
    expect(escolherFaixa(entrada({ visiveis: [critico], marcas: semMarcas }), AGORA)).toMatchObject({
      tipo: "seguranca",
      ids: [HERDADO],
    });
    expect(escolherFaixa(entrada({ visiveis: [critico], marcas: { [HERDADO]: "visto" } }), AGORA)).toBeNull();
  });

  it("recado novo com esse id ganha faixa, é anunciado, e continua na faixa em exibição", () => {
    const faixa = escolherFaixa(entrada({ visiveis: [comum], marcas: semMarcas }), AGORA);
    expect(faixa).toMatchObject({ tipo: "aviso", ids: [HERDADO] });
    const m = aplicarEventoDaFaixa("exibida", [HERDADO], faixa, { marcas: semMarcas, faixaEmExibicao: null, visiveis: [comum] }, AGORA);
    expect(m.mudou).toBe(true);
    expect(Object.entries(m.marcas)).toEqual([[HERDADO, "anunciado"]]);
    const depois = entrada({ visiveis: [comum], marcas: m.marcas, faixaEmExibicao: { ids: [HERDADO], desde: AGORA } });
    expect(escolherFaixa(depois, AGORA + HORA)?.ids).toEqual([HERDADO]);
  });

  it("marcar em lote com esse id no meio aplica o lote inteiro", () => {
    const ids = new Set([HERDADO, "a-a-a"]);
    const r = aplicarMarcas(semMarcas, { [HERDADO]: "visto", "a-a-a": "dispensado" }, ids);
    expect(r.mudou).toBe(true);
    expect(Object.entries(r.aplicadas)).toEqual([
      [HERDADO, "visto"],
      ["a-a-a", "dispensado"],
    ]);
    // E a marca gravada é lida de volta: visto → dispensado anda, visto → visto não.
    expect(aplicarMarcas(r.marcas, { [HERDADO]: "dispensado" }, ids).mudou).toBe(true);
    expect(aplicarMarcas(r.marcas, { [HERDADO]: "visto" }, ids).mudou).toBe(false);
  });

  it("aparece na lista enquanto não é dispensado, e some quando é", () => {
    const filtro = { agora: AGORA, aviso: true, oportunidade: true };
    expect(recadosVisiveis([comum], { ...filtro, marcas: semMarcas }).map((r) => r.id)).toEqual([HERDADO]);
    expect(recadosVisiveis([comum], { ...filtro, marcas: { [HERDADO]: "dispensado" } })).toEqual([]);
  });
});
