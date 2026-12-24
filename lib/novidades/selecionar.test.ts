import { describe, expect, it } from "vitest";

import {
  linhaDeBaseAGravar,
  MAXIMO_DE_ITENS,
  selecionarNovidades,
  versaoNormalizada,
} from "./selecionar";
import type { ArquivoDeNovidades } from "./tipos";

const DESTINOS = [
  { href: "/app/inbox", label: "Inbox" },
  { href: "/app/agenda", label: "Agenda" },
];

function release(versao: string, data = "2026-12-19", telas: string[] = ["/app/inbox"]) {
  return {
    versao,
    data,
    itens: telas.map((tela) => ({ texto: `Novidade da ${versao} em ${tela}`, tela })),
  };
}

function arquivo(...releases: ReturnType<typeof release>[]): ArquivoDeNovidades {
  return { formato: 1, releases };
}

function selecionar(
  over: Partial<Parameters<typeof selecionarNovidades>[0]> & { arquivo: ArquivoDeNovidades },
) {
  return selecionarNovidades({
    versaoInstalada: "1.5.0",
    vistaAte: "1.0.0",
    // Organização que já existia bem antes de qualquer release destes casos.
    empresaConfiguradaEm: "2023-05-10T12:00:00Z",
    idioma: "pt-BR",
    destinos: DESTINOS,
    ...over,
  });
}

const versoes = (r: ReturnType<typeof selecionar>) => r?.itens.map((i) => i.texto);

describe("novidades — a janela de versões", () => {
  it("mostra as releases acima da vista e até a instalada, a mais nova primeiro", () => {
    const r = selecionar({
      vistaAte: "1.2.0",
      versaoInstalada: "1.4.0",
      arquivo: arquivo(
        release("1.5.0"),
        release("1.4.0"),
        release("1.3.0"),
        release("1.2.0"),
        release("1.1.0"),
      ),
    });
    expect(versoes(r)).toEqual([
      "Novidade da 1.4.0 em /app/inbox",
      "Novidade da 1.3.0 em /app/inbox",
    ]);
    expect(r?.versao).toBe("1.4.0");
  });

  it("a release IGUAL à vista não volta: o limite de baixo é estrito", () => {
    const r = selecionar({
      vistaAte: "1.3.0",
      versaoInstalada: "1.4.0",
      arquivo: arquivo(release("1.4.0"), release("1.3.0")),
    });
    expect(versoes(r)).toEqual(["Novidade da 1.4.0 em /app/inbox"]);
  });

  it("a release igual à INSTALADA entra: o limite de cima é inclusivo", () => {
    const r = selecionar({
      vistaAte: "1.0.0",
      versaoInstalada: "1.4.0",
      arquivo: arquivo(release("1.4.0")),
    });
    expect(versoes(r)).toEqual(["Novidade da 1.4.0 em /app/inbox"]);
  });

  it("versão vista igual à instalada: nada — quem recarrega a página não vê de novo", () => {
    expect(
      selecionar({
        vistaAte: "1.4.0",
        versaoInstalada: "1.4.0",
        arquivo: arquivo(release("1.4.0")),
      }),
    ).toBeNull();
  });

  it("downgrade: nada, mesmo com release no arquivo", () => {
    expect(
      selecionar({
        vistaAte: "1.5.0",
        versaoInstalada: "1.3.0",
        arquivo: arquivo(release("1.3.0")),
      }),
    ).toBeNull();
  });

  it("a ordem é numérica: 1.10.0 vem acima de 1.9.0", () => {
    const r = selecionar({
      vistaAte: "1.8.0",
      versaoInstalada: "1.10.0",
      arquivo: arquivo(release("1.9.0"), release("1.10.0")),
    });
    expect(versoes(r)?.[0]).toBe("Novidade da 1.10.0 em /app/inbox");
    expect(r?.itens).toHaveLength(2);
  });

  it("o que não é versão (SHA, dev, desconhecido, vazio) não mostra nada", () => {
    for (const ruim of ["a1b2c3d", "dev", "desconhecido", "smoke", "", null, undefined]) {
      expect(
        selecionar({ versaoInstalada: ruim, arquivo: arquivo(release("1.0.1")) }),
        String(ruim),
      ).toBeNull();
    }
  });

  it("aceita o prefixo v e o sufixo de pré-release, e grava a versão limpa", () => {
    expect(
      selecionar({ versaoInstalada: "v1.5.0", arquivo: arquivo(release("1.5.0")) })?.versao,
    ).toBe("1.5.0");
    expect(versaoNormalizada("1.5.0-rc.1")).toBe("1.5.0");
    expect(versaoNormalizada("1.5")).toBeNull();
  });

  it("registro de 'já vi' ilegível vale como quem nunca viu", () => {
    const r = selecionar({
      vistaAte: "lixo",
      arquivo: arquivo(release("1.5.0"), release("1.4.0")),
    });
    expect(versoes(r)).toEqual(["Novidade da 1.5.0 em /app/inbox"]);
  });
});

