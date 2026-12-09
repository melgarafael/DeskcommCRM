/**
 * O PROVEDOR `serper`: lugares do Google Maps pela API da Serper.
 *
 * O que este arquivo mede:
 *
 * 1. A organização que escolheu `serper` recebe este provedor; quem não
 *    escolheu nada continua na Apify.
 * 2. `startSearch` não chama a rede; o id codifica a busca e `readSearch`
 *    devolve `SUCCEEDED`.
 * 3. `readResults` busca as páginas com a chave da organização, no idioma
 *    dela, e os lugares viram candidatos pelo normalizador da casa.
 * 4. Paginação: a página 2 leva o `ll` da página 1, para na página curta e o
 *    lugar repetido entra uma vez só.
 * 5. Falha na primeira página sobe; falha numa seguinte fica com o que veio.
 * 6. Chave de outro provedor é recusada ANTES da rede, e id que não é da
 *    Serper falha fechado.
 * 7. A régua da credencial é a busca web mínima.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProspectingError } from "@/lib/prospecting/provider";
import { provedorDaOrganizacao } from "@/lib/prospecting/provedor";
import {
  itemDaSerper,
  POR_PAGINA,
  provedorSerper,
  validarCredencialSerper,
} from "@/lib/prospecting/provedor-serper";
import { normalizeProspect, searchSchema } from "@/lib/prospecting/schema";

const CHAVE = "a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0";
const MAPS = "https://google.serper.dev/maps";

const BUSCA = searchSchema.parse({
  name: "dentistas de Curitiba",
  niche: "dentista",
  location: "Batel, Curitiba",
  limit: 30,
  budget_usd: 1,
  enrich: false,
});

/** Um lugar no formato que a Serper devolve (dados fictícios). */
function lugar(i: number): Record<string, unknown> {
  return {
    position: i + 1,
    title: `Clínica Exemplo ${i}`,
    address: `Rua Exemplo, ${100 + i} - Batel, Curitiba - PR`,
    latitude: -25.44,
    longitude: -49.29,
    rating: 4.6,
    ratingCount: 87,
    type: "Dentista",
    types: ["Dentista"],
    website: "https://clinica.example.com",
    phoneNumber: "(41) 90000-0101",
    cid: String(1000 + i),
    placeId: `ChIJ-exemplo-${i}`,
  };
}

function pagina(quantos: number, desde = 0, ll = "@-25.44,-49.29,14z") {
  return { places: Array.from({ length: quantos }, (_, i) => lugar(desde + i)), ll };
}

const resposta = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status });

let fetch: ReturnType<typeof vi.fn>;
const corpos = () =>
  fetch.mock.calls
    .filter((c) => String(c[0]) === MAPS)
    .map((c) => JSON.parse(String((c[1] as RequestInit).body)));

beforeEach(() => {
  vi.clearAllMocks();
  fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
});

