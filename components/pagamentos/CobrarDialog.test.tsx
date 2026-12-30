// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: h.get, post: h.post } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";

import { ApiError } from "@/lib/api/types";
import { FRASES_DE_FALHA } from "@/lib/channels/frases-de-falha";

import { CobrarDialog } from "./CobrarDialog";

const PREPARO = { conectada: true, teste: false, minimo_cents: 500, hoje: "2026-12-29", impedimento: null, cobravel: true, negocios: [{ id: "n1", titulo: "Consulta" }] };
const abrir = async (over: object = {}) => {
  h.get.mockResolvedValue({ data: { ...PREPARO, ...over } });
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CobrarDialog conversationId="conv-1" onClose={onClose} />
    </QueryClientProvider>,
  );
  await screen.findByLabelText("Valor");
  fireEvent.change(screen.getByLabelText("Valor"), { target: { value: "150,00" } });
  fireEvent.change(screen.getByLabelText("Descrição"), { target: { value: "Consulta" } });
  return onClose;
};
const pedido = (n: number) => h.post.mock.calls[n] as [string, Record<string, unknown>, { idempotencyKey: string }];

beforeEach(() => void vi.resetAllMocks());
afterEach(cleanup);

it("cobra uma vez mesmo com dois cliques, e o único negócio vai junto", async () => {
  const onClose = await abrir();
  h.post.mockResolvedValue({ data: { cobranca: { status: "pendente" }, entrega: { enviada: true } } });
  const botao = screen.getByRole("button", { name: "Criar e enviar" });
  fireEvent.click(botao);
  fireEvent.click(botao);
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(h.post).toHaveBeenCalledTimes(1);
  expect(pedido(0)[1]).toEqual({ valor_cents: 15_000, descricao: "Consulta", vence_em: "2026-12-29", vence_sozinha: false, lead_id: "n1", ao_pagar: "ganhar_negocio", enviar: true });
});

it("envio sem confirmação: avisa que pode ter chegado, e não que não saiu", async () => {
  const onClose = await abrir();
  h.post.mockResolvedValue({ data: { cobranca: { status: "pendente" }, entrega: { enviada: false, motivo: null, incerta: true } } });
  fireEvent.click(screen.getByRole("button", { name: "Criar e enviar" }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(vi.mocked(toast.warning).mock.calls).toEqual([[FRASES_DE_FALHA.envio_incerto]]);
});

it("rede caiu: a tentativa seguinte leva a MESMA chave; recusa definitiva pede chave nova e o CPF", async () => {
  await abrir();
  h.post.mockRejectedValueOnce(new ApiError(503, "service_unavailable", undefined, "r", "caiu", true));
  h.post.mockRejectedValueOnce(new ApiError(422, "cobranca_recusada", { motivo: "falta_documento" }, "r", "Informe o CPF"));
  h.post.mockResolvedValue({ data: { cobranca: { status: "criando" }, entrega: null } });
  const clicar = async (n: number) => {
    await waitFor(() => expect((screen.getByRole("button", { name: "Criar e enviar" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Criar e enviar" }));
    await waitFor(() => expect(h.post).toHaveBeenCalledTimes(n));
  };
  await clicar(1);
  await clicar(2);
  expect(pedido(1)[2].idempotencyKey).toBe(pedido(0)[2].idempotencyKey);
  fireEvent.change(await screen.findByLabelText("CPF ou CNPJ de quem vai pagar"), { target: { value: "249.715.637-92" } });
  await clicar(3);
  expect(pedido(2)[2].idempotencyKey).not.toBe(pedido(1)[2].idempotencyKey);
  expect(pedido(2)[1].documento).toBe("249.715.637-92");
  // Ainda criando: não sobra botão para criar outra.
  await screen.findByRole("status");
  expect(screen.queryByRole("button", { name: /Criar/ })).toBeNull();
});

it("canal que não envia: diz o motivo antes e cria sem enviar; conta de teste não fecha negócio", async () => {
  await abrir({ teste: true, impedimento: { motivo: "janela_fechada", mensagem: "Janela fechada." } });
  expect(screen.getByText(/Janela fechada\./)).toBeTruthy();
  h.post.mockResolvedValue({ data: { cobranca: { status: "pendente" }, entrega: null } });
  fireEvent.click(screen.getByRole("button", { name: "Criar sem enviar" }));
  await waitFor(() => expect(h.post).toHaveBeenCalled());
  expect(pedido(0)[1]).toMatchObject({ enviar: false, ao_pagar: "so_registrar" });
});

it("dois negócios abertos: nenhum é adivinhado", async () => {
  await abrir({ negocios: [{ id: "n1", titulo: "A" }, { id: "n2", titulo: "B" }] });
  h.post.mockResolvedValue({ data: { cobranca: { status: "pendente" }, entrega: { enviada: true } } });
  expect(screen.queryByLabelText("Quando pagar")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Criar e enviar" }));
  await waitFor(() => expect(h.post).toHaveBeenCalled());
  expect(pedido(0)[1]).toMatchObject({ lead_id: null, ao_pagar: "so_registrar" });
});

it("Pix da empresa: sem conta é o único jeito; com conta a pessoa escolhe, e nada de mínimo nem de encerrar sozinha", async () => {
  await abrir({ conectada: false, pix_da_empresa: true, minimo_cents: 0 });
  expect(screen.getByText(/^Confirmação manual:/)).toBeTruthy();
  expect(screen.queryByLabelText("Como receber")).toBeNull();
  cleanup();

  await abrir({ pix_da_empresa: true, teste: true, minimo_cents: 50_000 });
  fireEvent.change(screen.getByLabelText("Como receber"), { target: { value: "chave" } });
  expect(screen.queryByText(/^Conta de teste/)).toBeNull();
  expect(screen.queryByLabelText("Encerrar sozinha se não for paga até esse dia")).toBeNull();
  h.post.mockResolvedValue({ data: { cobranca: { status: "pendente" }, entrega: { enviada: true } } });
  fireEvent.click(screen.getByRole("button", { name: "Criar e enviar" }));
  await waitFor(() => expect(h.post).toHaveBeenCalled());
  expect(pedido(0)[1]).toMatchObject({ via: "pix_da_empresa" });
  expect(pedido(0)[1]).not.toHaveProperty("vence_sozinha");
});