describe("novidades — quem nunca abriu o modal", () => {
  it("vê só a release da versão instalada, não o acumulado", () => {
    const r = selecionar({ vistaAte: null, arquivo: arquivo(release("1.5.0"), release("1.4.0")) });
    expect(versoes(r)).toEqual(["Novidade da 1.5.0 em /app/inbox"]);
  });

  it("de qualquer idade: para quem já existia antes, não há janela de dias", () => {
    for (const data of ["2026-12-19", "2026-06-01", "2024-01-01"]) {
      const r = selecionar({ vistaAte: null, arquivo: arquivo(release("1.5.0", data)) });
      expect(versoes(r)).toEqual(["Novidade da 1.5.0 em /app/inbox"]);
    }
  });

  it("instalação atrasada: a instalada é a 1.4.0, a 1.5.0 do arquivo não aparece", () => {
    const r = selecionar({
      vistaAte: null,
      versaoInstalada: "1.4.0",
      arquivo: arquivo(release("1.5.0"), release("1.4.0")),
    });
    expect(versoes(r)).toEqual(["Novidade da 1.4.0 em /app/inbox"]);
  });

  it("se a versão instalada não tem novidades, nada, mesmo havendo uma anterior", () => {
    expect(
      selecionar({ vistaAte: null, versaoInstalada: "1.5.0", arquivo: arquivo(release("1.4.0")) }),
    ).toBeNull();
  });

  it("sem release da versão instalada no arquivo, nada", () => {
    expect(
      selecionar({ vistaAte: null, versaoInstalada: "1.0.0", arquivo: arquivo(release("1.5.0")) }),
    ).toBeNull();
  });
});

describe("novidades — instalação nova, sem registro", () => {
  const daRelease = (empresaConfiguradaEm: string | null, vistaAte: string | null = null) =>
    selecionar({ vistaAte, empresaConfiguradaEm, arquivo: arquivo(release("1.5.0", "2026-12-19")) });

  it.each([
    ["véspera, no último segundo em UTC", "2026-12-18T23:59:59Z"],
    ["dia 19 no fuso local, mas 18 em UTC", "2026-12-19T01:00:00+03:00"],
    ["como o banco devolve", "2026-12-01T10:00:00.123456+00:00"],
  ])("configurada antes do dia da release (%s): mostra", (_caso, em) => {
    expect(daRelease(em)).not.toBeNull();
  });

  it.each([
    ["mesmo dia, no primeiro segundo", "2026-12-19T00:00:00Z"],
    ["mesmo dia, no fim", "2026-12-19T23:59:59Z"],
    ["dia 18 no fuso local, mas 19 em UTC", "2026-12-18T23:30:00-03:00"],
    ["dia seguinte", "2026-12-20T00:00:00Z"],
    ["sem onboarding", null],
    ["texto ilegível", "ontem"],
    ["vazio", ""],
  ])("organização nova (%s): nada", (_caso, em) => {
    expect(daRelease(em)).toBeNull();
  });

  it("data de release ilegível: nada", () => {
    expect(
      selecionar({ vistaAte: null, arquivo: arquivo(release("1.5.0", "ontem")) }),
    ).toBeNull();
  });

  it("com registro de versão anterior, a data da organização não pesa", () => {
    for (const em of ["2026-12-25T00:00:00Z", null, "ontem"]) {
      expect(daRelease(em, "1.4.0")).not.toBeNull();
    }
  });
});

describe("novidades — a linha de base gravada em silêncio", () => {
  const base = { versaoInstalada: "v1.5.0", vistaAte: null, selecao: null };

  it("sem registro e sem nada a mostrar: a versão instalada, normalizada", () => {
    expect(linhaDeBaseAGravar(base)).toBe("1.5.0");
    expect(linhaDeBaseAGravar({ ...base, vistaAte: "lixo" })).toBe("1.5.0");
  });

  it("registro legível não é regravado, nem no downgrade", () => {
    expect(linhaDeBaseAGravar({ ...base, vistaAte: "1.4.0" })).toBeNull();
    expect(linhaDeBaseAGravar({ ...base, vistaAte: "1.9.0" })).toBeNull();
  });

  it("havendo o que mostrar, quem grava é a abertura do modal", () => {
    expect(linhaDeBaseAGravar({ ...base, selecao: { versao: "1.5.0", itens: [] } })).toBeNull();
  });

  it("versão que não é X.Y.Z: nada", () => {
    for (const versaoInstalada of ["dev", "desconhecido", "", null, undefined]) {
      expect(linhaDeBaseAGravar({ ...base, versaoInstalada })).toBeNull();
    }
  });
});

