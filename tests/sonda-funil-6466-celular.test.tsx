import { existsSync, readFileSync } from "node:fs";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
import { chromium, type Browser } from "@playwright/test";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

/**
 * O ACEITE DE ALTURA DO FUNIL NO CELULAR (#6466), MEDIDO EM CHROMIUM.
 *
 * A issue pede: "em 390 px de largura, o quadro ocupa pelo menos dois terços da
 * altura da tela". O teste irmão `tests/unit/funil-do-celular-6466.test.tsx`
 * prende a ESTRUTURA (gaveta, menu «⋯», abas na linha do nome, flutuante) em
 * jsdom, que não tem motor de layout. Aqui a tela real é renderizada com o
 * Tailwind do repo e a altura do quadro é medida contra `window.innerHeight`.
 *
 * Exige Chromium e compila o Tailwind inteiro (~1 min), então o gate é uma
 * variável de ambiente — o CI unitário não tem browser:
 *
 *   SONDA_FUNIL_6466=1 CHROME_BIN=/caminho/chrome \
 *     pnpm exec vitest run tests/sonda-funil-6466-celular.test.tsx
 *
 * Sem a variável o caso aparece como `skipped`, que é a foto honesta de "não
 * medi" — a mesma decisão de `tests/sonda-ficha-entre-md-e-xl-4822.test.tsx`.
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
// A raiz do quadro real é `flex min-h-0 flex-1 ...` (KanbanBoard.tsx). O dublê
// repete só a geometria: é ela que decide quanto da tela o quadro ocupa.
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
      "medir altura sem motor é o verde por ausência de motor que ela evita.",
  );
}

async function compilarCssDoProduto(): Promise<string> {
  const origem = "app/globals.css";
  const resultado = await postcss([tailwind()]).process(readFileSync(origem, "utf8"), { from: origem });
  return resultado.css;
}

const ARMADA = process.env.SONDA_FUNIL_6466 === "1";
const LARGURA_DO_CELULAR = 390;
const ALTURA_DO_CELULAR = 844;

describe("altura do quadro em 390 px (#6466)", () => {
  it.skipIf(!ARMADA)(
    "em 390x844 o quadro ocupa pelo menos dois terços da altura da tela",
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
      expect(html, "a página do funil não renderizou nada").toContain("data-testid=\"quadro-do-funil\"");

      let browser: Browser | null = null;
      let medida = { tela: 0, largura: 0, quadro: 0, cabecalho: 0, filtros: 0, rolagemHorizontal: 0 };
      try {
        browser = await chromium.launch({ executablePath: chromeBinario() });
        const page = await browser.newPage({
          viewport: { width: LARGURA_DO_CELULAR, height: ALTURA_DO_CELULAR },
        });
        await page.setContent(
          `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head>` +
            `<body style="margin:0;--faixas-de-cima:0px">${html}</body></html>`,
        );
        medida = await page.evaluate(
          `(() => {
            const quadro = document.querySelector('[data-testid="quadro-do-funil"]');
            const cabecalho = document.querySelector('[data-testid="cabecalho-do-funil"]');
            const filtros = document.querySelector('[data-testid="abrir-filtros"]');
            const r = (el) => (el ? el.getBoundingClientRect() : null);
            return {
              tela: window.innerHeight,
              largura: window.innerWidth,
              quadro: r(quadro)?.height ?? 0,
              cabecalho: r(cabecalho)?.height ?? 0,
              filtros: r(filtros)?.height ?? 0,
              rolagemHorizontal: document.documentElement.scrollWidth - window.innerWidth,
            };
          })()`,
        );
      } finally {
        await browser?.close();
      }

      const fracao = medida.quadro / medida.tela;
      // `info`, e não `log`: o `no-console` do projeto só deixa warn/error/info.
      console.info(
        `\n#6466 — 390x${medida.tela}: cabeçalho=${medida.cabecalho}px ` +
          `filtros=${medida.filtros}px quadro=${medida.quadro}px ` +
          `(${(fracao * 100).toFixed(1)}% da tela) rolagem-horizontal=${medida.rolagemHorizontal}px`,
      );

      expect(medida.largura).toBe(LARGURA_DO_CELULAR);
      expect(medida.rolagemHorizontal, "o cabeçalho estourou a largura de 390 px").toBeLessThanOrEqual(0);
      expect(
        fracao,
        `o quadro ocupa ${(fracao * 100).toFixed(1)}% da tela; o aceite pede 66,7%`,
      ).toBeGreaterThanOrEqual(2 / 3);
    },
  );
});
