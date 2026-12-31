import { readFileSync } from "node:fs";
import { join } from "node:path";

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { IdiomaProvider, useT } from "@/lib/i18n/IdiomaProvider";
import { diaMesAno, localeDeData, tagDeIdioma } from "@/lib/i18n/datas";
import { DICIONARIO, traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO, IDIOMAS, normalizarIdioma, parseAcceptLanguage } from "@/lib/i18n/idiomas";
import {
  IDIOMAS_VISIVEIS,
  REGISTRO_DE_IDIOMAS,
  idiomaBaseDe,
  idiomaVisivelPorCodigo,
} from "@/lib/i18n/registro";

/**
 * O `pt-PT` COMO IDIOMA QUE SE ESCOLHE — e não como etiqueta de destinatário.
 *
 * ─── O que estava errado antes desta fatia ─────────────────────────────────
 *
 * `pt-PT` existia só como a LÍNGUA de um país: `idiomaDoTexto("pt-PT")` casava a
 * subtag primária `pt` e caía no `pt-BR`. A equipa em Portugal podia escolher
 * EUR e o fuso de Lisboa, mas a interface seguia dizendo "contato", "celular",
 * "tela" e "salvar" (issue #6017). Nenhum teste deste arquivo passava antes:
 * `pt-PT` não estava em `IDIOMAS`, `traduzir("Contatos", "pt-PT")` devolvia o
 * próprio texto brasileiro, e `parseAcceptLanguage("pt-PT")` devolvia `pt-BR`.
 *
 * ─── Por que uma VARIANTE, e não um catálogo completo ──────────────────────
 *
 * As duas línguas partilham quase todo o texto; o que muda é vocabulário e
 * forma de tratamento. Um catálogo `completo` cobraria a variante em TODA frase
 * nova em português — o custo que a decisão do dono (doc 18, 2 b) mandou evitar
 * a partir do terceiro idioma. Então o registro declara `varianteDe: "pt-BR"` e
 * `lib/i18n/traducoes/pt-PT.json` traz só as diferenças. O que falta no catálogo
 * cai no `pt-BR`, que é legível em Portugal — nunca na chave crua.
 *
 * ─── O que este arquivo NÃO prova ──────────────────────────────────────────
 *
 * Que o catálogo está COMPLETO: ele é a primeira versão, e a régua de telas
 * principais mede a base declarada (`tests/unit/i18n-telas-principais-tem-regua`).
 * Cobertura de texto europeu frase a frase é trabalho de tradução, não de código.
 *
 * ─── Onde mora a conta da régua ────────────────────────────────────────────
 *
 * Em `lib/i18n/telas-principais.ts` (`coberturaDoIdioma`), com as duas caras
 * testadas no gate da régua: a variante é medida pela base, e uma variante de
 * base incompleta é recusada.
 */

const RAIZ = join(__dirname, "..", "..");

/** O catálogo da variante, lido como DADO (o render o importa só em `catalogos.ts`). */
const CATALOGO_PT_PT = JSON.parse(
  readFileSync(join(RAIZ, "lib", "i18n", "traducoes", "pt-PT.json"), "utf8"),
) as Record<string, string>;

describe("o pt-PT existe como idioma que se escolhe", () => {
  it("está na lista servida, normaliza e tem entrada própria no registro", () => {
    expect(IDIOMAS).toContain("pt-PT");
    expect(normalizarIdioma("pt-PT")).toBe("pt-PT");
    expect(idiomaVisivelPorCodigo("pt-PT").nivel).toBe("telas_principais");
    expect(idiomaVisivelPorCodigo("pt-PT").tagBcp47).toBe("pt-PT");
  });

  it("o rótulo curto não confunde com o PT do pt-BR no seletor do topo", () => {
    // Dois botões escritos "PT" não dizem qual está em vigor — que é metade da
    // pergunta de quem procura o seletor (issue #6017).
    expect(idiomaVisivelPorCodigo("pt-BR").rotuloCurto).toBe("PT");
    expect(idiomaVisivelPorCodigo("pt-PT").rotuloCurto).toBe("PT-PT");
    const curtos = IDIOMAS_VISIVEIS.map((idioma) => idioma.rotuloCurto);
    expect(new Set(curtos).size, `rótulo curto repetido em: ${curtos.join(", ")}`).toBe(curtos.length);
  });

  it("é variante do pt-BR, e a base existe e é `completo`", () => {
    // A régua mede a BASE: "o que falta cai na base" só é promessa se a base
    // cumpre a dela. Sem esta checagem, uma variante pendurada num idioma pela
    // metade herdaria uma cobertura que ninguém tem.
    expect(idiomaBaseDe("pt-PT")?.codigo).toBe("pt-BR");

    for (const idioma of REGISTRO_DE_IDIOMAS) {
      if (!("varianteDe" in idioma) || idioma.varianteDe === undefined) continue;
      const base = idiomaBaseDe(idioma.codigo);
      expect(base, `${idioma.codigo} declara variante de "${idioma.varianteDe}", que não existe`).toBeTruthy();
      expect(base?.nivel, `${idioma.codigo} é variante de "${base?.codigo}", que não é completo`).toBe(
        "completo",
      );
    }
  });
});

