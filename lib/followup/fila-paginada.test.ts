import { describe, expect, it } from "vitest";

import {
  TETO_DE_CHAVES_POR_FONTE,
  compararNaFila,
  cortarPagina,
  janelaPorFonte,
  posicaoDoStatus,
  type ChaveDaFila,
} from "./fila-paginada";

function chave(p: Partial<ChaveDaFila> & { id: string }): ChaveDaFila {
  return { source: "enrollment", next_fire_at: null, status: "active", flow_name: null, ...p };
}

const ids = (cs: ChaveDaFila[]) => cs.map((c) => c.id);

describe("compararNaFila — próximo disparo", () => {
  const linhas = [
    chave({ id: "c", next_fire_at: "2026-12-10T10:00:00Z" }),
    chave({ id: "nulo", next_fire_at: null }),
    chave({ id: "a", next_fire_at: "2026-12-09T10:00:00Z" }),
    chave({ id: "b", next_fire_at: "2026-12-09T10:00:00Z" }),
  ];

  it("ascendente: mais cedo primeiro, empate pelo id, sem data no fim", () => {
    expect(ids([...linhas].sort(compararNaFila("next_fire_at", "asc")))).toEqual([
      "a",
      "b",
      "c",
      "nulo",
    ]);
  });

  it("descendente: mais tarde primeiro, e o sem data continua no fim", () => {
    expect(ids([...linhas].sort(compararNaFila("next_fire_at", "desc")))).toEqual([
      "c",
      "a",
      "b",
      "nulo",
    ]);
  });
});

describe("compararNaFila — status", () => {
  it("ordem de quem opera (andando → parado → terminou), enrollment e promessa intercalados", () => {
    const linhas = [
      chave({ id: "1", status: "cancelled" }),
      chave({ id: "2", status: "agendada", source: "promise" }),
      chave({ id: "3", status: "active" }),
      chave({ id: "4", status: "completed" }),
      chave({ id: "5", status: "paused_manual" }),
    ];
    expect(ids(linhas.sort(compararNaFila("status", "asc")))).toEqual(["3", "2", "5", "4", "1"]);
  });

  it("status desconhecido vai para o fim em vez de quebrar a ordem", () => {
    expect(posicaoDoStatus("inventado")).toBeGreaterThan(posicaoDoStatus("dead"));
  });

  it("empate de status desempata pelo próximo disparo", () => {
    const linhas = [
      chave({ id: "tarde", status: "active", next_fire_at: "2026-12-10T00:00:00Z" }),
      chave({ id: "cedo", status: "active", next_fire_at: "2026-12-09T00:00:00Z" }),
    ];
    expect(ids(linhas.sort(compararNaFila("status", "asc")))).toEqual(["cedo", "tarde"]);
  });
});

describe("compararNaFila — fluxo", () => {
  const linhas = [
    chave({ id: "p", flow_name: null, source: "promise" }),
    chave({ id: "z", flow_name: "Zeta" }),
    chave({ id: "a", flow_name: "alfa" }),
  ];

  it("A→Z sem diferenciar maiúscula, promessa (sem fluxo) no fim", () => {
    expect(ids([...linhas].sort(compararNaFila("flow", "asc")))).toEqual(["a", "z", "p"]);
  });

  it("Z→A mantém a promessa no fim", () => {
    expect(ids([...linhas].sort(compararNaFila("flow", "desc")))).toEqual(["z", "a", "p"]);
  });
});

describe("janelaPorFonte", () => {
  it("pela data lê só até o fim da página pedida", () => {
    expect(janelaPorFonte("next_fire_at", 3, 20)).toBe(60);
  });

  it("pelas outras ordens lê até o teto — acima dele, a rota avisa `ordem_parcial`", () => {
    expect(janelaPorFonte("status", 1, 20)).toBe(TETO_DE_CHAVES_POR_FONTE);
    expect(janelaPorFonte("flow", 1, 20)).toBe(TETO_DE_CHAVES_POR_FONTE);
    // O teto não pode depender da página pedida: senão a última página leria
    // mais que a primeira e a ordem mudaria de uma para outra.
    expect(janelaPorFonte("status", 900, 20)).toBe(TETO_DE_CHAVES_POR_FONTE);
  });
});

