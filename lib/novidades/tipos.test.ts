/**
 * O schema do arquivo de novidades conta PONTOS DE CÓDIGO, igual ao fragmento
 * (`validarFraseDaNovidade`): o `.min()`/`.max()` do Zod contam unidades UTF-16,
 * e um emoji (duas unidades) passaria ou reprovaria aqui de outro jeito do que
 * passou no corte. Também prende a data: só dia que existe no calendário.
 */
import { describe, expect, it } from "vitest";

import {
  ArquivoDeNovidades,
  ItemDeNovidade,
  lerArquivoDeNovidades,
  MAXIMO_DO_TEXTO,
  MINIMO_DO_TEXTO,
  ReleaseDeNovidades,
} from "./tipos";

const item = (texto: string) => ({ texto, tela: "/app/inbox" });
const release = (data: string) => ({
  versao: "1.5.0",
  data,
  itens: [item("Agora dá para filtrar por etiqueta")],
});

describe("o texto de um item conta pontos de código", () => {
  it("o mínimo: 15 emojis (30 unidades UTF-16) passam; 14 (28 unidades) reprovam", () => {
    expect(ItemDeNovidade.safeParse(item("😀".repeat(MINIMO_DO_TEXTO))).success).toBe(true);
    expect(ItemDeNovidade.safeParse(item("😀".repeat(MINIMO_DO_TEXTO - 1))).success).toBe(false);
  });

  it("o máximo: 140 emojis (280 unidades) passam; 141 reprovam", () => {
    expect(ItemDeNovidade.safeParse(item("😀".repeat(MAXIMO_DO_TEXTO))).success).toBe(true);
    expect(ItemDeNovidade.safeParse(item("😀".repeat(MAXIMO_DO_TEXTO + 1))).success).toBe(false);
  });

  it("vale também para as traduções", () => {
    const base = item("Agora dá para filtrar por etiqueta");
    expect(
      ItemDeNovidade.safeParse({ ...base, es: "😀".repeat(MAXIMO_DO_TEXTO), en: "😀".repeat(15) })
        .success,
    ).toBe(true);
    expect(
      ItemDeNovidade.safeParse({ ...base, es: "😀".repeat(MAXIMO_DO_TEXTO + 1) }).success,
    ).toBe(false);
    expect(
      ItemDeNovidade.safeParse({ ...base, en: "😀".repeat(MINIMO_DO_TEXTO - 1) }).success,
    ).toBe(false);
  });

  it("acento e caractere ASCII contam um cada, como sempre", () => {
    expect(ItemDeNovidade.safeParse(item("a".repeat(14))).success).toBe(false);
    expect(ItemDeNovidade.safeParse(item("ç".repeat(15))).success).toBe(true);
    expect(ItemDeNovidade.safeParse(item("a".repeat(141))).success).toBe(false);
  });

  it("a mensagem diz de que lado do limite o texto errou", () => {
    const curto = ItemDeNovidade.safeParse(item("curto"));
    const longo = ItemDeNovidade.safeParse(item("a".repeat(141)));
    expect(curto.success || curto.error.issues[0]?.message).toMatch(/menos de 15 caracteres/);
    expect(longo.success || longo.error.issues[0]?.message).toMatch(/mais de 140 caracteres/);
  });
});

describe("a data da release", () => {
  it("aceita um dia que existe, inclusive 29 de fevereiro de ano bissexto", () => {
    expect(ReleaseDeNovidades.safeParse(release("2026-12-20")).success).toBe(true);
    expect(ReleaseDeNovidades.safeParse(release("2028-02-29")).success).toBe(true);
  });

  it.each(["2026-02-31", "2027-02-29", "2026-13-01", "2026-00-10", "2026-12-32", "2026-12-00"])(
    "recusa %s: o formato está certo e o dia não existe",
    (data) => {
      expect(ReleaseDeNovidades.safeParse(release(data)).success, data).toBe(false);
    },
  );

  it("segue recusando o que não é AAAA-MM-DD", () => {
    for (const data of ["20/12/2026", "2026-1-5", "", "2026-12-20T10:00:00Z"]) {
      expect(ReleaseDeNovidades.safeParse(release(data)).success, data).toBe(false);
    }
  });

  it("o arquivo com data impossível não passa pela leitura", () => {
    const cru = { formato: 1, releases: [release("2026-02-31")] };
    expect(ArquivoDeNovidades.safeParse(cru).success).toBe(false);
    expect(() => lerArquivoDeNovidades(cru)).toThrow(/novidades\.json inválido/);
  });
});
