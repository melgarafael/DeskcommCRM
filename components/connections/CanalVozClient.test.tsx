/**
 * #4937 — A TELA DE CONEXÕES DIZ POR QUE O PAREAMENTO DE VOZ NÃO SUBIU.
 *
 * O defeito chegava ao usuário como spinner eterno: "Preparando o código…" sem
 * QR, sem erro e sem fim. Depois do conserto, o motivo é nomeado em dois
 * caminhos, e os dois são medidos aqui:
 *
 *  1. GRAVADO (`channel_sessions.status_reason` → `/voice/sessions/status`):
 *     quem abre a tela depois — ou recarrega — vê o mesmo motivo;
 *  2. AO VIVO (evento `failed` na stream do pareamento): a tela para de girar
 *     no instante em que o serviço encerra o pareamento.
 *
 * E a regra de texto: `client_outdated` e `sem_codigo` NÃO mandam parear de
 * novo — tentar outra vez não conserta versão recusada pelo WhatsApp nem
 * pareamento que morreu antes do primeiro código.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { CanalVozClient } from "./CanalVozClient";

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: h.get, post: h.post } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

/** Stream de pareamento falsa: o teste decide quando o serviço fala. */
class StreamFalsa {
  static ultima: StreamFalsa | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  fechada = false;
  constructor(public readonly url: string) {
    StreamFalsa.ultima = this;
  }
  close() {
    this.fechada = true;
  }
}

const ESTADO_SEM_MOTIVO = {
  configured: true,
  paired: false,
  status: "STARTING",
  jid: null,
  motivo: null,
};

function montar(estado: Record<string, unknown>) {
  h.get.mockImplementation(async (url: string) => {
    if (url.includes("/voice/opt-in")) return { data: { ligada: true } };
    return { data: estado };
  });
  render(<CanalVozClient wacallsConfigured />);
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  StreamFalsa.ultima = null;
  vi.stubGlobal("EventSource", StreamFalsa);
  h.post.mockResolvedValue({ data: {} });
});

it("o motivo gravado aparece e NÃO manda parear de novo", async () => {
  montar({ ...ESTADO_SEM_MOTIVO, status: "FAILED", motivo: "client_outdated" });

  const aviso = await screen.findByRole("status");
  expect(aviso.textContent).toContain("O pareamento da chamada de voz não subiu.");
  expect(aviso.textContent).toContain("O WhatsApp recusou a versão do cliente");
  // A frase que o defeito original produzia ("venceu, clique em parear") seria
  // uma promessa falsa aqui: o código nunca existiu.
  expect(aviso.textContent).not.toContain("venceu");
});

it("a stream que termina sem código mostra o motivo e para o spinner", async () => {
  montar(ESTADO_SEM_MOTIVO);
  await screen.findByRole("button", { name: "Parear chamada de voz" });

  fireEvent.click(screen.getByRole("button", { name: "Parear chamada de voz" }));
  await waitFor(() => expect(StreamFalsa.ultima).not.toBeNull());
  StreamFalsa.ultima!.onopen!();
  StreamFalsa.ultima!.onmessage!({
    data: JSON.stringify({ type: "failed", motivo: "sem_codigo" }),
  });

  const aviso = await screen.findByRole("status");
  expect(aviso.textContent).toContain("encerrou o pareamento antes de gerar o código");
  expect(screen.queryByText("Preparando o código…")).toBeNull();
  // O botão continua na tela (o operador pode precisar tentar de novo), mas a
  // frase não promete que tentar resolve.
  expect(aviso.textContent).not.toContain("Clique em parear");
});

it("motivo de OUTRO desfecho (aparelho desvinculado) não vira aviso de pareamento", async () => {
  montar({ ...ESTADO_SEM_MOTIVO, status: "STOPPED", motivo: "aparelho_desvinculado" });

  await screen.findByRole("button", { name: "Parear chamada de voz" });
  expect(screen.queryByRole("status")).toBeNull();
});