describe("a interface responde ao pt-PT", () => {
  /**
   * O caminho COMPLETO da tela: provider → `t()` → dicionário/catálogo. Testar
   * só `traduzir(...)` deixaria de fora o elo que mais erra — a escolha do
   * idioma chegando ao componente.
   */
  function Rotulo() {
    const t = useT();
    return (
      <div>
        <button type="button">{t("Salvar")}</button>
        <span>{t("Contatos")}</span>
        <span>{t("Celular")}</span>
      </div>
    );
  }

  it("a mesma tela sai em português europeu sob o provider", () => {
    render(
      <IdiomaProvider locale="pt-PT">
        <Rotulo />
      </IdiomaProvider>,
    );
    expect(screen.getByRole("button", { name: "Guardar" })).toBeTruthy();
    expect(screen.getByText("Contactos")).toBeTruthy();
    expect(screen.getByText("Telemóvel")).toBeTruthy();
  });

  it("e continua em português do Brasil sob o provider padrão", () => {
    // A oposição é a prova de que o texto NÃO mudou de lugar: a mesma chave tem
    // duas saídas, e quem não escolheu nada vê o que sempre viu.
    render(
      <IdiomaProvider locale={IDIOMA_PADRAO}>
        <Rotulo />
      </IdiomaProvider>,
    );
    expect(screen.getByRole("button", { name: "Salvar" })).toBeTruthy();
    expect(screen.getByText("Contatos")).toBeTruthy();
  });

  it.each([
    ["Contato", "Contacto"],
    ["Salvar", "Guardar"],
    ["Excluir", "Eliminar"],
    ["Arquivo", "Ficheiro"],
    ["Senha", "Palavra-passe"],
    ["Celular", "Telemóvel"],
    ["Usuário", "Utilizador"],
    ["Cadastro", "Registo"],
    ["Equipe", "Equipa"],
    ["Baixar", "Descarregar"],
    ["Prospecção", "Prospeção"],
  ])("%s vira %s", (brasileiro, europeu) => {
    expect(traduzir(brasileiro, "pt-PT")).toBe(europeu);
  });

  it("frase que o catálogo não tem cai no pt-BR, nunca na chave crua", () => {
    // A promessa do nível: tradução parcial não pode deixar a tela pior. Aqui a
    // frase não existe no catálogo europeu e sai em português brasileiro, que é
    // legível em Portugal.
    const semDiferenca = "Uma frase que só existe no dicionário brasileiro";
    expect(traduzir(semDiferenca, "pt-PT")).toBe(semDiferenca);
  });
});

describe("o catálogo da variante só tem DIFERENÇAS de chaves que existem", () => {
  it("não é vazio, e toda chave é uma frase do dicionário", () => {
    const chaves = Object.keys(CATALOGO_PT_PT);
    expect(chaves.length, "catálogo vazio: o idioma apareceria sem nenhuma diferença").toBeGreaterThan(50);

    // Chave que não está no dicionário é entrada MORTA: nunca é consultada,
    // porque a tela passa o texto português como chave. Ela envelhece calada e
    // faz o catálogo parecer maior do que é.
    const mortas = chaves.filter((chave) => !(chave in DICIONARIO));
    expect(mortas, `${mortas.length} chave(s) do catálogo que não existem no dicionário`).toEqual([]);
  });

  it("toda entrada DIFERE da chave — igual não é diferença", () => {
    // Valor igual à chave é ruído: `traduzir` devolveria o mesmo texto pelo
    // fallback, e a linha só engorda o catálogo.
    const iguais = Object.entries(CATALOGO_PT_PT)
      .filter(([chave, valor]) => chave === valor)
      .map(([chave]) => chave);
    expect(iguais).toEqual([]);
  });
});

describe("o navegador que fala pt-PT é servido em pt-PT", () => {
  it("a TAG INTEIRA casa antes da subtag primária", () => {
    // Sem esta ordem, `pt-PT` casaria `pt` no primeiro do registro (o `pt-BR`) e
    // a variante nunca seria servida pelo navegador — a pessoa veria português
    // do Brasil mesmo com o navegador em português de Portugal.
    expect(parseAcceptLanguage("pt-PT")).toBe("pt-PT");
    expect(parseAcceptLanguage("pt-BR")).toBe("pt-BR");
    expect(parseAcceptLanguage("pt-PT,pt;q=0.9")).toBe("pt-PT");
    expect(parseAcceptLanguage("pt-BR,pt-PT;q=0.9")).toBe("pt-BR");
  });

  it("`pt` puro cai na BASE, que é a preferência do produto", () => {
    // A variante não reivindica a subtag `pt` (`subtagsDoNavegador: []`): quem
    // não disse a região recebe o idioma padrão da língua, não uma escolha
    // decidida pela ordem de um arquivo.
    expect(parseAcceptLanguage("pt")).toBe("pt-BR");
    expect(parseAcceptLanguage("pt,pt-PT;q=0.9")).toBe("pt-BR");
  });
});

describe("a data e a etiqueta seguem o pt-PT", () => {
  it("a etiqueta BCP-47 é a de Portugal", () => {
    expect(tagDeIdioma("pt-PT")).toBe("pt-PT");
    expect(tagDeIdioma("pt-PT")).not.toBe(tagDeIdioma("pt-BR"));
  });

  it("o dia sai no formato de Portugal", () => {
    // `pt` do date-fns é o Locale de PORTUGAL — `ptBR` é o do Brasil. O mapa de
    // `datas.ts` é exaustivo pelo tipo, e é ele que obrigou esta decisão.
    expect(localeDeData("pt-PT")).not.toBe(localeDeData("pt-BR"));
    expect(diaMesAno("2026-12-08", tagDeIdioma("pt-PT"))).toBe("08/12/2026");
  });
});
