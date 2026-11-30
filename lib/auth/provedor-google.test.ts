/**
 * A decisão PURA da #5504: quando a tela pode oferecer «Entrar com Google»?
 *
 * A leitura das settings (`estadoDoProvedorGoogle`) devolve três estados e só
 * o `desligado` nasce de um `false` EXPLÍCITO em `external.google`. Este teste
 * fixa a tradução estado → visibilidade sem rede, sem página e sem mock: se
 * alguém inverter a regra (esconder no `desconhecido`, por exemplo), o defeito
 * aparece aqui antes de aparecer numa instalação com o GoTrue dormindo.
 */
import { describe, expect, it } from "vitest";

import { entradaComGoogleVisivel } from "@/lib/auth/provedor-google";

describe("entradaComGoogleVisivel — a regra da #5504 nos três estados", () => {
  it("desligado: esconde o botão (a instalação comprovadamente recusa)", () => {
    expect(entradaComGoogleVisivel("desligado")).toBe(false);
  });

  it("ligado: mostra o botão", () => {
    expect(entradaComGoogleVisivel("ligado")).toBe(true);
  });

  it("desconhecido: mostra — falha de leitura não prova provedor desligado (#1652)", () => {
    expect(entradaComGoogleVisivel("desconhecido")).toBe(true);
  });
});
