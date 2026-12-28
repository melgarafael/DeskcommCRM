/**
 * SONDA — quanto o TOPO da lista do Inbox ocupa, medido com `getBoundingClientRect`
 * em browser real. Recorte do #6667 (auditoria de design, G1 e G2).
 *
 * ## Por que browser
 *
 * O jsdom não tem motor de layout: `h-9`, `flex-nowrap`, `overflow-x-auto` e um
 * chip de 32 px só dizem o que valem quando alguém calcula a caixa. Medir
 * altura no jsdom devolve zero e o teste passa feliz — o pior falso verde.
 *
 * A medição usa as DUAS coisas reais: o DOM que o `InboxFilters` renderiza
 * (jsdom + testing-library, com os mesmos dublês de `inbox-filters-scope.test.tsx`)
 * injetado numa página, e o CSS que o Tailwind compila de `app/globals.css` —
 * mais a fonte real (`app/fonts/atkinson-hyperlegible-400-*.woff2`), porque a
 * altura do rótulo é a da fonte. O que NÃO é real é a coluna ao redor: ela é
 * uma `div` de largura fixa, não o grid do Inbox — o número que importa (a
 * coluna da lista, 240–520 px) é o mesmo.
 *
 * ## O que ela mediu (Chromium real, CSS do produto, fonte real, 4 seletores)
 *
 *                    coluna 240   272   300   380
 *   origin/main         325      325   287   249   ← topo do InboxFilters
 *   com o recorte       241      241   203   165   (−84 px em toda a faixa)
 *   abas (inalteradas)  144      144   106    68
 *   campo de busca      216      248   276   356   (igual antes e depois)
 *
 * O que esta sonda NÃO mede: a faixa «Iniciar conversa» (que mora no
 * `BotaoIniciarConversa`, 44 px que saem do topo) e a linha «Ordem:» (que mora
 * no `InboxLayout`: 45 px → 35 px, −10). Esses dois estão no corpo do PR a
 * partir das classes, e a barra de ações do `InboxLayout` continua com o teto
 * de 45 % em altura curta testado em `unit`.
 *
 * ## LIGA NA BANCADA, NÃO NO CI
 *
 * Exige Chromium (`CHROME_BIN` ou um dos caminhos conhecidos) e compila o
 * Tailwind inteiro. O gate é uma variável de ambiente — a suíte unitária do CI
 * não tem browser:
 *
 *   SONDA_TOPO_INBOX=1 pnpm exec vitest run tests/sonda-inbox-topo-1280.test.tsx
 *
 * Sem a variável o arquivo roda e REPORTA que não mediu nada — não confunde
 * "pulado" com "passou". A catraca barata que roda no CI é
 * `tests/unit/inbox-toque-e-filtros.test.tsx`; esta sonda é a medição.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { chromium, type Browser } from "@playwright/test";

import { InboxFilters, type InboxFiltersValue } from "@/components/inbox/InboxFilters";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/auth/AuthProvider", () => {
  const activeOrg = { orgId: "org-1", name: "Org", role: "manager", visibility_mode: "all" };
  return { useAuth: () => ({ activeOrg }) };
});
// O caso de PRODUÇÃO: dois números conectados (liga o seletor de número), o
// papel é de gestão (liga o de atendente) e a organização tem etiqueta. É nesse
// arranjo que a linha dos seletores quebrava em DUAS faixas no origin/main.
vi.mock("@/hooks/channels/useChannelSessions", () => {
  // Referência ESTÁVEL: array novo a cada render faria o efeito do seletor
  // re-disparar sem fim ("Too many re-renders").
  const data = [
    { id: "c1", display_name: "Comercial" },
    { id: "c2", display_name: "Suporte" },
  ];
  return { channelLabel: (c: { display_name: string }) => c.display_name, useChannelSessions: () => ({ data }) };
});
vi.mock("@/hooks/inbox/useConversationTags", () => {
  const data = ["vip", "suporte"];
  return { useConversationTagVocabulary: () => ({ data }) };
});
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => {
  // Referência estável também aqui: array novo a cada chamada alimenta o laço de
  // setState-durante-render do seletor de etiqueta ("Too many re-renders").
  const data: string[] = [];
  return { useContactTagVocabulary: () => ({ data }) };
});
// Contagens de 2 dígitos, como numa instalação viva: elas alargam as abas e
// são o caso medido na issue.
vi.mock("@/hooks/inbox/useConversationCounts", () => {
  const data = { fila: 47, automatico: 12, mine: 8, all: 130, closed: 25, archived: 9 };
  return { useConversationCounts: () => ({ data }) };
});

const VALUE: InboxFiltersValue = { tab: "ai", search: "", onlyUnread: false };
const FILAS = [{ id: "fila-1", name: "Plantão", color: "#2e7d32" }] as never;

/** A coluna da lista: `LIMITES_LISTA` (240–520) e o padrão da faixa `xl` (272). */
const COLUNAS = [240, 272, 300, 380];

