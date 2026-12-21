/**
 * MELHORIA VISUAL NO CELULAR (#6270).
 *
 * ─── O que este arquivo prende ──────────────────────────────────────────────
 *
 * 1. Piso de 12px do design system (`docs/design-system/03-typography.md:133`):
 *    nenhum uso de 10px ou 11px sobra em `CRMSidePanel.tsx` (a Ficha do contato
 *    no Inbox) nem em `ConversationTagsEditor.tsx` — e a catraca varre
 *    `components/inbox` inteira (contadores, selos, metadados da lista, abas,
 *    balões, avisos e anexos), para o resto do Inbox não voltar ao 10px/11px.
 *    A régua é a classe, como nas cercas de layout do repo: o jsdom não tem
 *    motor de layout, mas o Chromium/Safari leem exatamente esta classe.
 *    Arquivos de teste ficam de fora (citam as classes proibidas na asserção).
 * 2. As etiquetas renderizadas no editor da conversa saem com `text-xs` (12px),
 *    não com tamanho fixo abaixo do piso.
 * 3. A folga do botão flutuante "Nova conversa" mora DENTRO da rolagem
 *    (`ConversationList`, `max-md:pb-[calc(4rem_+_env(...))]`), nunca no
 *    invólucro da lista no `InboxLayout`. A #5583 (PR #5596) tirou a reserva do
 *    contêiner porque ali ela vira uma faixa fixa em branco acima da barra de
 *    baixo; margem ou padding no invólucro traz essa faixa de volta e soma uma
 *    segunda folga à que já existe. A cerca da #5583 olha a coluna e a raiz da
 *    lista; esta cobre o terceiro elemento, o invólucro.
 *
 * O jsdom não tem motor de layout; a régua aqui é a classe/estrutura que o
 * Chromium/Safari aplica, do mesmo modo que as cercas de layout do repo.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const VOCABULARIO = ["obra", "vip"];

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useModulosLigados: () => [],
  useAuth: () => ({ activeOrg: { role: "agent" } }),
}));
vi.mock("@/hooks/inbox/useConversationTags", () => ({
  useUpdateConversationTags: () => ({ mutate: vi.fn(), isPending: false }),
  useConversationTagVocabulary: () => ({ data: VOCABULARIO }),
}));
vi.mock("@/hooks/tags/useDefinirCorDaEtiqueta", () => ({
  useDefinirCorDaEtiqueta: () => ({ definirCor: vi.fn() }),
}));
vi.mock("@/components/tags/CoresDasEtiquetas", () => ({
  useCoresDasEtiquetas: () => ({}),
  useCorDaEtiqueta: () => null,
}));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { ConversationTagsEditor } from "./ConversationTagsEditor";

function fonte(caminho: string): string {
  return readFileSync(caminho, "utf8");
}

/** Código de produção do Inbox, recursivo, sem os arquivos de teste. */
function arquivosDeCodigoDoInbox(dir = "components/inbox"): string[] {
  const saida: string[] = [];
  for (const nome of readdirSync(dir)) {
    const caminho = join(dir, nome);
    if (statSync(caminho).isDirectory()) {
      saida.push(...arquivosDeCodigoDoInbox(caminho));
      continue;
    }
    if (!/\.(ts|tsx)$/.test(nome)) continue;
    if (/\.(test|spec)\.(ts|tsx)$/.test(nome)) continue;
    saida.push(caminho);
  }
  return saida;
}

