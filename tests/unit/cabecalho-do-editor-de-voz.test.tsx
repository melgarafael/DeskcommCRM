/**
 * O CABEÇALHO DO EDITOR DO AGENTE DE VOZ CABE EM 320 px (#5566).
 *
 * ─── O defeito ─────────────────────────────────────────────────────────────
 *
 * `components/ai/AgentEditor.tsx` montava o topo assim:
 *
 *   <div className="flex items-center justify-between gap-4">
 *     <div>                      ← sem `min-w-0`
 *       <h2 className="text-xl …">{agent.name}</h2>
 *     </div>
 *     <div className="flex gap-2">…Descartar / Salvar…</div>
 *   </div>
 *
 * Em flex, o filho nasce com `min-width: auto`: o bloco do nome não encolhia
 * abaixo do próprio conteúdo, então um nome com palavra comprida — «Recepção
 * por voz 1» na issue — empurrava «Descartar»/«Salvar» para fora dos 320 px e
 * quem rolava era o `<main>` do AppShell. O conserto (#5648) deu `flex-wrap` à
 * linha, `min-w-0` ao bloco do nome e `break-words` ao `<h2>`.
 *
 * ─── Por que DUAS camadas, e o que cada uma prova ──────────────────────────
 *
 * 1. CATRACA (jsdom, roda no CI). O jsdom não tem motor de layout: medir
 *    `scrollWidth` aqui devolveria zero em tudo e o teste passaria por
 *    ausência de motor. O que se prende é o CONTRATO de classes que faz o
 *    navegador quebrar a linha em vez de estourar — a mesma decisão escrita em
 *    `tests/unit/catalogo-lista-cabe-no-celular.test.tsx`.
 *
 * 2. MEDIÇÃO (Chromium + Tailwind compilado + fonte real, ligada por
 *    `SONDA_CABECALHO_DE_VOZ=1`). É a régua em pixel: DOM do próprio
 *    `AgentEditor`, CSS que o Tailwind compila de `app/globals.css` e a fonte
 *    Atkinson real — largura de nome é largura de fonte. Mede
 *    `scrollWidth`/`clientWidth` da tela e `getBoundingClientRect()` dos
 *    botões, como `tests/sonda-abas-inbox-1280.test.tsx` e
 *    `tests/e2e/guardrails-cabem-na-tela.spec.ts`.
 *
 * O gate por variável é deliberado: a suíte unitária do CI não instala browser,
 * e um teste que fica vermelho por falta de Chromium ensina o time a ignorar o
 * vermelho. Sem a variável o arquivo roda a catraca e REPORTA que não mediu —
 * `skipped` é a foto honesta de "não medi", não um verde.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { render, screen } from "@testing-library/react";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { chromium, type Browser, type Page } from "@playwright/test";
import { describe, expect, it, vi } from "vitest";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
// A tradução não é o assunto: a chave em português é o texto.
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
// O editor inteiro não é necessário — o cabeçalho é. As abas pesadas saem.
vi.mock("@/components/ai/GuardrailsEditor", () => ({ GuardrailsEditor: () => null }));
vi.mock("@/components/ai/SystemPromptEditor", () => ({ SystemPromptEditor: () => null }));

import { AgentEditor } from "@/components/ai/AgentEditor";
import type { AgentRow } from "@/hooks/ai/useAgent";

/**
 * O nome da issue, com a palavra comprida que a reproduz. `text-xl` (20 px) na
 * Atkinson: o token sozinho passa dos 320 px de tela, então qualquer layout que
 * não deixe o `<h2>` quebrar transborda por MUITO — não por 2 px de sorte.
 */
