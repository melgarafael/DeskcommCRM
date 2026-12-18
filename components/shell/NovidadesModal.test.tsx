/**
 * O MODAL QUE MOSTRA UMA VEZ O QUE MUDOU.
 *
 * O que este arquivo prende, e o defeito de cada caso:
 *
 * - "uma vez, mesmo com recarga": o "já vi" é gravado AO ABRIR. Gravar ao fechar
 *   devolveria o modal a quem navegou pelo link sem clicar em "Entendi".
 * - o filtro de visibilidade: link para tela que o papel não alcança é um beco.
 * - a convivência: com outro diálogo aberto o modal espera, e abre quando ele sai.
 * - o cadastro de MFA: travado na primeira renderização, porque a revalidação da
 *   Server Action muda o `enrolled` no meio do fluxo.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ArquivoDeNovidades } from "@/lib/novidades/tipos";

import { chaveDasNovidadesVistas, NovidadesModal } from "./NovidadesModal";

const sessao = vi.hoisted(() => ({
  user: { id: "user-1", is_platform_admin: false, support: null as unknown },
  activeOrg: { orgId: "org-1", name: "Loja", role: "viewer" } as {
    orgId: string;
    name: string;
    role: string;
  },
}));

vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ user: sessao.user, activeOrg: sessao.activeOrg }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/lib/i18n/IdiomaProvider", () => ({ useIdioma: () => "pt-BR" }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...p}>
      {children}
    </a>
  ),
}));

const hoje = new Date().toISOString().slice(0, 10);

/** `/app/inbox` o viewer alcança; `/app/agenda/avisos` pede admin. */
const ARQUIVO: ArquivoDeNovidades = {
  formato: 1,
  releases: [
    {
      versao: "1.5.0",
      data: hoje,
      itens: [
        { texto: "Agora dá para filtrar as conversas por etiqueta", tela: "/app/inbox" },
        { texto: "O aviso de agendamento chega no WhatsApp", tela: "/app/agenda/avisos" },
      ],
    },
  ],
};

function montar(props: Partial<React.ComponentProps<typeof NovidadesModal>> = {}) {
  return render(
    <NovidadesModal
      arquivo={ARQUIVO}
      versaoInstalada="1.5.0"
      cadastroDeMfaPendente={false}
      {...props}
    />,
  );
}

const CHAVE = chaveDasNovidadesVistas("user-1");

beforeEach(() => {
  window.localStorage.clear();
  sessao.user = { id: "user-1", is_platform_admin: false, support: null };
  sessao.activeOrg = { orgId: "org-1", name: "Loja", role: "viewer" };
});
// Diálogos postiços ficam no `body`: se um caso falhar antes de removê-los, o
// seguinte os veria como diálogo aberto e falharia por tabela.
const postiços: HTMLElement[] = [];
function dialogoPostico(role: "dialog" | "alertdialog"): HTMLElement {
  const el = document.createElement("div");
  el.setAttribute("role", role);
  el.setAttribute("data-state", "open");
  document.body.appendChild(el);
  postiços.push(el);
  return el;
}
afterEach(() => {
  cleanup();
  for (const el of postiços.splice(0)) el.remove();
});

describe("o modal de novidades", () => {
  it("abre com os itens e um link para cada tela, no rótulo do menu", () => {
    sessao.activeOrg.role = "admin";
    montar();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText("Agora dá para filtrar as conversas por etiqueta")).toBeTruthy();
    expect(screen.getByText("Abrir Inbox").closest("a")?.getAttribute("href")).toBe("/app/inbox");
    expect(screen.getByText("Abrir Aviso de agendamento").closest("a")?.getAttribute("href")).toBe(
      "/app/agenda/avisos",
    );
  });

  it("quem é viewer não vê o item da tela que só o admin alcança", () => {
    montar();
    expect(screen.getByText("Agora dá para filtrar as conversas por etiqueta")).toBeTruthy();
    expect(screen.queryByText("O aviso de agendamento chega no WhatsApp")).toBeNull();
  });

  it("grava o 'já vi' ao ABRIR, sem esperar o clique, e não reabre na recarga", () => {
    const primeira = montar();
    expect(screen.getByRole("dialog")).toBeTruthy();
    // Nenhum clique: a pessoa seguiu por um link, ou recarregou a página.
    expect(window.localStorage.getItem(CHAVE)).toBe("1.5.0");
    primeira.unmount();

    montar();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("'Entendi' fecha o modal", () => {
    montar();
    fireEvent.click(screen.getByRole("button", { name: "Entendi" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("o 'já vi' é de cada pessoa: outra conta no mesmo navegador ainda vê", () => {
    window.localStorage.setItem(chaveDasNovidadesVistas("outra-pessoa"), "1.5.0");
    montar();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("versão já vista: não abre", () => {
    window.localStorage.setItem(CHAVE, "1.5.0");
    montar();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("versão que não é número (imagem de desenvolvimento): não abre nem grava", () => {
    montar({ versaoInstalada: "dev" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
  });

  it("sessão de suporte (impersonação): não abre nem grava", () => {
    sessao.user = { ...sessao.user, support: { id: "s-1" } };
    montar();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
  });
});

describe("o modal e os outros diálogos", () => {
  it("espera um diálogo aberto e abre quando ele fecha", async () => {
    const outro = dialogoPostico("dialog");

    montar();
    expect(screen.queryByText("Novidades")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();

    await act(async () => {
      outro.setAttribute("data-state", "closed");
      await Promise.resolve();
    });
    expect(screen.getByText("Novidades")).toBeTruthy();
    expect(window.localStorage.getItem(CHAVE)).toBe("1.5.0");
  });

  it("um alertdialog aberto também segura o modal", () => {
    dialogoPostico("alertdialog");
    montar();
    expect(screen.queryByText("Novidades")).toBeNull();
  });
});

describe("o modal e o cadastro obrigatório de MFA", () => {
  it("não abre enquanto o cadastro está pendente", () => {
    montar({ cadastroDeMfaPendente: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
  });

  it("a decisão é travada: o servidor passar a dizer 'cadastrado' no meio do fluxo não abre o modal", () => {
    const { rerender } = montar({ cadastroDeMfaPendente: true });
    rerender(
      <NovidadesModal arquivo={ARQUIVO} versaoInstalada="1.5.0" cadastroDeMfaPendente={false} />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();
  });

  it("quem já tinha o MFA cadastrado vê o modal normalmente", () => {
    montar({ cadastroDeMfaPendente: false });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});