function classes(el: Element): string[] {
  return (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

afterEach(cleanup);

describe("piso de 12px nos textos da Ficha do contato e das etiquetas (#6270)", () => {
  it("CRMSidePanel e ConversationTagsEditor não têm 10px nem 11px", () => {
    for (const arquivo of [
      "components/inbox/CRMSidePanel.tsx",
      "components/inbox/ConversationTagsEditor.tsx",
    ]) {
      const proibidos = fonte(arquivo).match(/text-\[(?:10|11)px\]/g) ?? [];
      expect(proibidos, `${arquivo} ainda tem texto abaixo do piso: ${proibidos.join(", ")}`).toEqual(
        [],
      );
    }
  });

  it("a pasta do Inbox inteira fica no piso de 12px (a régua não passa por vacância)", () => {
    const arquivos = arquivosDeCodigoDoInbox();
    expect(arquivos.length, "a varredura não achou o código do Inbox").toBeGreaterThan(30);
    expect(arquivos).toContain("components/inbox/ConversationListItem.tsx");
    expect(arquivos).toContain("components/inbox/media/AudioPlayer.tsx");

    const infratores: string[] = [];
    for (const arquivo of arquivos) {
      const linhas = fonte(arquivo).split("\n");
      linhas.forEach((linha, indice) => {
        for (const achado of linha.matchAll(/text-\[(\d+(?:\.\d+)?)px\]/g)) {
          if (Number(achado[1]) < 12) infratores.push(`${arquivo}:${indice + 1} ${achado[0]}`);
        }
      });
    }
    expect(
      infratores,
      `texto abaixo do piso de 12px (use text-xs) em:\n${infratores.join("\n")}`,
    ).toEqual([]);
  });

  it("as etiquetas da conversa renderizam em text-xs (12px)", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ConversationTagsEditor conversationId="c1" orgId="o1" tags={["vip"]} />
      </QueryClientProvider>,
    );

    const chip = screen.getByText("vip");
    expect(classes(chip), "o chip da etiqueta perdeu o piso de 12px").toContain("text-xs");
    expect(classes(chip)).not.toContain("text-[10px]");

    const sugestao = screen.getByRole("button", { name: "+ obra" });
    expect(classes(sugestao), "a sugestão de etiqueta perdeu o piso de 12px").toContain(
      "text-xs",
    );
    expect(classes(sugestao)).not.toContain("text-[10px]");
  });
});

describe("o botão Nova conversa e a folga no fim da lista (#6270, #5583)", () => {
  it("o invólucro da lista não reserva faixa: a folga fica dentro da rolagem", () => {
    const layout = fonte("components/inbox/InboxLayout.tsx");
    const inicio = layout.indexOf("<ConversationList");
    expect(inicio, "a ConversationList sumiu do InboxLayout").toBeGreaterThan(-1);
    const abertura = layout.lastIndexOf("<div", inicio);
    const involucro = layout.slice(abertura, layout.indexOf(">", abertura) + 1);

    expect(
      involucro,
      "o invólucro da ConversationList ganhou classe: reserva aqui recria a faixa em branco da #5583",
    ).toBe('<div className="min-h-0 flex-1 overflow-hidden">');
    expect(involucro).not.toMatch(/max-md:(?:mb|pb)-/);

    expect(
      fonte("components/inbox/ConversationList.tsx"),
      "a folga do botão saiu da rolagem da lista: o último cartão volta a ficar sob o botão",
    ).toContain(
      'className="group/lista flex-1 overflow-y-auto max-md:pb-[calc(4rem_+_env(safe-area-inset-bottom,0px))]"',
    );
  });

  it("o botão continua o mesmo (fixed, 44px, md:hidden) e o desktop não muda", () => {
    const painel = fonte("components/inbox/PainelIniciarConversa.tsx");

    // O botão não foi redesenhado: mesmo rótulo, mesmo alvo de 44px, mesma
    // âncora no canto, escondido em `md`.
    expect(painel).toContain('className="fixed right-4 z-40 gap-2 rounded-full shadow-lg md:hidden"');
    expect(painel).toContain(
      'style={{ bottom: "calc(env(safe-area-inset-bottom) + var(--rodape-ocupado, 0px) + 1rem)" }}',
    );
    expect(painel).toContain('data-testid="nova-conversa-no-celular"');
    // No computador o comando é o ÍCONE da linha da busca (auditoria de
    // design, G1): a faixa larga do topo saiu — e o botão continua só no
    // computador (`max-md:hidden`).
    expect(painel).toContain('className="ds-alvo-44 h-9 w-9 shrink-0 max-md:hidden"');
  });
});
