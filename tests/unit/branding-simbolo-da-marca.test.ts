/**
 * `simboloDaMarca` — o MESMO arquivo do ícone da aba, e `null` quando não há
 * arquivo (issue #5591).
 *
 * A parte que importa para o produto: o símbolo do trilho recolhido não pode
 * cair no ícone DESENHADO (`/icon`, o ladrilho com a inicial) — o trilho já
 * desenha a inicial sozinho, e um `<img>` de `/icon` ali seria a letra dentro de
 * um quadrado, pior que a letra solta que existe hoje. Sem arquivo, `null`.
 *
 * E não pode divergir do `<head>`: com arquivo, o `src` é exatamente a URL
 * pública que `iconeDaAba` devolve — mesma base de storage, mesmo caminho.
 */
import { describe, expect, it } from "vitest";

import { ICONE_DESENHADO, iconeDaAba, simboloDaMarca } from "@/lib/branding/icone";

const BASE = "https://storage.exemplo.test";
const ARQUIVO = "platform/00000000-0000-4000-8000-0000000000ff.png";

describe("simboloDaMarca — o ícone da aba como símbolo do trilho recolhido", () => {
  it("com arquivo, devolve a MESMA URL pública do ícone da aba", () => {
    // Se as duas divergirem, o operador sobe um símbolo e a barra recolhida
    // desenha outro endereço — arquivo quebrado ou imagem velha em cache.
    expect(simboloDaMarca(ARQUIVO, BASE)).toBe(iconeDaAba(ARQUIVO, BASE));
    expect(simboloDaMarca(ARQUIVO, BASE)).toBe(
      `${BASE}/storage/v1/object/public/brand-logos/${ARQUIVO}`,
    );
  });

  it("sem arquivo subido, devolve null — NÃO o ícone desenhado", () => {
    // `/icon` é o ladrilho com a inicial; usá-lo aqui poria a letra dentro de um
    // quadrado no lugar da letra solta, e a barra já sabe desenhar a inicial.
    for (const vazio of [null, undefined, "", "   "]) {
      expect(simboloDaMarca(vazio, BASE)).toBeNull();
    }
    expect(simboloDaMarca(null, BASE)).not.toBe(ICONE_DESENHADO);
  });

  it("sem base de storage, devolve null — não uma URL relativa quebrada", () => {
    // Instalação sem `NEXT_PUBLIC_SUPABASE_URL`: montar `/storage/...` faria o
    // `<img>` pedir o caminho ao próprio app e receber HTML de 404.
    expect(simboloDaMarca(ARQUIVO, "")).toBeNull();
  });
});
