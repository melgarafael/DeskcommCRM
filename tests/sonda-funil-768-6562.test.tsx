import { existsSync, readFileSync } from "node:fs";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { chromium, type Browser } from "@playwright/test";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

/**
 * O CABEÇALHO DO FUNIL EM 768 px COM A BARRA LATERAL ABERTA (#6562).
 *
 * ─── O defeito, medido na issue ──────────────────────────────────────────────
 *
 * A 768 px de janela, com a barra lateral aberta (240 px), a área de conteúdo
 * vai de x=264 a x=744 — 480 px úteis. Na main o `h1` do funil ficava com
 * largura 0 e «Novo negócio» era empurrado para fora da tela (x = 782–931).
 * A causa é o cabeçalho de `md:` para cima: `flex-nowrap` com o grupo de ações
 * `shrink-0`, então o título encolhia até zero e as ações transbordavam.
 *
 * ─── O que este arquivo prova, e como ───────────────────────────────────────
 *
 * O teste irmão `app/app/pipelines/[id]/cabecalho-do-funil-768.test.tsx` prende
 * a ESTRUTURA das classes em jsdom (roda sempre, inclusive no CI). Aqui o
 * Chromium mede o efeito: com o Tailwind do próprio repo, a 768 px, o `h1` tem
 * largura maior que zero e a borda direita de «Novo negócio» cabe dentro de
 * x=744.
 *
 * Exige Chromium e compila o Tailwind inteiro (~1 min), então o gate é uma
 * variável de ambiente — o CI unitário não tem browser:
 *
 *   SONDA_FUNIL_768=1 CHROME_BIN=/caminho/chrome \
 *     pnpm exec vitest run tests/sonda-funil-768-6562.test.tsx
 *
 * Sem a variável o caso aparece como `skipped`, que é a foto honesta de "não
 * medi" — a mesma decisão de `tests/sonda-funil-6466-celular.test.tsx`.
 */

