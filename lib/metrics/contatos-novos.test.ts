/**
 * A conta do cartão "Contatos novos" (#5627) — PURA, sem banco.
 *
 * O que este arquivo mede é a única coisa que a tela NÃO pode errar: o total do
 * período é a SOMA das linhas, e quem chegou sem anúncio tem linha própria
 * (`sem_anuncio`) em vez de sumir do total. Um contato sem `ad_id`/`ad_title`
 * ainda é uma pessoa que chegou; descartá-lo faria o cartão contar menos gente
 * do que entrou — e ninguém perceberia, porque o número continuaria "redondo".
 *
 * A leitura do `source_metadata` é a MESMA do cartão "Anúncio de origem" da
 * conversa (`lerAnuncioDoContato`): se a inbox não mostra anúncio, o relatório
 * também não inventa um.
 */
import { describe, expect, it } from "vitest";

import { contarContatosNovos } from "./contatos-novos";

function contato(source_metadata: unknown): { created_at: string; source_metadata: unknown } {
  return { created_at: "2026-09-10T12:00:00.000Z", source_metadata };
}

function anuncio(parcial: Record<string, unknown> = {}) {
  return {
    ad_platform: "meta_ads",
    ad_id: "120210000000000001",
    ad_title: "Promo de verão",
    ad_captured_at: "2026-09-10T11:59:00.000Z",
    ...parcial,
  };
}

describe("contarContatosNovos", () => {
  it("conta o total do período e separa quem veio de anúncio de quem não veio", () => {
    const resultado = contarContatosNovos([
      contato(anuncio()),
      contato(anuncio()),
      contato(anuncio({ ad_id: "120210000000000002", ad_title: "Black Friday" })),
      contato({}),
      contato(null),
    ]);

    expect(resultado.total).toBe(5);
    expect(resultado.com_anuncio).toBe(3);
    expect(resultado.sem_anuncio).toBe(2);
    expect(resultado.anuncios).toEqual([
      { ad_id: "120210000000000001", titulo: "Promo de verão", total: 2 },
      { ad_id: "120210000000000002", titulo: "Black Friday", total: 1 },
    ]);

    // A prova que o cartão promete: as linhas fecham com o total do período.
    const somaDasLinhas = resultado.anuncios.reduce((acc, linha) => acc + linha.total, 0);
    expect(somaDasLinhas + resultado.sem_anuncio).toBe(resultado.total);
  });

  it("o mesmo ad_id com títulos diferentes é UMA linha — o anúncio é o id", () => {
    const resultado = contarContatosNovos([
      contato(anuncio({ ad_title: "Promo de verão" })),
      contato(anuncio({ ad_title: "Promo de verão — 2ª versão" })),
    ]);

    expect(resultado.anuncios).toHaveLength(1);
    expect(resultado.anuncios[0]).toMatchObject({ ad_id: "120210000000000001", total: 2 });
    // O rótulo é o primeiro título não vazio; nenhuma linha some por divergir.
    expect(resultado.anuncios[0]?.titulo).toBe("Promo de verão");
  });

  it("sem ad_id, o título identifica o anúncio (e o mesmo título conta junto)", () => {
    const resultado = contarContatosNovos([
      contato({ ad_platform: "google_ads", ad_title: "Clínica — pesquisa", ad_captured_at: null }),
      contato({ ad_platform: "google_ads", ad_title: "Clínica — pesquisa" }),
      contato({ ad_platform: "google_ads", ad_title: "Clínica — display" }),
    ]);

    expect(resultado.anuncios).toHaveLength(2);
    expect(resultado.anuncios[0]).toEqual({
      ad_id: null,
      titulo: "Clínica — pesquisa",
      total: 2,
    });
    expect(resultado.anuncios[1]).toEqual({
      ad_id: null,
      titulo: "Clínica — display",
      total: 1,
    });
    expect(resultado.com_anuncio).toBe(3);
    expect(resultado.sem_anuncio).toBe(0);
  });

  it("metadata inválida ou sem plataforma cai em `sem_anuncio`, nunca some do total", () => {
    const resultado = contarContatosNovos([
      contato("texto solto"),
      contato([]),
      contato({ ad_id: "sem-plataforma", ad_title: "Órfão" }),
      contato({ ad_platform: "meta_ads" }),
      contato({ ad_platform: "meta_ads", ad_id: "", ad_title: "  " }),
    ]);

    expect(resultado.total).toBe(5);
    expect(resultado.com_anuncio).toBe(0);
    expect(resultado.sem_anuncio).toBe(5);
    expect(resultado.anuncios).toEqual([]);
  });

  it("ordena por volume (maior primeiro) e desempata pelo rótulo", () => {
    const resultado = contarContatosNovos([
      contato(anuncio({ ad_id: "c", ad_title: "C" })),
      contato(anuncio({ ad_id: "b", ad_title: "B" })),
      contato(anuncio({ ad_id: "a", ad_title: "A" })),
      contato(anuncio({ ad_id: "a", ad_title: "A" })),
    ]);

    expect(resultado.anuncios.map((l) => l.ad_id)).toEqual(["a", "b", "c"]);
  });

  it("sem contato nenhum devolve zeros, não uma linha fantasma", () => {
    expect(contarContatosNovos([])).toEqual({
      total: 0,
      com_anuncio: 0,
      sem_anuncio: 0,
      anuncios: [],
    });
    expect(contarContatosNovos(null)).toEqual({
      total: 0,
      com_anuncio: 0,
      sem_anuncio: 0,
      anuncios: [],
    });
  });
});