function chromeBinario(): string {
  const candidatos = [process.env.CHROME_BIN, process.env.CHROMIUM_BIN].filter((x): x is string => !!x);
  for (const binario of candidatos) if (existsSync(binario)) return binario;
  // Playwright em seu cache padrão, na VPS.
  const cache = `${process.env.HOME ?? "/root"}/.cache/ms-playwright`;
  if (existsSync(cache)) {
    for (const versao of ["chromium-1255"]) {
      for (const pasta of ["chrome-linux64", "chrome-linux"]) {
        const caminho = `${cache}/${versao}/${pasta}/chrome`;
        if (existsSync(caminho)) return caminho;
      }
    }
  }
  throw new Error(
    "Sem Chromium. Instale um browser ou aponte CHROME_BIN — esta sonda NÃO pula: " +
      "medir layout sem browser seria o verde por ausência de motor que ela existe para evitar.",
  );
}

async function compilarCssDoProduto(): Promise<string> {
  const origem = "app/globals.css";
  const resultado = await postcss([tailwind()]).process(readFileSync(origem, "utf8"), { from: origem });
  return resultado.css;
}

/** A fonte real, em data URL — sem ela a largura do rótulo é a do fallback. */
function fonteRealEmBase64(): string {
  const woff2 = "app/fonts/atkinson-hyperlegible-400-latin-latin-ext.woff2";
  return `@font-face{font-family:"AtkinsonSonda";src:url(data:font/woff2;base64,${readFileSync(woff2).toString("base64")}) format("woff2");}`;
}

function htmlDoInboxFilters(): string {
  const { container } = render(<InboxFilters value={VALUE} onChange={() => {}} filas={FILAS} />);
  const raiz = container.firstElementChild;
  expect(raiz, "o InboxFilters não renderizou nada").toBeTruthy();
  return raiz!.outerHTML;
}

/**
 * O gate de armamento. `skipIf` deixa o CI ver "skipped" — que é a foto honesta
 * de "não medi": uma sonda desarmada não passa, ela some do placar.
 */
const ARMADA = process.env.SONDA_TOPO_INBOX === "1";