window.HTMLElement.prototype.scrollIntoView = vi.fn();
window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
window.HTMLElement.prototype.setPointerCapture = vi.fn();
window.HTMLElement.prototype.releasePointerCapture = vi.fn();
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useUser: () => ({ id: "u-1" }),
  useActiveOrg: () => ({ orgId: "org-1", role: "admin" }),
  usePermission: () => true,
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({ useAssignableMembers: () => ({ data: [] }) }));
vi.mock("@/hooks/kanban/useAssignableAgents", () => ({ useAssignableAgents: () => ({ data: [] }) }));
vi.mock("@/hooks/channels/useCoresDosCanais", () => ({
  CoresDosCanaisProvider: ({ children }: { children?: ReactNode }) => children,
  useCoresDosCanais: () => null,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/app/pipelines/p-1",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/hooks/kanban/useBoard", () => ({
  useBoard: () => ({
    data: {
      pipeline: {
        id: "p-1",
        name: "Vendas",
        vocabulary: null,
        settings: {},
        is_archived: false,
      },
      stages: [],
      leads: [],
    },
    isLoading: false,
    error: null,
    pulses: new Map(),
    realtimeStatus: "SUBSCRIBED",
    seguranca: { divergencias: 0, ultimaVerificacao: null },
  }),
}));
vi.mock("@/hooks/kanban/useBulkAction", () => ({
  useBulkAction: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/components/kanban/NewLeadDialog", () => ({ NewLeadDialog: () => null }));
vi.mock("@/components/kanban/ListaDoFunil", () => ({ ListaDoFunil: () => null }));
vi.mock("@/components/kanban/CalendarioDoFunil", () => ({ CalendarioDoFunil: () => null }));
vi.mock("@/components/kanban/BulkActionBar", () => ({ BulkActionBar: () => null }));
vi.mock("@/components/kanban/KanbanBoard", () => ({
  KanbanBoard: () => (
    <div
      data-testid="quadro-do-funil"
      className="flex min-h-0 flex-1 items-start gap-3 overflow-auto px-4 pb-4"
    />
  ),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { PipelinePageClient } from "@/app/app/pipelines/[id]/_client";

function chromeBinario(): string {
  const candidatos = [process.env.CHROME_BIN, process.env.CHROMIUM_BIN].filter(
    (x): x is string => !!x,
  );
  for (const binario of candidatos) if (existsSync(binario)) return binario;
  throw new Error(
    "Sem Chromium. Aponte CHROME_BIN — esta sonda NÃO pula por falta de browser: " +
      "medir largura sem motor é o verde por ausência de motor que ela evita.",
  );
}

async function compilarCssDoProduto(): Promise<string> {
  const origem = "app/globals.css";
  const resultado = await postcss([tailwind()]).process(readFileSync(origem, "utf8"), { from: origem });
  return resultado.css;
}

const ARMADA = process.env.SONDA_FUNIL_768 === "1";
const LARGURA_DA_JANELA = 768;
const ALTURA_DA_JANELA = 1024;
// A barra lateral aberta ocupa 240 px e o `<main>` tem 24 px de margem de cada
// lado (sm:p-6): a área de conteúdo vai de x=264 a x=744. Medido na issue.
const MARGEM_ESQUERDA = 264;
const LARGURA_DO_CONTEUDO = 480;
const BORDA_DIREITA_DO_CONTEUDO = 744;

describe("cabeçalho do funil em 768 px com a lateral aberta (#6562)", () => {
  it.skipIf(!ARMADA)(
    "o h1 tem largura maior que zero e «Novo negócio» termina dentro de x=744",
    async () => {
      const css = await compilarCssDoProduto();
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { container, unmount } = render(
        <QueryClientProvider client={client}>
          <PipelinePageClient
            pipelineId="p-1"
            initialName="Vendas"
            role="admin"
            funis={[{ id: "p-1", name: "Vendas" }]}
            funilInicial={
              {
                id: "p-1",
                name: "Vendas",
                vocabulary: null,
                settings: {},
                is_archived: false,
              } as never
            }
            etapasIniciais={[
              { id: "e-1", name: "Prospecção", position: 0, is_won: false, is_lost: false },
            ] as never}
          />
        </QueryClientProvider>,
      );
      const html = container.innerHTML;
      unmount();
      expect(html, "a página do funil não renderizou nada").toContain(
        'data-testid="quadro-do-funil"',
      );

      let browser: Browser | null = null;
      let medida = {
        janela: 0,
        h1Largura: 0,
        h1Texto: "",
        h1Reticencias: false,
        botaoEsquerda: 0,
        botaoDireita: 0,
        cabecalhoAltura: 0,
        rolagemHorizontal: 0,
      };
      try {
        browser = await chromium.launch({ executablePath: chromeBinario() });
        const page = await browser.newPage({
          viewport: { width: LARGURA_DA_JANELA, height: ALTURA_DA_JANELA },
        });
        await page.setContent(
          `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head>` +
            `<body style="margin:0;--faixas-de-cima:0px">` +
            `<div style="margin-left:${MARGEM_ESQUERDA}px;width:${LARGURA_DO_CONTEUDO}px">${html}</div>` +
            `</body></html>`,
        );
        medida = await page.evaluate(
          `(() => {
            const h1 = document.querySelector('[data-testid="cabecalho-do-funil"] h1');
            const botao = document.querySelector('[data-testid="novo-negocio"]');
            const cabecalho = document.querySelector('[data-testid="cabecalho-do-funil"]');
            const r = (el) => (el ? el.getBoundingClientRect() : null);
            const h1Caixa = r(h1);
            const botaoCaixa = r(botao);
            const estiloDoH1 = h1 ? getComputedStyle(h1) : null;
            return {
              janela: window.innerWidth,
              h1Largura: h1Caixa?.width ?? 0,
              h1Texto: h1 ? h1.textContent.trim() : "",
              h1Reticencias: !!estiloDoH1 && estiloDoH1.textOverflow === "ellipsis",
              botaoEsquerda: botaoCaixa?.left ?? 0,
              botaoDireita: botaoCaixa?.right ?? 0,
              cabecalhoAltura: r(cabecalho)?.height ?? 0,
              rolagemHorizontal: document.documentElement.scrollWidth - window.innerWidth,
            };
          })()`,
        );
      } finally {
        await browser?.close();
      }

      // `info`, e não `log`: o `no-console` do projeto só deixa warn/error/info.
      console.info(
        `\n#6562 — ${medida.janela}px com lateral aberta: h1="${medida.h1Texto}" ` +
          `largura=${medida.h1Largura.toFixed(1)}px reticencias=${medida.h1Reticencias} ` +
          `botao=${medida.botaoEsquerda.toFixed(1)}–${medida.botaoDireita.toFixed(1)} ` +
          `cabecalho=${medida.cabecalhoAltura.toFixed(1)}px ` +
          `rolagem-horizontal=${medida.rolagemHorizontal}px`,
      );

      expect(medida.janela).toBe(LARGURA_DA_JANELA);
      expect(
        medida.h1Largura,
        `o nome do funil sumiu em 768 px: largura do h1 = ${medida.h1Largura}px`,
      ).toBeGreaterThan(0);
      expect(
        medida.h1Reticencias,
        "o título do funil precisa truncar com reticências quando não cabe",
      ).toBe(true);
      expect(
        medida.botaoDireita,
        `«Novo negócio» termina em x=${medida.botaoDireita.toFixed(1)}, além de x=${BORDA_DIREITA_DO_CONTEUDO}`,
      ).toBeLessThanOrEqual(BORDA_DIREITA_DO_CONTEUDO);
      expect(
        medida.botaoEsquerda,
        `«Novo negócio» começa fora da área de conteúdo (x=${medida.botaoEsquerda.toFixed(1)})`,
      ).toBeGreaterThanOrEqual(MARGEM_ESQUERDA);
      expect(
        medida.rolagemHorizontal,
        "o cabeçalho estourou a largura da janela em 768 px",
      ).toBeLessThanOrEqual(0);
    },
    180_000,
  );
});
