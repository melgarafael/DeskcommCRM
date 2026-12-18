/**
 * #5769 — com UM funil vivo, a tela "Funis" é o quadro dele.
 *
 * A lista de funis existe para ESCOLHER. Numa instalação de um funil só ela é
 * uma lista de um item: todo acesso ao quadro custa um clique a mais (menu
 * "Funis" e depois o único cartão). O desvio é do SERVIDOR, não do cliente —
 * um `useEffect` que redireciona depois de pintar mostraria a lista por um
 * quadro antes de trocar.
 *
 * A régua é a QUANTIDADE de funis não arquivados, e não `is_default`: com dois
 * funis vivos e um deles padrão, a lista continua sendo a tela (a issue pede o
 * caso de um funil; abrir no padrão com vários é outra decisão de produto).
 *
 * E `?lista=1` é a porta de volta: a lista é onde se cria, reordena, arquiva e
 * importa funil, então quem administra precisa continuar chegando nela mesmo
 * com um funil só (o "Cuidado" do corpo da issue).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { requireAuthMock, resolveActiveOrgMock, createClientMock, redirectMock } = vi.hoisted(
  () => ({
    requireAuthMock: vi.fn(),
    resolveActiveOrgMock: vi.fn(),
    createClientMock: vi.fn(),
    redirectMock: vi.fn(),
  }),
);

vi.mock("@/lib/auth/server", () => ({
  requireAuth: requireAuthMock,
  resolveActiveOrg: resolveActiveOrgMock,
}));

vi.mock("@/lib/supabase/server", () => ({ createClient: createClientMock }));

vi.mock("next/navigation", () => ({ redirect: redirectMock }));

// A lista em si tem o teste dela (`_client.test.tsx`); aqui o que se mede é a
// DECISÃO do servidor — qual tela a rota entrega. O dublê registra quantos
// funis chegaram, para os casos de 0 e 2+ saberem que a lista foi renderizada.
vi.mock("./_client", async () => {
  const { createElement } = await import("react");
  return {
    FunisClient: (props: { funis: unknown[] }) =>
      createElement("div", {
        "data-testid": "lista-de-funis",
        "data-quantidade": props.funis.length,
      }),
  };
});

import KanbanPickerPage from "./page";

const ORG = "11111111-1111-4111-8111-111111111111";

interface FunilDaConsulta {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  position: number;
  is_default: boolean;
  is_client_pipeline: boolean;
  is_archived: boolean;
}

function funil(id: string, extra: Partial<FunilDaConsulta> = {}): FunilDaConsulta {
  return {
    id,
    name: `Funil ${id}`,
    slug: `funil-${id}`,
    description: null,
    position: 0,
    is_default: false,
    is_client_pipeline: false,
    is_archived: false,
    ...extra,
  };
}

/** A consulta da página (`from → select → eq → order`) devolvendo estas linhas. */
function bancoComFunil(funis: FunilDaConsulta[]): void {
  const order = vi.fn().mockResolvedValue({ data: funis, error: null });
  const eq = vi.fn(() => ({ order }));
  const select = vi.fn(() => ({ eq }));
  createClientMock.mockResolvedValue({ from: vi.fn(() => ({ select })) });
}

async function abrirTela(lista?: string) {
  const elemento = await KanbanPickerPage({
    searchParams: Promise.resolve(lista === undefined ? {} : { lista }),
  });
  render(elemento);
}

beforeEach(() => {
  redirectMock.mockReset();
  // `redirect()` do Next interrompe a renderização lançando: o dublê faz o
  // mesmo, para o caso de um funil provar que a lista NEM chega a montar.
  redirectMock.mockImplementation((destino: string) => {
    throw new Error(`REDIRECT:${destino}`);
  });
  requireAuthMock.mockResolvedValue({ id: "u-1", idioma: "pt-BR", is_platform_admin: false });
  resolveActiveOrgMock.mockResolvedValue({ orgId: ORG, role: "admin" });
});

afterEach(cleanup);

describe("KanbanPickerPage — um funil só abre o quadro (#5769)", () => {
  it("com um funil vivo, manda para o quadro dele em vez de mostrar a lista", async () => {
    bancoComFunil([funil("p-1")]);

    await expect(
      abrirTela(),
      "com um único funil não arquivado, /app/kanban deveria redirecionar para /app/pipelines/p-1 em vez de renderizar a lista de um item",
    ).rejects.toThrow("REDIRECT:/app/pipelines/p-1");

    expect(redirectMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("lista-de-funis")).toBeNull();
  });

  it("sem funil nenhum, a lista continua sendo a tela", async () => {
    bancoComFunil([]);

    await abrirTela();

    expect(redirectMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("lista-de-funis")).toHaveAttribute("data-quantidade", "0");
  });

  it("com dois funis, a lista continua sendo a tela", async () => {
    bancoComFunil([funil("p-1"), funil("p-2", { position: 1 })]);

    await abrirTela();

    expect(redirectMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("lista-de-funis")).toHaveAttribute("data-quantidade", "2");
  });

  it("com dois funis e um deles padrão, NÃO desvia — a régua é a quantidade", async () => {
    bancoComFunil([funil("p-1", { is_default: true }), funil("p-2", { position: 1 })]);

    await abrirTela();

    expect(redirectMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("lista-de-funis")).toHaveAttribute("data-quantidade", "2");
  });

  it("funil arquivado não conta: um vivo e um arquivado desviam para o vivo", async () => {
    bancoComFunil([funil("p-1"), funil("p-2", { position: 1, is_archived: true })]);

    await expect(abrirTela()).rejects.toThrow("REDIRECT:/app/pipelines/p-1");

    expect(screen.queryByTestId("lista-de-funis")).toBeNull();
  });

  it("`?lista=1` abre a lista mesmo com um funil só — a porta de quem administra", async () => {
    bancoComFunil([funil("p-1")]);

    await abrirTela("1");

    expect(redirectMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("lista-de-funis")).toHaveAttribute("data-quantidade", "1");
  });
});
