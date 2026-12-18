import { describe, expect, it } from "vitest";

import {
  ARQUIVO_VAZIO,
  type ArquivoDeNovidades,
  lerArquivoDeNovidades,
  MAXIMO_DE_RELEASES,
} from "@/lib/novidades/tipos";

import { parseFragmento } from "./fragmento";
import {
  capacidadesSemNovidade,
  itensDeNovidade,
  registrarNovidades,
  serializarNovidades,
} from "./montar-novidades";

function frag(arquivo: string, impacto: string, extra: string[] = []) {
  return parseFragmento(
    arquivo,
    [
      "---",
      `impacto: ${impacto}`,
      "secao: adicionado",
      "titulo: Um titulo",
      ...extra,
      "---",
      "",
      "Corpo.",
    ].join("\n"),
  );
}

const comNovidade = (arquivo = "a.md", texto = "Agora dá para filtrar as conversas por etiqueta") =>
  frag(arquivo, "capacidade_nova", [`novidade: ${texto}`, "tela: /app/inbox"]);

const release = (versao: string) => ({
  versao,
  data: "2026-12-01",
  itens: [{ texto: "Uma novidade de teste qualquer", tela: "/app/inbox" }],
});

describe("novidades — do fragmento ao arquivo", () => {
  it("só entra no arquivo quem declarou novidade, e com as traduções que tem", () => {
    const itens = itensDeNovidade([
      comNovidade("a.md"),
      frag("b.md", "nada_mudou"),
      frag("c.md", "capacidade_nova", [
        "novidade: Agora dá para ver o histórico do contato",
        "novidade_es: Ahora puedes ver el historial del contacto",
        "tela: /app/inbox",
      ]),
    ]);
    expect(itens).toEqual([
      { texto: "Agora dá para filtrar as conversas por etiqueta", tela: "/app/inbox" },
      {
        texto: "Agora dá para ver o histórico do contato",
        es: "Ahora puedes ver el historial del contacto",
        tela: "/app/inbox",
      },
    ]);
  });

  it("a release nova entra na frente, com versão e data", () => {
    const atual: ArquivoDeNovidades = { formato: 1, releases: [release("1.1.0")] };
    const novo = registrarNovidades(atual, [comNovidade()], "1.2.0", "2026-12-10");
    expect(novo.releases.map((r) => r.versao)).toEqual(["1.2.0", "1.1.0"]);
    expect(novo.releases[0]).toMatchObject({ versao: "1.2.0", data: "2026-12-10" });
  });

  it("sem novidade nenhuma o arquivo fica como estava: release muda não ocupa vaga", () => {
    const atual: ArquivoDeNovidades = { formato: 1, releases: [release("1.1.0")] };
    expect(registrarNovidades(atual, [frag("a.md", "nada_mudou")], "1.1.1", "2026-12-10")).toBe(
      atual,
    );
    expect(registrarNovidades(ARQUIVO_VAZIO, [], "1.0.1", "2026-12-10")).toBe(ARQUIVO_VAZIO);
  });

  it("refazer o corte da mesma versão substitui e não duplica", () => {
    const atual: ArquivoDeNovidades = {
      formato: 1,
      releases: [release("1.2.0"), release("1.1.0")],
    };
    const novo = registrarNovidades(
      atual,
      [comNovidade("a.md", "Texto novo que substitui o anterior")],
      "1.2.0",
      "2026-12-11",
    );
    expect(novo.releases.map((r) => r.versao)).toEqual(["1.2.0", "1.1.0"]);
    expect(novo.releases[0]?.itens[0]?.texto).toBe("Texto novo que substitui o anterior");
    expect(() => lerArquivoDeNovidades(novo)).not.toThrow();
  });

  it("guarda no máximo 20 releases e descarta as mais antigas", () => {
    const velhas = Array.from({ length: MAXIMO_DE_RELEASES }, (_, i) =>
      release(`1.${i + 1}.0`),
    ).reverse();
    const novo = registrarNovidades(
      { formato: 1, releases: velhas },
      [comNovidade()],
      "2.0.0",
      "2026-12-10",
    );
    expect(novo.releases).toHaveLength(MAXIMO_DE_RELEASES);
    expect(novo.releases[0]?.versao).toBe("2.0.0");
    expect(novo.releases.at(-1)?.versao).toBe("1.2.0");
  });

  it("a ordem é por número de versão, não por texto: 1.10.0 vem antes de 1.9.0", () => {
    const atual: ArquivoDeNovidades = { formato: 1, releases: [release("1.9.0")] };
    const novo = registrarNovidades(atual, [comNovidade()], "1.10.0", "2026-12-10");
    expect(novo.releases.map((r) => r.versao)).toEqual(["1.10.0", "1.9.0"]);
  });

  it("o texto gravado volta pelo schema e termina com quebra de linha", () => {
    const texto = serializarNovidades(
      registrarNovidades(ARQUIVO_VAZIO, [comNovidade()], "1.0.1", "2026-12-10"),
    );
    expect(texto.endsWith("}\n")).toBe(true);
    expect(lerArquivoDeNovidades(JSON.parse(texto)).releases).toHaveLength(1);
  });
});

