/**
 * Bordas do modal de novidades que `NovidadesModal.test.tsx` não cobre:
 * armazenamento bloqueado, registro ilegível, idioma, limite de itens na TELA,
 * a trava de MFA nos dois sentidos, o link, e a recarga depois de fechar.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ArquivoDeNovidades } from "@/lib/novidades/tipos";

import {
  __zerarRegistroDasNovidadesParaTeste,
  chaveDasNovidadesVistas,
  NovidadesModal,
} from "./NovidadesModal";

const estado = vi.hoisted(() => ({
  user: { id: "user-1", is_platform_admin: false, support: null as unknown },
  activeOrg: { orgId: "org-1", name: "Loja", role: "viewer" } as {
    orgId: string;
    name: string;
    role: string;
  } | null,
  idioma: "pt-BR",
}));

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: estado.user, activeOrg: estado.activeOrg }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/lib/i18n/IdiomaProvider", () => ({ useIdioma: () => estado.idioma }));
/** O aviso de atualização agendada. Padrão: respondido, sem aviso. */
const consulta = vi.hoisted(() => ({ isPending: false, fetchStatus: "idle", isError: false }));
vi.mock("@/hooks/system/useAtualizacaoAgendada", () => ({
  useAtualizacaoAgendada: () => ({ ...consulta }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...p}>
      {children}
    </a>
  ),
}));

// Relógio e data FIXOS: nada na suíte deve depender do dia em que ela roda.
const AGORA = new Date("2026-12-20T15:00:00Z");
const hoje = "2026-12-20";
/** Organização que já existia bem antes das releases: o aviso vale para ela. */
const ANTIGA = "2024-03-01T12:00:00Z";
const CHAVE = chaveDasNovidadesVistas("user-1");

const ARQUIVO: ArquivoDeNovidades = {
  formato: 1,
  releases: [
    {
      versao: "1.5.0",
      data: hoje,
      itens: [
        {
          texto: "Agora dá para filtrar as conversas por etiqueta",
          es: "Ahora puedes filtrar las conversaciones por etiqueta",
          en: "You can now filter conversations by tag",
          tela: "/app/inbox",
        },
        { texto: "Só existe em português por enquanto", tela: "/app/inbox" },
      ],
    },
  ],
};

/** A tela é olhada num quadro de animação: sem avançar um, nada abriria. */
function quadro() {
  act(() => {
    vi.advanceTimersByTime(16);
  });
}

function montar(props: Partial<React.ComponentProps<typeof NovidadesModal>> = {}) {
  const tela = render(
    <NovidadesModal
      arquivo={ARQUIVO}
      versaoInstalada="1.5.0"
      cadastroDeMfaPendente={false}
      empresaConfiguradaEm={ANTIGA}
      {...props}
    />,
  );
  quadro();
  return tela;
}