describe("novidades — o que cada pessoa pode abrir", () => {
  it("o item cuja tela não está no menu dela some; o resto fica", () => {
    const r = selecionar({
      arquivo: arquivo(
        release("1.5.0", "2026-12-19", ["/app/inbox", "/app/settings/escondida", "/app/agenda"]),
      ),
    });
    expect(r?.itens.map((i) => i.tela)).toEqual(["/app/inbox", "/app/agenda"]);
  });

  it("quando todas as telas estão fora do menu, não há modal", () => {
    expect(selecionar({ destinos: [], arquivo: arquivo(release("1.5.0")) })).toBeNull();
  });

  it("o rótulo do link é o do catálogo, para a interface traduzir", () => {
    expect(
      selecionar({ arquivo: arquivo(release("1.5.0", "2026-12-19", ["/app/agenda"])) })?.itens[0]
        ?.rotulo,
    ).toBe("Agenda");
  });

  it("no máximo 8 itens, e os cortados são os das releases mais antigas", () => {
    const telas = Array.from({ length: 6 }, () => "/app/inbox");
    const r = selecionar({
      vistaAte: "1.0.0",
      arquivo: arquivo(
        release("1.5.0", "2026-12-19", telas),
        release("1.4.0", "2026-12-18", telas),
      ),
    });
    expect(MAXIMO_DE_ITENS).toBe(8);
    expect(r?.itens).toHaveLength(8);
    expect(r?.itens.slice(0, 6).every((i) => i.texto.includes("1.5.0"))).toBe(true);
    expect(r?.itens.slice(6).every((i) => i.texto.includes("1.4.0"))).toBe(true);
  });
});

describe("novidades — o idioma", () => {
  const traduzida = {
    versao: "1.5.0",
    data: "2026-12-19",
    itens: [
      {
        texto: "Agora dá para filtrar por etiqueta",
        es: "Ahora puedes filtrar por etiqueta",
        tela: "/app/inbox",
      },
      { texto: "Só em português por enquanto", tela: "/app/inbox" },
    ],
  };
  const dados: ArquivoDeNovidades = { formato: 1, releases: [traduzida] };

  it("usa a tradução do idioma da pessoa e cai no português quando falta", () => {
    expect(versoes(selecionar({ idioma: "es", arquivo: dados }))).toEqual([
      "Ahora puedes filtrar por etiqueta",
      "Só em português por enquanto",
    ]);
    // `en` não foi escrita em nenhum item: o inglês cai no espanhol e, sem ele, no português.
    expect(versoes(selecionar({ idioma: "en", arquivo: dados }))).toEqual([
      "Ahora puedes filtrar por etiqueta",
      "Só em português por enquanto",
    ]);
  });

  it("pt-BR e pt-PT leem sempre o português, mesmo havendo es e en", () => {
    const completo: ArquivoDeNovidades = {
      formato: 1,
      releases: [
        {
          versao: "1.5.0",
          data: "2026-12-19",
          itens: [
            {
              texto: "Agora dá para filtrar por etiqueta",
              es: "Ahora puedes filtrar por etiqueta",
              en: "You can now filter by tag",
              tela: "/app/inbox",
            },
          ],
        },
      ],
    };
    for (const idioma of ["pt-BR", "pt-PT"]) {
      expect(versoes(selecionar({ idioma, arquivo: completo }))?.[0], idioma).toBe(
        "Agora dá para filtrar por etiqueta",
      );
    }
    expect(versoes(selecionar({ idioma: "es", arquivo: completo }))?.[0]).toBe(
      "Ahora puedes filtrar por etiqueta",
    );
    // en, fr, tr e zh-CN: inglês primeiro.
    for (const idioma of ["en", "fr", "tr", "zh-CN"]) {
      expect(versoes(selecionar({ idioma, arquivo: completo }))?.[0], idioma).toBe(
        "You can now filter by tag",
      );
    }
  });

  it("os idiomas sem campo próprio (fr, tr, zh-CN) caem no espanhol e só então no português", () => {
    for (const idioma of ["fr", "tr", "zh-CN"]) {
      expect(versoes(selecionar({ idioma, arquivo: dados })), idioma).toEqual([
        "Ahora puedes filtrar por etiqueta",
        "Só em português por enquanto",
      ]);
    }
  });

  it("o item carrega a versão da release de onde veio", () => {
    expect(selecionar({ arquivo: dados })?.itens.every((i) => i.versao === "1.5.0")).toBe(true);
  });
});
