import { describe, expect, it } from "vitest";

import { dentroDoRaio, novaBuscaSchema, zoomDoRaio } from "./regras";

const centro = { lat: -25.44, lon: -49.28 };

describe("raio da busca", () => {
  it("mantém quem está perto e quem não tem posição, e tira quem está longe", () => {
    const empresas = [
      { nome: "perto", latitude: -25.45, longitude: -49.28 },
      { nome: "longe", latitude: -23.55, longitude: -46.63 },
      { nome: "sem posição", latitude: 0, longitude: 0 },
    ];
    expect(dentroDoRaio(empresas, centro, 5).map((e) => e.nome)).toEqual(["perto", "sem posição"]);
  });

  it("raio maior pede zoom menor", () => {
    expect(zoomDoRaio(1)).toBeGreaterThan(zoomDoRaio(5));
    expect(zoomDoRaio(5)).toBeGreaterThan(zoomDoRaio(50));
  });

  it("pedido antigo, só com nicho, local e quantidade, continua válido", () => {
    const lido = novaBuscaSchema.parse({ nicho: "dentista", local: "Curitiba", quantidade: 60 });
    expect(lido).toMatchObject({ raio_km: 5, idioma: "pt", lat: null, lon: null, limite_minutos: null, modo: "normal" });
  });
});