describe("provedor serper (Google Maps pela API da Serper)", () => {
  it("a organização que escolheu 'serper' recebe este provedor; sem escolha, segue a Apify", async () => {
    const banco = (settings: unknown) => ({
      query: async () => ({ rows: [{ settings }] }),
    });
    expect(
      await provedorDaOrganizacao(banco({ prospecting: { provider: "serper" } }), "org"),
    ).toBe(provedorSerper);
    expect(await provedorDaOrganizacao(banco({}), "org")).not.toBe(provedorSerper);
  });

  it("startSearch não chama a rede e readSearch devolve SUCCEEDED", async () => {
    const run = await provedorSerper.startSearch(CHAVE, BUSCA);
    expect(fetch).not.toHaveBeenCalled();
    expect(run.id.startsWith("serper:")).toBe(true);
    expect((await provedorSerper.readSearch(CHAVE, run.id)).status).toBe("SUCCEEDED");
  });

  it("busca com a chave da organização, no idioma dela, e os lugares viram candidatos", async () => {
    fetch.mockResolvedValueOnce(resposta(pagina(3)));
    const run = await provedorSerper.startSearch(CHAVE, { ...BUSCA, limit: 3 }, { idioma: "es" });
    const itens = await provedorSerper.readResults(CHAVE, run.id, 3);

    const [, init] = fetch.mock.calls[0]! as [string, RequestInit];
    expect((init.headers as Record<string, string>)["X-API-KEY"]).toBe(CHAVE);
    expect(corpos()[0]).toMatchObject({ q: "dentista en Batel, Curitiba", hl: "es", page: 1 });

    const candidatos = itens.map(normalizeProspect);
    expect(candidatos.every(Boolean)).toBe(true);
    expect(candidatos[0]).toMatchObject({ name: "Clínica Exemplo 0" });
    expect(itemDaSerper(lugar(0)).url).toBe("https://maps.google.com/?cid=1000");
  });

  it("organização em inglês busca em inglês", async () => {
    fetch.mockResolvedValueOnce(resposta(pagina(3)));
    const run = await provedorSerper.startSearch(
      CHAVE,
      { ...BUSCA, niche: "dentist", location: "Miami, FL", limit: 3 },
      { idioma: "en" },
    );
    await provedorSerper.readResults(CHAVE, run.id, 3);

    // O conectivo e o `hl` são os do INGLÊS: buscar "dentista en" com `hl: es`
    // traria lugar errado para a organização, e o erro é silencioso — a Serper
    // responde 200 com a busca do outro idioma.
    expect(corpos()[0]).toMatchObject({ q: "dentist in Miami, FL", hl: "en" });
  });

  it("a página 2 leva o ll da página 1, para na página curta e não repete lugar", async () => {
    fetch
      .mockResolvedValueOnce(resposta(pagina(POR_PAGINA, 0)))
      .mockResolvedValueOnce(resposta(pagina(5, POR_PAGINA - 2)));
    const run = await provedorSerper.startSearch(CHAVE, BUSCA);
    const itens = await provedorSerper.readResults(CHAVE, run.id, 30);

    expect(corpos()).toHaveLength(2);
    expect(corpos()[0]).not.toHaveProperty("ll");
    expect(corpos()[1]).toMatchObject({ page: 2, ll: "@-25.44,-49.29,14z" });
    expect(itens).toHaveLength(POR_PAGINA + 3);
  });

  it("falha na primeira página sobe; falha numa seguinte fica com o que já veio", async () => {
    fetch.mockResolvedValueOnce(resposta({ message: "Unauthorized." }, 403));
    const run = await provedorSerper.startSearch(CHAVE, BUSCA);
    await expect(provedorSerper.readResults(CHAVE, run.id, 30)).rejects.toThrow(
      "Chave de busca inválida.",
    );

    fetch
      .mockResolvedValueOnce(resposta(pagina(POR_PAGINA)))
      .mockResolvedValueOnce(resposta({}, 500));
    expect(await provedorSerper.readResults(CHAVE, run.id, 30)).toHaveLength(POR_PAGINA);
  });

  it("chave de outro provedor é recusada antes da rede, e id alheio falha fechado", async () => {
    const run = await provedorSerper.startSearch(CHAVE, BUSCA);
    for (const alheia of ["apify_api_abcdefghijklmnopqrstuvwxyz", "sk_chave-da-scavio"]) {
      await expect(provedorSerper.readResults(alheia, run.id, 30)).rejects.toBeInstanceOf(
        ProspectingError,
      );
    }
    await expect(provedorSerper.readSearch(CHAVE, "scavio:abc")).rejects.toBeInstanceOf(
      ProspectingError,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("a régua da credencial é a busca web mínima", async () => {
    fetch.mockResolvedValueOnce(resposta({ organic: [] }));
    await validarCredencialSerper(CHAVE);
    const [url, init] = fetch.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe("https://google.serper.dev/search");
    expect(JSON.parse(String(init.body))).toEqual({ q: "google", num: 1 });
  });
});
