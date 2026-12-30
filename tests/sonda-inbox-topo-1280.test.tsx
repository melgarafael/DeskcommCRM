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
import { existsSync, mkdirSync, readFileSync } from "node:fs";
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

function htmlDoInboxFilters(value: InboxFiltersValue = VALUE): string {
  const { container } = render(<InboxFilters value={value} onChange={() => {}} filas={FILAS} />);
  const raiz = container.firstElementChild;
  expect(raiz, "o InboxFilters não renderizou nada").toBeTruthy();
  return raiz!.outerHTML;
}

/**
 * O gate de armamento. `skipIf` deixa o CI ver "skipped" — que é a foto honesta
 * de "não medi": uma sonda desarmada não passa, ela some do placar.
 */
const ARMADA = process.env.SONDA_TOPO_INBOX === "1";

/** Com filtro do painel ligado ele nasce ABERTO — é o estado "com filtros abertos". */
const VALUE_COM_FILTROS: InboxFiltersValue = { ...VALUE, onlyGroups: true, tag: ["vip"] };

/** Onde as capturas ficam, versionadas (doutrina de QA visual). */
const EVIDENCIA = "evidence/inbox-filtros-em-painel";

describe("sonda — o topo da lista do Inbox, medido em browser", () => {
  it.skipIf(!ARMADA)(
    "a linha de filtros é UMA linha, nada rola escondido, e o painel aberto cabe na coluna",
    async () => {
      const css = await compilarCssDoProduto();
      const estados = [
        ["fechado", htmlDoInboxFilters()],
        ["aberto", htmlDoInboxFilters(VALUE_COM_FILTROS)],
      ] as const;
      mkdirSync(EVIDENCIA, { recursive: true });
      let browser: Browser | null = null;
      const linhas: Array<Record<string, unknown>> = [];
      try {
        browser = await chromium.launch({ executablePath: chromeBinario() });
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
        for (const [estado, html] of estados) {
          await page.setContent(
            `<!doctype html><html class="dark" data-theme="dark"><head><meta charset="utf-8"><style>${fonteRealEmBase64()}</style>` +
              `<style>:root{--font-atkinson:"AtkinsonSonda"}</style><style>${css}</style></head>` +
              `<body style="margin:0;padding:16px" class="bg-background text-text"><div id="coluna" style="width:272px">${html}</div></body></html>`,
          );
          for (const larguraDaColuna of COLUNAS) {
            await page.evaluate((w) => {
              document.getElementById("coluna")!.style.width = `${w}px`;
            }, larguraDaColuna);
            const medida = (await page.evaluate(`(() => {
              const coluna = document.getElementById("coluna");
              const raiz = coluna.firstElementChild;
              const linha = coluna.querySelector('[data-testid="linha-de-filtros"]');
              const painel = coluna.querySelector('[data-testid="painel-de-filtros"]');
              const campo = coluna.querySelector('input[aria-label]');
              const visiveis = (el) =>
                el ? Array.prototype.filter.call(el.querySelectorAll("button,[role=combobox]"),
                  (c) => c.getBoundingClientRect().width > 0) : [];
              const tops = new Set(
                Array.prototype.filter.call(linha ? linha.children : [], (c) => c.getBoundingClientRect().width > 0)
                  .map((c) => Math.round(c.getBoundingClientRect().top)));
              const direita = coluna.getBoundingClientRect().right;
              // Controle que passa da borda da coluna = controle cortado.
              const cortados = visiveis(raiz)
                .filter((c) => c.getBoundingClientRect().right > direita + 0.5)
                .map((c) => c.getAttribute("aria-label") || c.textContent.trim());
              return {
                coluna: Math.round(coluna.getBoundingClientRect().width),
                topo_h: Math.round(raiz.getBoundingClientRect().height),
                campo_w: campo ? Math.round(campo.getBoundingClientRect().width) : 0,
                linha_h: linha ? Math.round(linha.getBoundingClientRect().height) : 0,
                linha_linhas: tops.size,
                linha_rolagem: linha ? linha.scrollWidth - linha.clientWidth : -1,
                painel_h: painel ? Math.round(painel.getBoundingClientRect().height) : 0,
                painel_rolagem: painel ? painel.scrollWidth - painel.clientWidth : -1,
                painel_controles: visiveis(painel).length,
                cortados,
              };
            })()`)) as Record<string, unknown>;
            linhas.push({ estado, ...medida });
            await page
              .locator("#coluna")
              .screenshot({ path: `${EVIDENCIA}/${estado}-${larguraDaColuna}px.png` });
          }
        }
      } finally {
        await browser?.close();
      }

      // `info`, e não `log`: o `no-console` do projeto só deixa warn/error/info.
      console.info("\nInbox — linha de filtros + painel (browser real, fonte real, CSS do produto)");
      for (const r of linhas) console.info(JSON.stringify(r));

      // Guarda de vacuidade: sem nada medido, tudo abaixo passaria por não haver o
      // que verificar.
      expect(linhas).toHaveLength(COLUNAS.length * 2);
      for (const r of linhas) {
        // «Filtros» + «Não lidos» numa linha só, e nada rolando por dentro: era
        // a rolagem com a barra escondida que cortava o último seletor.
        expect(r.linha_linhas, `${r.estado}/${r.coluna}: a linha de filtros quebrou`).toBe(1);
        expect(r.linha_rolagem, `${r.estado}/${r.coluna}: a linha de filtros rola`).toBe(0);
        expect(r.cortados, `${r.estado}/${r.coluna}: controle passando da coluna`).toEqual([]);
        expect(r.campo_w as number, "o campo de busca sumiu ou não é flex-1").toBeGreaterThan(200);
        if (r.estado === "fechado") {
          expect(r.painel_h, "o painel fechado ocupa espaço").toBe(0);
        } else {
          // Tipo (2) + número + etiqueta + atendente + fila + «Limpar filtros».
          expect(r.painel_controles as number, "o painel aberto não mostra os seletores").toBeGreaterThanOrEqual(6);
          expect(r.painel_rolagem, `${r.coluna}: o painel rola de lado`).toBe(0);
        }
      }
    },
  );
});