describe("novidades — o schema recusa arquivo torto", () => {
  it("versão repetida, formato errado e frase curta não passam", () => {
    expect(() =>
      lerArquivoDeNovidades({ formato: 1, releases: [release("1.0.0"), release("1.0.0")] }),
    ).toThrow(/repetida/);
    expect(() => lerArquivoDeNovidades({ formato: 2, releases: [] })).toThrow(/inválido/);
    expect(() =>
      lerArquivoDeNovidades({
        formato: 1,
        releases: [{ ...release("1.0.0"), itens: [{ texto: "curta", tela: "/app/inbox" }] }],
      }),
    ).toThrow(/inválido/);
  });

  it("a tela precisa ser rota /app", () => {
    expect(() =>
      lerArquivoDeNovidades({
        formato: 1,
        releases: [
          {
            ...release("1.0.0"),
            itens: [{ texto: "Uma novidade de teste qualquer", tela: "https://x.test" }],
          },
        ],
      }),
    ).toThrow(/inválido/);
  });
});

describe("novidades — o aviso de capacidade sem novidade", () => {
  it("aponta capacidade_nova sem novidade e ignora o resto", () => {
    const avisos = capacidadesSemNovidade([
      frag("a.md", "capacidade_nova"),
      comNovidade("b.md"),
      frag("c.md", "nada_mudou"),
    ]);
    expect(avisos).toEqual(["a.md"]);
  });
});

describe("novidades — o arquivo que sai do corte passa pelo schema", () => {
  it("o resultado é o do `parse`: data que não existe no calendário reprova no corte", () => {
    expect(() =>
      registrarNovidades(ARQUIVO_VAZIO, [comNovidade()], "1.2.0", "2026-02-31"),
    ).toThrow();
    expect(() =>
      registrarNovidades(ARQUIVO_VAZIO, [comNovidade()], "1.2.0", "10/12/2026"),
    ).toThrow();
  });

  it("emoji nos dois lados: a frase que o fragmento aceita é a que o arquivo aceita", () => {
    // 140 emojis = 280 unidades UTF-16: passa no fragmento (pontos de código) e
    // precisa passar no schema; 15 emojis = 30 unidades, idem no mínimo.
    for (const n of [15, 140]) {
      const f = comNovidade("a.md", "😀".repeat(n));
      const novo = registrarNovidades(ARQUIVO_VAZIO, [f], "1.2.0", "2026-12-10");
      expect(novo.releases[0]?.itens[0]?.texto, String(n)).toBe("😀".repeat(n));
    }
    // E o mesmo corte nos dois lados: 141 e 14 reprovam já no fragmento.
    expect(() => comNovidade("a.md", "😀".repeat(141))).toThrow(/141 caracteres/);
    expect(() => comNovidade("a.md", "😀".repeat(14))).toThrow(/14 caracteres/);
  });
});
