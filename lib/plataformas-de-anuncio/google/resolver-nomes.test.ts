import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContaDeRelatorio } from "./contas-de-relatorio";
import type { LinhaPainelGoogle } from "./painel";

const mocks = vi.hoisted(() => ({
  configurado: vi.fn(() => true),
  lerConta: vi.fn(),
  lerNomes: vi.fn(),
}));

vi.mock("./config", () => ({
  googleAdsEstaConfigurado: mocks.configurado,
}));

vi.mock("./contas-de-relatorio", () => ({
  lerContaDeRelatorio: mocks.lerConta,
}));

vi.mock("./api-google-ads", () => ({
  lerNomesDeEntidadesGoogle: mocks.lerNomes,
}));

import { limparCacheNomesGoogle, resolverNomesPainelGoogle } from "./resolver-nomes";

const admin = {} as never;
const contas: ContaDeRelatorio[] = [
  { customerId: "1111111111", label: "Conta Principal", loginCustomerId: null, propria: true },
];

function linhaBase(parcial: Partial<LinhaPainelGoogle> = {}): LinhaPainelGoogle {
  return {
    dia: "2026-12-07",
    conta: "1111111111",
    campanha: "24296418390",
    campanhaId: "24296418390",
    grupo: null,
    grupoId: "181234567890",
    anuncio: null,
    anuncioId: null,
    palavraChave: null,
    moeda: "BRL",
    negocios: 3,
    ganhos: 1,
    perdidos: 0,
    valorGanhoCentavos: 15_000,
    ...parcial,
  };
}

describe("resolverNomesPainelGoogle", () => {
  beforeEach(() => {
    limparCacheNomesGoogle();
    vi.clearAllMocks();
    mocks.configurado.mockReturnValue(true);
    mocks.lerConta.mockResolvedValue({
      ok: true,
      dados: { customerId: "1111111111", loginCustomerId: null, refreshToken: "rt" },
    });
    mocks.lerNomes.mockResolvedValue({
      ok: true,
      dados: {
        campanhas: { "24296418390": "Cartão de Visita — SP" },
        grupos: { "181234567890": "Grupo Expresso" },
      },
    });
  });

  it("cruza IDs numéricos de campanha e grupo com os nomes da API no formato Nome (ID)", async () => {
    const linhas = [
      linhaBase(),
      linhaBase({ conta: null, campanha: "24296418390", campanhaId: null, grupo: "181234567890", grupoId: null }),
    ];

    const resolvidas = await resolverNomesPainelGoogle(admin, "org-1", linhas, contas, "2026-12-07");

    expect(resolvidas[0]).toMatchObject({
      campanha: "Cartão de Visita — SP (24296418390)",
      campanhaId: "24296418390",
      grupo: "Grupo Expresso (181234567890)",
      grupoId: "181234567890",
    });
    expect(resolvidas[1]).toMatchObject({
      campanha: "Cartão de Visita — SP (24296418390)",
      campanhaId: "24296418390",
      grupo: "Grupo Expresso (181234567890)",
      grupoId: "181234567890",
    });
  });

  it("preserva nomes legíveis já gravados nas UTMs sem sobrescrever", async () => {
    const linhas = [
      linhaBase({ campanha: "Pesquisa de verão", grupo: "Conjunto Sul" }),
    ];

    const resolvidas = await resolverNomesPainelGoogle(admin, "org-1", linhas, contas, "2026-12-07");

    expect(resolvidas).toEqual(linhas);
    expect(mocks.lerConta).not.toHaveBeenCalled();
    expect(mocks.lerNomes).not.toHaveBeenCalled();
  });

  it("reaproveita o cache diário na mesma data e renova quando muda o dia", async () => {
    const linhas = [linhaBase()];

    await resolverNomesPainelGoogle(admin, "org-1", linhas, contas, "2026-12-07");
    await resolverNomesPainelGoogle(admin, "org-1", linhas, contas, "2026-12-07");
    expect(mocks.lerNomes).toHaveBeenCalledTimes(1);

    await resolverNomesPainelGoogle(admin, "org-1", linhas, contas, "2026-12-08");
    expect(mocks.lerNomes).toHaveBeenCalledTimes(2);
  });

  it("não consulta a API quando o OAuth de relatório não está configurado ou não há contas", async () => {
    const linhas = [linhaBase()];

    mocks.configurado.mockReturnValue(false);
    expect(await resolverNomesPainelGoogle(admin, "org-1", linhas, contas, "2026-12-07")).toEqual(linhas);

    mocks.configurado.mockReturnValue(true);
    expect(await resolverNomesPainelGoogle(admin, "org-1", linhas, [], "2026-12-07")).toEqual(linhas);

    expect(mocks.lerConta).not.toHaveBeenCalled();
  });

  it("retorna as linhas originais sem cachear erro quando a API do Google falha", async () => {
    const linhas = [linhaBase()];
    mocks.lerNomes.mockResolvedValueOnce({ ok: false, falha: "transitorio", detalhe: "Erro" });

    const primeira = await resolverNomesPainelGoogle(admin, "org-1", linhas, contas, "2026-12-07");
    expect(primeira).toEqual(linhas);

    const segunda = await resolverNomesPainelGoogle(admin, "org-1", linhas, contas, "2026-12-07");
    expect(segunda[0]?.campanha).toBe("Cartão de Visita — SP (24296418390)");
    expect(mocks.lerNomes).toHaveBeenCalledTimes(2);
  });

  it("usa o resultado parcial na hora, mas não o guarda no cache do dia", async () => {
    const linhas = [linhaBase()];
    mocks.lerNomes.mockResolvedValueOnce({
      ok: true,
      dados: { campanhas: { "24296418390": "Cartão de Visita — SP" }, grupos: {}, parcial: true },
    });

    const primeira = await resolverNomesPainelGoogle(admin, "org-1", linhas, contas, "2026-12-07");
    expect(primeira[0]).toMatchObject({
      campanha: "Cartão de Visita — SP (24296418390)",
      grupo: null,
    });

    const segunda = await resolverNomesPainelGoogle(admin, "org-1", linhas, contas, "2026-12-07");
    expect(segunda[0]?.grupo).toBe("Grupo Expresso (181234567890)");
    expect(mocks.lerNomes).toHaveBeenCalledTimes(2);
  });
});