describe("sonda — o topo da lista do Inbox, medido em browser", () => {
  it.skipIf(!ARMADA)(
    "os filtros cabem numa fila só e o bloco encolhe em toda a faixa de coluna",
    async () => {
      const css = await compilarCssDoProduto();
      const html = htmlDoInboxFilters();
      let browser: Browser | null = null;
      const linhas: Array<Record<string, unknown>> = [];
      try {
        browser = await chromium.launch({ executablePath: chromeBinario() });
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        await page.setContent(
          `<!doctype html><html><head><meta charset="utf-8"><style>${fonteRealEmBase64()}</style>` +
            `<style>:root{--font-atkinson:"AtkinsonSonda"}</style><style>${css}</style></head>` +
            `<body style="margin:0"><div id="coluna" style="width:272px">${html}</div></body></html>`,
        );
        for (const larguraDaColuna of COLUNAS) {
          await page.evaluate((w) => {
            document.getElementById("coluna")!.style.width = `${w}px`;
          }, larguraDaColuna);
          linhas.push(
            await page.evaluate(`(() => {
              const coluna = document.getElementById("coluna");
              const raiz = coluna.firstElementChild;
              const fila = coluna.querySelector('[data-testid="fila-de-filtros"]');
              const campo = coluna.querySelector('input[aria-label]');
              const retanguloDaFila = fila ? fila.getBoundingClientRect() : null;
              // "Linhas" da fila = tops distintos entre os filhos visíveis.
              const filhosDaFila = fila
                ? Array.prototype.filter.call(fila.children, (c) => c.getBoundingClientRect().width > 0)
                : [];
              const tops = new Set(filhosDaFila.map((c) => Math.round(c.getBoundingClientRect().top)));
              const retanguloDoCampo = campo ? campo.getBoundingClientRect() : null;
              const abas = coluna.querySelector('[role="tablist"]');
              const filhos = Array.prototype.map.call(raiz.children, (c) => ({
                h: Math.round(c.getBoundingClientRect().height),
                cls: String(c.className || "").slice(0, 60),
              }));
              return {
                abas_h: abas ? Math.round(abas.getBoundingClientRect().height) : 0,
                abas_w: abas ? Math.round(abas.getBoundingClientRect().width) : 0,
                filhos,
                coluna: Math.round(coluna.getBoundingClientRect().width),
                topo_h: Math.round(raiz.getBoundingClientRect().height),
                campo_w: retanguloDoCampo ? Math.round(retanguloDoCampo.width) : 0,
                fila_h: retanguloDaFila ? Math.round(retanguloDaFila.height) : 0,
                fila_linhas: retanguloDaFila ? tops.size : 0,
                fila_rolagem: fila ? fila.scrollWidth - fila.clientWidth : 0,
              };
            })()`),
          );
        }
      } finally {
        await browser?.close();
      }

      // `info`, e não `log`: o `no-console` do projeto só deixa warn/error/info.
      console.info("\n#6667 — topo do Inbox (browser real, fonte real, CSS do produto)");
      for (const r of linhas) {
        console.info(
          `coluna=${String(r.coluna).padStart(4)}px topo=${String(r.topo_h).padStart(3)}px ` +
            `campo=${String(r.campo_w).padStart(3)}px fila=${String(r.fila_h).padStart(2)}px ` +
            `linhas_da_fila=${r.fila_linhas} rolagem_da_fila=${r.fila_rolagem}px ` +
            `abas=${r.abas_h}px`,
          JSON.stringify(r.filhos),
        );
      }

      // Guarda de vacuidade: sem nada medido, tudo abaixo passaria por não haver o
      // que verificar.
      expect(linhas).toHaveLength(COLUNAS.length);
      for (const r of linhas) {
        // A fila existe e é UMA linha: 32 px de controle + o resto do nada.
        expect(r.fila_h as number, "a fila de filtros quebrou em mais de uma linha").toBeLessThanOrEqual(34);
        expect(r.fila_linhas as number, "os controles da fila não estão lado a lado").toBe(1);
        // O campo de busca ganhou largura: antes, dividindo a linha com os
        // chips, sobravam ~92 px a 272.
        expect(r.campo_w as number, "o campo de busca sumiu ou não é flex-1").toBeGreaterThan(200);
        // O bloco inteiro (busca + fila + abas) cabe em menos que antes.
        // Medido no `origin/main` com esta MESMA sonda, com os 4 seletores:
        //   240 → 325 · 272 → 325 · 300 → 287 · 380 → 249
        // e aqui: 240 → 241 · 272 → 241 · 300 → 203 · 380 → 165 (−84 em toda a faixa).
        expect(
          r.topo_h as number,
          "o topo não encolheu: no origin/main este bloco media 325 px a 272 px",
        ).toBeLessThanOrEqual(245);
      }
    },
  );
});