// `vi.mock` é içado acima dos imports: o dublê do hook só pode ler objetos
// criados por `vi.hoisted`, nunca consts deste módulo — nem o nome.
const { NOME_LONGO, AGENTE } = vi.hoisted(() => {
  const nome = "RecepçãoPorVozDaClínicaOdontológica";
  return {
    NOME_LONGO: nome,
    AGENTE: {
  id: "55555555-5555-4555-8555-555555555555",
  organization_id: "33333333-3333-4333-8333-333333333333",
  name: nome,
  description: "atende quem liga",
  model: "anthropic/claude-sonnet-4-6",
  system_prompt: "Você é a recepção da clínica.",
  is_active: true,
  is_default: false,
  config: {},
  guardrails: [],
  channel: "voice",
  active_kb_version_id: null,
  kind: "mcp_agent",
  priority: 1,
  published_version_id: null,
  archived_at: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
    } as unknown as AgentRow,
  };
});

vi.mock("@/hooks/ai/useAgent", () => ({
  useAgent: () => ({ data: AGENTE }),
  useUpdateAgent: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));

/** O cabeçalho: a linha que segura o `<h2>` e os botões Descartar/Salvar. */
function cabecalho(): HTMLElement {
  const h2 = screen.getByRole("heading", { level: 2 });
  const blocoDoNome = h2.parentElement;
  const linha = blocoDoNome?.parentElement;
  if (!blocoDoNome || !linha) throw new Error("não achei o bloco do nome no cabeçalho");
  return linha as HTMLElement;
}

function classes(el: Element): string[] {
  return [...new Set(el.className.split(/\s+/).filter(Boolean))];
}

function editor(): HTMLElement {
  const { container } = render(<AgentEditor agentId={AGENTE.id} initialData={AGENTE} />);
  return container;
}

/** O `outerHTML` do cabeçalho REAL — é ele que o Chromium vai medir. */
function htmlDoCabecalho(): string {
  editor();
  return cabecalho().outerHTML;
}

describe("o cabeçalho do editor do agente de voz cabe em 320 px (#5566)", () => {
  it("a linha aceita quebrar, o bloco do nome cede e o <h2> quebra a palavra", () => {
    editor();

    const linha = cabecalho();
    const tokens = classes(linha);

    // Descartar/Salvar são filhos da MESMA linha que o nome: sem isso a prova
    // estaria medindo outro bloco (guarda de vacuidade da catraca).
    const descartar = screen.getByRole("button", { name: "Descartar" });
    const salvar = screen.getByRole("button", { name: "Salvar" });
    expect(linha.contains(descartar)).toBe(true);
    expect(linha.contains(salvar)).toBe(true);

    // 1. a linha pode virar duas fileiras — é o que põe os botões embaixo;
    expect(tokens, "sem `flex-wrap` os botões continuam na fileira do nome").toContain("flex-wrap");

    // 2. o bloco do nome encolhe (senão `min-width: auto` empurra os botões);
    const blocoDoNome = screen.getByRole("heading", { level: 2 }).parentElement!;
    expect(classes(blocoDoNome)).toContain("min-w-0");

    // 3. o `<h2>` quebra a palavra comprida em vez de vazar do bloco.
    expect(screen.getByRole("heading", { level: 2 })).toHaveClass("break-words");
  });

  it("não trava a linha nem dá largura fixa ao nome: a 1280 px o topo segue em uma fileira", () => {
    editor();

    const tokens = classes(cabecalho());
    // O conserto não pode ser comprado com `flex-nowrap`/largura fixa: isso
    // resolveria 320 px quebrando o desktop. A prova em pixel do desktop está
    // na medição (segundo `it`), aqui só se recusa a muleta.
    expect(tokens).not.toContain("flex-nowrap");
    expect(tokens).not.toContain("w-max");
    expect(screen.getByRole("heading", { level: 2 }).className).not.toContain("whitespace-nowrap");
  });
});

// ---------------------------------------------------------------------------
// A RÉGUA EM PIXEL (Chromium). LIGA NA BANCADA, NÃO NO CI.
// ---------------------------------------------------------------------------

const ARMADA = process.env.SONDA_CABECALHO_DE_VOZ === "1";
const LARGURA_DO_CELULAR = 320;
const LARGURA_DO_DESKTOP = 1280;

function chromeBinario(): string | undefined {
  const candidatos = [process.env.CHROME_BIN, process.env.CHROMIUM_BIN].filter(
    (x): x is string => !!x,
  );
  const cache = path.join(homedir(), ".cache", "ms-playwright");
  if (existsSync(cache)) {
    // O leiaute da pasta mudou entre versões do Playwright (`chrome-linux` →
    // `chrome-linux64`); a sonda procura os dois em vez de fixar um.
    for (const pasta of readdirSync(cache)) {
      if (!/^chromium(_headless_shell)?-/.test(pasta)) continue;
      for (const leiaute of ["chrome-linux64", "chrome-linux"]) {
        const binario = path.join(cache, pasta, leiaute, "chrome");
        if (existsSync(binario)) candidatos.push(binario);
      }
      const shell = path.join(
        cache,
        pasta,
        "chrome-headless-shell-linux64",
        "chrome-headless-shell",
      );
      if (existsSync(shell)) candidatos.push(shell);
    }
  }
  return candidatos.find((binario) => existsSync(binario));
}

async function compilarCssDoProduto(): Promise<string> {
  const origem = "app/globals.css";
  const resultado = await postcss([tailwind()]).process(readFileSync(origem, "utf8"), {
    from: origem,
  });
  return resultado.css;
}

/** A fonte real, em data URL — sem ela a largura do nome é a do fallback. */
function fonteRealEmBase64(): string {
  const woff2 = "app/fonts/atkinson-hyperlegible-400-latin-latin-ext.woff2";
  return `@font-face{font-family:"AtkinsonSonda";src:url(data:font/woff2;base64,${readFileSync(woff2).toString("base64")}) format("woff2");}`;
}

interface Medida {
  tela: number;
  tela_rolagem: number;
  cabecalho: number;
  cabecalho_rolagem: number;
  nome_largura: number;
  nome_rolagem: number;
  salvar_direita: number;
  descartar_direita: number;
  botoes_desceram: boolean;
  botoes_na_mesma_fileira: boolean;
}

async function medirEm(page: Page, largura: number): Promise<Medida> {
  return page.evaluate((w) => {
    const tela = document.getElementById("tela") as HTMLElement;
    tela.style.width = `${w}px`;

    const linha = tela.firstElementChild as HTMLElement;
    const h2 = linha.querySelector("h2") as HTMLElement;
    const blocoDoNome = h2.parentElement as HTMLElement;
    const botoes = Array.from(linha.querySelectorAll("button")) as HTMLElement[];
    const porTexto = (texto: string) =>
      botoes.find((b) => (b.textContent ?? "").trim() === texto) as HTMLElement;
    const salvar = porTexto("Salvar");
    const descartar = porTexto("Descartar");
    if (!salvar || !descartar) throw new Error("Descartar/Salvar não estão no cabeçalho medido");

    const r = (el: Element) => el.getBoundingClientRect();
    const arred = (n: number) => Math.round(n * 10) / 10;
    const bloco = r(blocoDoNome);
    const botaoSalvar = r(salvar);

    return {
      tela: tela.clientWidth,
      tela_rolagem: tela.scrollWidth,
      cabecalho: arred(r(linha).width),
      cabecalho_rolagem: linha.scrollWidth,
      nome_largura: arred(r(h2).width),
      nome_rolagem: h2.scrollWidth,
      salvar_direita: arred(botaoSalvar.right),
      descartar_direita: arred(r(descartar).right),
      // Duas fileiras: a fileira dos botões começa depois do fim do bloco do
      // nome. Uma fileira: ela começa dentro dele (é `items-center`).
      botoes_desceram: botaoSalvar.top >= bloco.bottom - 0.5,
      botoes_na_mesma_fileira: botaoSalvar.top < bloco.bottom - 0.5,
    };
  }, largura);
}

describe("sonda — o cabeçalho medido em Chromium, a 320 px e a 1280 px", () => {
  it.skipIf(!ARMADA)(
    "a 320 px a tela não rola e «Salvar» termina dentro dela; a 1280 px o topo segue em uma fileira",
    async () => {
      const css = await compilarCssDoProduto();
      const html = htmlDoCabecalho();
      const binario = chromeBinario();
      let browser: Browser | null = null;
      let celular: Medida | null = null;
      let desktop: Medida | null = null;
      try {
        browser = await chromium.launch(binario ? { executablePath: binario } : {});
        const page = await browser.newPage({
          viewport: { width: LARGURA_DO_DESKTOP, height: 900 },
        });
        await page.setContent(
          `<!doctype html><html><head><meta charset="utf-8">` +
            `<style>${fonteRealEmBase64()}</style>` +
            `<style>:root{--font-atkinson:"AtkinsonSonda"}body{margin:0;font-family:"AtkinsonSonda",sans-serif}</style>` +
            `<style>${css}</style></head>` +
            `<body><div id="tela" style="width:${LARGURA_DO_CELULAR}px">${html}</div></body></html>`,
          { waitUntil: "load" },
        );
        await page.evaluate(() => document.fonts.ready);

        celular = await medirEm(page, LARGURA_DO_CELULAR);
        desktop = await medirEm(page, LARGURA_DO_DESKTOP);
      } finally {
        await browser?.close();
      }

      // `info`, e não `log`: o `no-console` do projeto só deixa warn/error/info.
      console.info("\n#5566 — cabeçalho do agente de voz (Chromium, Tailwind e fonte reais)");
      for (const [rotulo, m] of [
        ["320 px", celular],
        ["1280 px", desktop],
      ] as const) {
        console.info(
          `${rotulo}: tela=${m.tela} rolagem=${m.tela_rolagem} ` +
            `cabecalho=${m.cabecalho}/${m.cabecalho_rolagem} ` +
            `h2=${m.nome_largura}/${m.nome_rolagem} ` +
            `Descartar→${m.descartar_direita} Salvar→${m.salvar_direita} ` +
            `quebrou=${m.botoes_desceram}`,
        );
      }

      // Guarda de vacuidade: zero em tudo é o jsdom disfarçado de Chromium.
      expect(celular!.tela, "a tela medida tem de ser 320 px").toBe(LARGURA_DO_CELULAR);
      expect(celular!.cabecalho, "o cabeçalho não foi medido").toBeGreaterThan(0);

      expect(
        celular!.tela_rolagem,
        `a 320 px a tela rolava ${celular!.tela_rolagem - celular!.tela}px para o lado: ` +
          `o <h2> não encolhe (min-width:auto) e empurra Descartar/Salvar para fora (#5566)`,
      ).toBeLessThanOrEqual(LARGURA_DO_CELULAR);

      expect(
        celular!.salvar_direita,
        `«Salvar» termina em ${celular!.salvar_direita}px numa tela de 320 px (#5566)`,
      ).toBeLessThanOrEqual(LARGURA_DO_CELULAR);

      expect(
        celular!.nome_rolagem,
        `o nome do agente vaza do próprio bloco (${celular!.nome_rolagem}px de texto em ` +
          `${celular!.nome_largura}px de caixa): falta a quebra da palavra comprida`,
      ).toBeLessThanOrEqual(Math.ceil(celular!.nome_largura) + 1);

      expect(
        celular!.botoes_desceram,
        "a 320 px os botões não desceram: continuam na fileira do nome, empurrando a tela",
      ).toBe(true);

      expect(
        desktop!.botoes_na_mesma_fileira,
        `a 1280 px o topo quebrou em duas fileiras (nome até ${desktop!.nome_largura}px, ` +
          `botões em ${desktop!.descartar_direita}–${desktop!.salvar_direita}px)`,
      ).toBe(true);
      expect(
        desktop!.tela_rolagem,
        `a 1280 px a tela passou a rolar (${desktop!.tela_rolagem}px)`,
      ).toBeLessThanOrEqual(LARGURA_DO_DESKTOP);
    },
    180_000,
  );
});
