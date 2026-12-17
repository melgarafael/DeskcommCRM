// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PainelDeApresentacao } from "@/components/auth/PainelDeApresentacao";
import { DICIONARIO, traduzir } from "@/lib/i18n/dicionario";

const FRASES = [
  "Atendimento pelo WhatsApp, organizado",
  "Todas as conversas num só lugar",
  "Equipe e agentes de IA atendem pelo mesmo número.",
  "Um funil que acompanha a conversa",
  "Cada cliente vira um cartão que avança com o atendimento.",
  "Agentes de IA que atendem por você",
  "Respondem, qualificam e chamam uma pessoa quando precisa.",
] as const;

describe("painel da direita das telas de acesso", () => {
  it("só aparece de `lg` para cima e é uma região com nome acessível", () => {
    const html = renderToStaticMarkup(<PainelDeApresentacao idioma="pt-BR" />);

    expect(html).toContain('data-testid="painel-da-fachada"');
    expect(html).toMatch(/class="[^"]*\bhidden\b[^"]*\blg:flex\b/);
    expect(html.match(/<aside\b[^>]*>/)?.[0]).not.toContain("aria-hidden");
    // O nome acessível é o título visível do painel.
    const rotulo = html.match(/<aside\b[^>]*aria-labelledby="([^"]+)"/)?.[1];
    expect(rotulo).toBeTruthy();
    expect(html).toMatch(new RegExp(`<h2[^>]*id="${rotulo}"[^>]*>Atendimento pelo WhatsApp, organizado</h2>`));
  });

  it("mostra as sete frases em português, três itens com ícone", () => {
    const html = renderToStaticMarkup(<PainelDeApresentacao idioma="pt-BR" />);

    for (const frase of FRASES) expect(html, frase).toContain(frase);
    expect(html.match(/<li\b/g)).toHaveLength(3);
    expect(html.match(/<svg\b/g)).toHaveLength(3);
  });

  it("traduz tudo para o espanhol, sem sobrar português", () => {
    const html = renderToStaticMarkup(<PainelDeApresentacao idioma="es" />);

    for (const frase of FRASES) {
      expect(DICIONARIO[frase]?.es, frase).toBeTruthy();
      expect(html, frase).toContain(traduzir(frase, "es").replace(/'/g, "&#x27;"));
      expect(html, frase).not.toContain(frase);
    }
  });

  it("não escreve nome de marca: o painel serve qualquer instalação", () => {
    const html = renderToStaticMarkup(<PainelDeApresentacao idioma="pt-BR" />);

    expect(html).not.toMatch(/deskcomm/i);
  });

  it("a fachada compartilhada monta o painel", () => {
    const layout = readFileSync(join(process.cwd(), "app/(public)/layout.tsx"), "utf8");

    expect(layout).toMatch(/<PainelDeApresentacao\s+idioma=\{locale\}/);
  });
});