describe("cortarPagina", () => {
  // 25 enrollments e 10 promessas, intercalados pela data.
  const enrollments = Array.from({ length: 25 }, (_, i) =>
    chave({
      id: `e${String(i).padStart(2, "0")}`,
      next_fire_at: new Date(Date.UTC(2026, 11, 1, i * 2)).toISOString(),
    }),
  );
  const promessas = Array.from({ length: 10 }, (_, i) =>
    chave({
      id: `p${String(i).padStart(2, "0")}`,
      source: "promise",
      status: "agendada",
      next_fire_at: new Date(Date.UTC(2026, 11, 1, i * 2 + 1)).toISOString(),
    }),
  );

  it("total e páginas vêm da contagem, e as páginas não se sobrepõem nem pulam linha", () => {
    const fontes = [{ chaves: enrollments }, { chaves: promessas }];
    const p1 = cortarPagina(fontes, 35, "next_fire_at", "asc", 1, 20);
    const p2 = cortarPagina(fontes, 35, "next_fire_at", "asc", 2, 20);
    expect(p1.total_de_paginas).toBe(2);
    expect(p1.chaves).toHaveLength(20);
    expect(p2.chaves).toHaveLength(15);
    const todas = [...ids(p1.chaves), ...ids(p2.chaves)];
    expect(new Set(todas).size).toBe(35);
    expect(ids(p1.chaves).slice(0, 4)).toEqual(["e00", "p00", "e01", "p01"]);
  });

  it("a janela por fonte basta: ler só N×tamanho de cada uma dá a mesma página que ler tudo", () => {
    const tudo = cortarPagina(
      [{ chaves: enrollments }, { chaves: promessas }],
      35,
      "next_fire_at",
      "asc",
      2,
      10,
    );
    const janela = janelaPorFonte("next_fire_at", 2, 10);
    const lido = cortarPagina(
      [{ chaves: enrollments.slice(0, janela) }, { chaves: promessas.slice(0, janela) }],
      35,
      "next_fire_at",
      "asc",
      2,
      10,
    );
    expect(ids(lido.chaves)).toEqual(ids(tudo.chaves));
  });

  it("página além do fim devolve a última que existe", () => {
    const r = cortarPagina([{ chaves: enrollments }], 25, "next_fire_at", "asc", 9, 20);
    expect(r.pagina).toBe(2);
    expect(r.chaves).toHaveLength(5);
  });

  it("fila vazia é uma página vazia, não página zero", () => {
    const r = cortarPagina([{ chaves: [] }], 0, "status", "asc", 1, 20);
    expect(r).toMatchObject({ pagina: 1, total_de_paginas: 1, total: 0, chaves: [] });
  });

  it("com a leitura truncada, página além do recorte devolve a última lida, não uma vazia", () => {
    // Fila de 50 mil, teto de leitura em 20: o total continua honesto, mas a
    // página 2.500 não existe no recorte — o que não pode é responder "vazio"
    // no meio de uma fila que tem linha.
    const lidas = enrollments.slice(0, 20);
    const r = cortarPagina([{ chaves: lidas }], 50_000, "status", "asc", 2_500, 20);
    expect(r.total).toBe(50_000);
    expect(r.total_de_paginas).toBe(2_500);
    expect(r.pagina).toBe(1);
    expect(r.chaves).toHaveLength(20);
    expect(ids(r.chaves)).toEqual(ids(lidas));
  });
});

describe("precisão de datas", () => {
  it("ordena microssegundos antes de desempatar pelo id", () => {
    const base = { source: "enrollment" as const, status: "active", flow_name: null };
    const itens = [
      { ...base, id: "a", next_fire_at: "2026-12-08T12:00:00.000900Z" },
      { ...base, id: "z", next_fire_at: "2026-12-08T12:00:00.000100Z" },
    ];
    expect(itens.sort(compararNaFila("next_fire_at", "asc")).map((i) => i.id)).toEqual(["z", "a"]);
  });
  it("permite alcançar páginas além de cinco mil itens", () => {
    expect(janelaPorFonte("next_fire_at", 301, 20)).toBe(6020);
  });
});
