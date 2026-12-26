/**
 * O que o CRM promete ao módulo conectado sobre cores (Spec 33, F4), vigiado de ponta a ponta: os
 * nomes, a origem de cada um no `globals.css`, o contraste das combinações que o guia manda usar e
 * o próprio guia (tabela, mensagem de exemplo e página pronta para copiar).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { TEMPLATES } from "@/lib/aparencia/catalogo";
import { razaoDeContraste } from "@/lib/branding/contraste";
import { compor } from "@/lib/branding/rampa";
import { ORIGEM_DOS_TOKENS } from "@/lib/modulo/tema-da-tela";

const ler = (caminho: string) => readFileSync(join(process.cwd(), caminho), "utf8");
const GUIA = ".agents/skills/deskcomm-extensao/references";
const CSS = ler("app/globals.css");

/** As declarações do bloco `seletor { … }` de `texto`, com os `var()` já seguidos. */
function bloco(texto: string, seletor: string): Record<string, string> {
  const inicio = texto.indexOf(`\n${seletor} {`);
  expect(inicio, `bloco ${seletor}`).toBeGreaterThan(-1);
  const corpo = texto.slice(inicio, texto.indexOf("\n}", inicio)).replace(/\/\*[\s\S]*?\*\//g, "");
  const cru = Object.fromEntries(
    [...corpo.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]),
  );
  const seguir = (v: string): string => {
    const alvo = /^var\((--[a-z0-9-]+)\)$/.exec(v)?.[1];
    return alvo && cru[alvo] ? seguir(cru[alvo]) : v;
  };
  return Object.fromEntries(Object.entries(cru).map(([k, v]) => [k, seguir(v)]));
}

const claro = bloco(CSS, ":root");
const escuro = bloco(CSS, '[data-theme="dark"]');

/** A promessa pública, escrita à mão: tirar ou renomear um nome quebra módulo de terceiro. */
const PROMETIDOS = [
  "accent",
  "accent_text",
  "background",
  "border",
  "error",
  "radius",
  "success",
  "surface",
  "surface_elevated",
  "text",
  "text_muted",
  "warning",
];

describe("os nomes prometidos", () => {
  it("são estes doze", () => {
    expect(Object.keys(ORIGEM_DOS_TOKENS).sort()).toEqual(PROMETIDOS);
  });

  it.each(Object.entries(ORIGEM_DOS_TOKENS))(
    "%s vem de %s, que existe no globals.css",
    (nome, token) => {
      expect(claro[token], `${token} no claro`).toBeTruthy();
      if (nome !== "radius") expect(escuro[token], `${token} no escuro`).toBeTruthy();
    },
  );
});

describe("contraste das combinações documentadas", () => {
  for (const t of TEMPLATES) {
    for (const modo of ["claro", "escuro"] as const) {
      it(`${t.nome} · ${modo}: os estados são legíveis como texto sobre a superfície`, () => {
        const tokens = modo === "claro" ? claro : escuro;
        for (const nome of ["success", "warning", "error"] as const) {
          const tinta = tokens[ORIGEM_DOS_TOKENS[nome]]!;
          const superficie = t.cores[modo].superficie;
          expect(razaoDeContraste(tinta, superficie), nome).toBeGreaterThanOrEqual(4.5);
          // O fundo suave que o guia ensina: 8% da própria cor sobre a superfície.
          const suave = compor(tinta, 0.08, superficie);
          expect(razaoDeContraste(tinta, suave), `${nome} no fundo suave`).toBeGreaterThanOrEqual(
            4.5,
          );
        }
      });
    }
  }
});

describe("a ajuda para quem constrói", () => {
  const guia = ler(`${GUIA}/cores-no-modulo.md`);
  const pagina = ler(`${GUIA}/pagina-com-as-cores-do-crm.html`);
  const variavel = (nome: string) => `--crm-${nome.replaceAll("_", "-")}`;

  it.each(PROMETIDOS)("%s está na tabela, na mensagem de exemplo e na página pronta", (nome) => {
    expect(guia).toMatch(new RegExp(`\\| \`${nome}\` +\\|`));
    expect(guia).toContain(`"${nome}": "`);
    expect(pagina).toContain(`"${nome}"`);
    expect(pagina).toContain(`var(${variavel(nome)})`);
  });

  it("a reserva da página é a paleta de fábrica do CRM, nos dois temas", () => {
    const recuada = pagina.replaceAll("\n      ", "\n");
    const reservaClara = bloco(recuada, ":root");
    const reservaEscura = bloco(recuada, ':root[data-theme="dark"]');
    for (const [nome, token] of Object.entries(ORIGEM_DOS_TOKENS)) {
      expect(reservaClara[variavel(nome)], `${nome} claro`).toBe(claro[token]);
      if (nome !== "radius")
        expect(reservaEscura[variavel(nome)], `${nome} escuro`).toBe(escuro[token]);
    }
  });
});
