import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ consulta: vi.fn(), definir: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (value: string) => value }));
vi.mock("@/hooks/ai/useAvisoDeCaso", () => ({ useAvisoDeCaso: h.consulta }));
vi.mock("@/app/actions/settings/definirAvisoDeLogin", () => ({ definirAvisoDeLogin: h.definir }));

import { AvisoDeLogin } from "./AvisoDeLogin";

const FRASE = /Nenhum aviso de login sai enquanto/;
const comConfig = (config: { ligado: boolean; channel_session_id: string | null } | null) =>
  h.consulta.mockReturnValue({ data: { config } });

beforeEach(() => {
  vi.clearAllMocks();
  h.definir.mockResolvedValue({ ok: true });
});

describe("a opção dos avisos de login com o interruptor principal", () => {
  it.each([
    ["desligado", { ligado: false, channel_session_id: "c1" }],
    ["sem conexão", { ligado: true, channel_session_id: null }],
    ["nunca configurado", null],
  ])("%s: diz que nada sai", (_n, config) => {
    comConfig(config);
    render(<AvisoDeLogin ligada />);
    expect(screen.getByRole("switch")).toBeChecked();
    expect(screen.getByText(FRASE)).toBeInTheDocument();
  });

  it("ligado: não mostra a frase", () => {
    comConfig({ ligado: true, channel_session_id: "c1" });
    render(<AvisoDeLogin ligada />);
    expect(screen.queryByText(FRASE)).toBeNull();
  });

  it("sem saber o estado, não afirma nada", () => {
    h.consulta.mockReturnValue({ data: undefined });
    render(<AvisoDeLogin ligada />);
    expect(screen.queryByText(FRASE)).toBeNull();
  });

  it("a frase aparece ao ligar a opção", async () => {
    comConfig({ ligado: false, channel_session_id: "c1" });
    render(<AvisoDeLogin ligada={false} />);
    expect(screen.queryByText(FRASE)).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("switch"));
    });
    expect(screen.getByText(FRASE)).toBeInTheDocument();
  });
});