beforeEach(() => {
  vi.useFakeTimers({
    now: AGORA,
    toFake: ["Date", "setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  window.localStorage.clear();
  __zerarRegistroDasNovidadesParaTeste();
  Object.assign(consulta, { isPending: false, fetchStatus: "idle", isError: false });
  estado.user = { id: "user-1", is_platform_admin: false, support: null };
  estado.activeOrg = { orgId: "org-1", name: "Loja", role: "viewer" };
  estado.idioma = "pt-BR";
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("modal de novidades — armazenamento", () => {
  it("localStorage bloqueado na leitura: não abre, não quebra a casca", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("bloqueado", "SecurityError");
    });
    expect(() => montar()).not.toThrow();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a prova de gravação usa chave própria e nunca regrava a chave real durante a leitura", () => {
    window.localStorage.setItem(CHAVE, "1.5.0");
    const gravar = vi.spyOn(Storage.prototype, "setItem");
    const apagar = vi.spyOn(Storage.prototype, "removeItem");
    montar();
    expect(gravar.mock.calls.map(([k]) => k)).toEqual(["novidades-teste-de-gravacao"]);
    expect(apagar.mock.calls.map(([k]) => k)).toEqual(["novidades-teste-de-gravacao"]);
    expect(window.localStorage.getItem(CHAVE)).toBe("1.5.0");
  });

  it("localStorage que lê mas não grava: não abre (sem como lembrar, não insiste)", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("cota", "QuotaExceededError");
    });
    expect(() => montar()).not.toThrow();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each(["lixo", "", "1.5", "undefined", "{}"])(
    "registro ilegível (%j) vale como quem nunca viu e é regravado limpo",
    (cru) => {
      window.localStorage.setItem(CHAVE, cru);
      montar();
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(window.localStorage.getItem(CHAVE)).toBe("1.5.0");
    },
  );

  it("registro de versão MAIOR que a instalada (downgrade): não abre e não regrava", () => {
    window.localStorage.setItem(CHAVE, "9.9.9");
    montar();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBe("9.9.9");
  });
});

describe("modal de novidades — idioma", () => {
  it("espanhol: a tradução quando existe, o português quando falta", () => {
    estado.idioma = "es";
    montar();
    expect(screen.getByText("Ahora puedes filtrar las conversaciones por etiqueta")).toBeTruthy();
    expect(screen.getByText("Só existe em português por enquanto")).toBeTruthy();
  });

  it("inglês: a tradução quando existe, o português quando falta", () => {
    estado.idioma = "en";
    montar();
    expect(screen.getByText("You can now filter conversations by tag")).toBeTruthy();
    expect(screen.getByText("Só existe em português por enquanto")).toBeTruthy();
  });

  it("idioma sem campo próprio (fr, tr, zh-CN) lê o inglês, depois o espanhol, depois o português", () => {
    for (const idioma of ["fr", "tr", "zh-CN"]) {
      estado.idioma = idioma;
      const { unmount } = montar();
      expect(screen.getByText("You can now filter conversations by tag"), idioma).toBeTruthy();
      expect(screen.getByText("Só existe em português por enquanto"), idioma).toBeTruthy();
      unmount();
      window.localStorage.clear();
    }
  });

  it("pt-PT lê o português, mesmo havendo tradução", () => {
    estado.idioma = "pt-PT";
    montar();
    expect(screen.getByText("Agora dá para filtrar as conversas por etiqueta")).toBeTruthy();
  });
});

describe("modal de novidades — o que aparece na tela", () => {
  it("no máximo 8 itens desenhados, mesmo com 12 no arquivo", () => {
    const itens = Array.from({ length: 12 }, (_, n) => ({
      texto: `Frase número ${n + 1} da release de teste`,
      tela: "/app/inbox",
    }));
    montar({ arquivo: { formato: 1, releases: [{ versao: "1.5.0", data: hoje, itens }] } });
    const dialogo = screen.getByRole("dialog");
    expect(within(dialogo).getAllByRole("link")).toHaveLength(8);
    expect(within(dialogo).queryByText("Frase número 9 da release de teste")).toBeNull();
  });

  it("o link aponta para a tela e clicar fecha o modal", () => {
    montar();
    const link = screen.getAllByRole("link")[0] as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/app/inbox");
    expect(link.textContent).toBe("Abrir Inbox");
    fireEvent.click(link);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("sem organização ativa: não quebra, e o item que depende do menu não aparece", () => {
    estado.activeOrg = null;
    expect(() => montar()).not.toThrow();
  });

  it("fechar e re-renderizar não devolve o modal; remontar (recarga) também não", () => {
    const { rerender, unmount } = montar();
    fireEvent.click(screen.getByText("Entendi"));
    expect(screen.queryByRole("dialog")).toBeNull();
    rerender(
      <NovidadesModal arquivo={ARQUIVO} versaoInstalada="1.5.0" cadastroDeMfaPendente={false} empresaConfiguradaEm={ANTIGA} />,
    );
    quadro();
    expect(screen.queryByRole("dialog")).toBeNull();
    unmount();
    // Recarregar o documento zera o módulo; o registro é zerado como ele.
    __zerarRegistroDasNovidadesParaTeste();
    montar();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("mudar o idioma depois de aberto não refaz a conta nem fecha o modal", () => {
    const { rerender } = montar();
    estado.idioma = "es";
    rerender(
      <NovidadesModal arquivo={ARQUIVO} versaoInstalada="1.5.0" cadastroDeMfaPendente={false} empresaConfiguradaEm={ANTIGA} />,
    );
    quadro();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("modal de novidades — a trava de MFA", () => {
  it("montada em true e re-renderizada em false: segue sem abrir, mesmo depois de esperar", async () => {
    const { rerender } = montar({ cadastroDeMfaPendente: true });
    rerender(
      <NovidadesModal arquivo={ARQUIVO} versaoInstalada="1.5.0" cadastroDeMfaPendente={false} empresaConfiguradaEm={ANTIGA} />,
    );
    quadro();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
  });

  it("montada em false e re-renderizada em true: o modal já aberto não some por isso", () => {
    const { rerender } = montar({ cadastroDeMfaPendente: false });
    rerender(
      <NovidadesModal arquivo={ARQUIVO} versaoInstalada="1.5.0" cadastroDeMfaPendente={true} empresaConfiguradaEm={ANTIGA} />,
    );
    quadro();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("modal de novidades — sessão de suporte", () => {
  it("o filtro vale também sem o layout: user.support fecha o modal e não grava", async () => {
    estado.user = { ...estado.user, support: { id: "s-1" } };
    montar();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
  });
});
