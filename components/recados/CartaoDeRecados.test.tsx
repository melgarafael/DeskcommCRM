// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NavHub } from "@/components/shell/NavHub";

import { CartaoDeRecados } from "./CartaoDeRecados";

const servidor = vi.hoisted(() => ({ contexto: vi.fn() }));

vi.mock("@/lib/recados/painel", () => ({ lerContextoDosRecados: servidor.contexto }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...resto }: { href: string; children: ReactNode }) => (
    <a href={href} {...resto}>
      {children}
    </a>
  ),
}));

const contexto = (aviso: boolean, oportunidade: boolean, travadaGeral = false) => ({
  aviso,
  oportunidade,
  preferencias: {
    geral: aviso || oportunidade,
    avisos: aviso,
    oportunidades: oportunidade,
    travadas: { geral: travadaGeral, avisos: false, oportunidades: false },
  },
});

/** Só a chave dos avisos travada no `.env`; a de oportunidades segue ligada. */
const soAvisosTravados = (marcaPropria: boolean) => ({
  aviso: false,
  oportunidade: !marcaPropria,
  marcaPropria,
  preferencias: {
    geral: true,
    avisos: false,
    oportunidades: true,
    travadas: { geral: false, avisos: true, oportunidades: false },
  },
});

afterEach(cleanup);

describe("o cartão Recados do hub de Configurações", () => {
  it.each([
    [contexto(true, true), "Ligado"],
    [contexto(true, false), "Só avisos"],
    [contexto(false, true), "Só oportunidades"],
    // Desligado continua sendo porta: é por aqui que se religa.
    [contexto(false, false), "Desligado"],
    [contexto(false, false, true), "Desligado no servidor"],
    // Com marca própria a chave dos avisos é a única que existe: travada, é o servidor que desligou.
    [soAvisosTravados(true), "Desligado no servidor"],
    [soAvisosTravados(false), "Só oportunidades"],
    ["erro", "Desligado"],
  ])("o selo diz o estado (%#)", async (ctx, selo) => {
    servidor.contexto.mockResolvedValue(ctx);
    render(await CartaoDeRecados({ idioma: "pt-BR" }));
    const cartao = screen.getByRole("link", { name: /Recados/ });
    expect(cartao).toHaveAttribute("href", "/app/settings/recados");
    expect(within(cartao).getByText(selo, { exact: true })).toBeInTheDocument();
  });

  const hub = (role: "admin" | null, comCartao: boolean) => (
    <NavHub
      group="organizacao"
      isPlatformAdmin
      role={role}
      modulosLigados={[]}
      capacidadesLigadas={[]}
      title="Configurações"
      subtitle=""
      cartaoExtra={comCartao ? { section: "Sua conta", node: <a href="/app/settings/recados">Recados</a> } : undefined}
    />
  );

  it("entra na seção \"Sua conta\" do hub, junto dos cartões do catálogo", () => {
    render(hub("admin", true));
    const secao = screen.getByRole("heading", { level: 2, name: "Sua conta" }).closest("section");
    expect(secao).not.toBeNull();
    expect(within(secao!).getByRole("link", { name: "Recados" })).toBeInTheDocument();
    expect(within(secao!).getAllByRole("link").length).toBeGreaterThan(1);
  });

  it("sem o cartão (quem não vê recados), o hub fica como era", () => {
    render(hub("admin", false));
    expect(screen.queryByRole("link", { name: "Recados" })).toBeNull();
  });
});
