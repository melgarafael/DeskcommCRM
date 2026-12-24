/**
 * NOVIDADES E AVISO DE MANUTENÇÃO NUNCA FICAM EMPILHADOS.
 *
 * Integração com o `AtualizacaoAgendadaModal` e o React Query DE VERDADE, os dois
 * irmãos como no layout; só o `apiClient.get` é de mentira, numa promessa que o
 * teste resolve quando quer. O defeito: a tela está livre antes de a resposta de
 * `/api/v1/system/update/notice` chegar, o "Novidades" abria, e o aviso de
 * manutenção abria por cima. E a mesma resposta faz os dois renderizarem no mesmo
 * lote, antes de o portal do aviso existir no DOM.
 *
 * Relógio de verdade: o React Query e o Radix agendam por conta própria, e nada
 * aqui depende do dia (release, onboarding e aviso têm datas fixas).
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AtualizacaoAgendadaModal } from "@/components/app/AtualizacaoAgendadaModal";
import { apiClient } from "@/lib/api/client";
import type { ArquivoDeNovidades } from "@/lib/novidades/tipos";

import {
  __zerarRegistroDasNovidadesParaTeste,
  chaveDasNovidadesVistas,
  NovidadesModal,
} from "./NovidadesModal";

vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn() } }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    user: { id: "user-1", is_platform_admin: false, support: null },
    activeOrg: { orgId: "org-1", name: "Loja", role: "viewer" },
  }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/lib/i18n/IdiomaProvider", () => ({ useIdioma: () => "pt-BR" }));

const ARQUIVO: ArquivoDeNovidades = {
  formato: 1,
  releases: [
    {
      versao: "1.5.0",
      data: "2026-12-20",
      itens: [{ texto: "Agora dá para filtrar as conversas por etiqueta", tela: "/app/inbox" }],
    },
  ],
};
const CHAVE = chaveDasNovidadesVistas("user-1");

/** O maior número de diálogos abertos ao mesmo tempo, anotado a cada mutação. */
let maximoDeAbertos = 0;
let vigia: MutationObserver;
const abertos = () => document.querySelectorAll('[role="dialog"][data-state="open"]').length;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  __zerarRegistroDasNovidadesParaTeste();
  maximoDeAbertos = 0;
  vigia = new MutationObserver(() => {
    maximoDeAbertos = Math.max(maximoDeAbertos, abertos());
  });
  vigia.observe(document.documentElement, { childList: true, attributes: true, subtree: true });
});
afterEach(() => {
  vigia.disconnect();
  cleanup();
  vi.clearAllMocks();
});

/** Tempo para o quadro de animação, o React Query e o portal do Radix. */
const assentar = () => act(() => new Promise<void>((r) => setTimeout(r, 100)));

describe("o modal de novidades e o aviso de atualização agendada", () => {
  it("espera a resposta, dá a vez ao aviso de manutenção e abre quando ele fecha", async () => {
    let responder!: (resposta: unknown) => void;
    vi.mocked(apiClient.get).mockReturnValue(
      new Promise((resolve) => {
        responder = resolve;
      }) as ReturnType<typeof apiClient.get>,
    );
    const cliente = new QueryClient();
    render(
      <QueryClientProvider client={cliente}>
        <AtualizacaoAgendadaModal suporte={false} />
        <NovidadesModal
          arquivo={ARQUIVO}
          versaoInstalada="1.5.0"
          cadastroDeMfaPendente={false}
          empresaConfiguradaEm="2024-03-01T12:00:00Z"
        />
      </QueryClientProvider>,
    );

    await assentar();
    expect(abertos()).toBe(0);
    expect(window.localStorage.getItem(CHAVE)).toBeNull();

    await act(async () => {
      responder({ data: { aviso: { inicio_previsto: "2026-12-21T15:00:00.000Z", fase: "agendada" } } });
    });
    await assentar();
    expect(screen.getByText("Aviso de manutenção")).toBeTruthy();
    expect(screen.queryByText("Novidades")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Entendi" }));
    await waitFor(() => expect(screen.getByText("Novidades")).toBeTruthy());
    expect(screen.queryByText("Aviso de manutenção")).toBeNull();
    expect(window.localStorage.getItem(CHAVE)).toBe("1.5.0");
    expect(maximoDeAbertos).toBe(1);
    // A faixa, o aviso e este modal dividem a mesma consulta: uma ida só.
    expect(apiClient.get).toHaveBeenCalledTimes(1);
    cliente.clear();
  });
});
