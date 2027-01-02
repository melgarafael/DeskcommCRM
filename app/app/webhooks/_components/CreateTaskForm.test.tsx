/**
 * A opção `anexar_a_pendente` da ação «Criar tarefa» tem superfície: a chave
 * aparece na tela, desligada por padrão, e ligar/desligar chega à config da
 * regra sem perder o título, o prazo, o responsável e a prioridade.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { ActionConfigForm, acaoNovaParaOGatilho, defaultActionConfig } from "./ActionConfigForm";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(async () => ({ data: [] })) },
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ activeOrg: { modulos_ligados: [] } }),
}));

const CONFIG = {
  titulo: "Ligar",
  vence_em_dias: 1,
  atribuir_a: "dono_do_lead" as const,
  prioridade: "medium",
};

type Config = Omit<typeof CONFIG, "atribuir_a"> & {
  atribuir_a: "dono_do_lead" | "dono_da_carteira";
  anexar_a_pendente?: boolean;
};

function montar(config: Config = CONFIG, triggerEvent?: string) {
  const onChange = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ActionConfigForm action={{ type: "create_task", config }} onChange={onChange} triggerEvent={triggerEvent} />
    </QueryClientProvider>,
  );
  return onChange;
}

describe("ação «Criar tarefa» — anexar à pendente do mesmo negócio", () => {
  it("⭐ desligada por padrão; ligar grava anexar_a_pendente e mantém o resto da config", () => {
    const onChange = montar();
    expect(screen.getByText("Anexar à tarefa pendente do mesmo negócio")).toBeInTheDocument();
    const chave = screen.getByRole("switch");
    expect(chave).toHaveAttribute("aria-checked", "false");

    fireEvent.click(chave);
    expect(onChange).toHaveBeenLastCalledWith({
      type: "create_task",
      config: { ...CONFIG, anexar_a_pendente: true },
    });
  });

  it("desligar tira a chave da config, em vez de gravar false", () => {
    const onChange = montar({ ...CONFIG, anexar_a_pendente: true });
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true");

    fireEvent.click(screen.getByRole("switch"));
    expect(onChange).toHaveBeenLastCalledWith({
      type: "create_task",
      config: { ...CONFIG, anexar_a_pendente: undefined },
    });
  });
});

describe("ação «Criar tarefa» — responsável em gatilho sem negócio (#7581)", () => {
  beforeAll(() => {
    const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
    proto.hasPointerCapture ??= () => false;
    proto.releasePointerCapture ??= () => undefined;
    proto.scrollIntoView ??= () => undefined;
  });
  const LIGACAO = "voice_call.outbound_unanswered";

  /** As opções de "Atribuir a": o segundo seletor do formulário, depois da prioridade. */
  function opcoesDoResponsavel() {
    fireEvent.keyDown(screen.getAllByRole("combobox")[1]!, { key: "Enter" });
    return screen.getAllByRole("option").map((o) => o.textContent);
  }

  it("a ação nova já nasce com o dono da carteira; em gatilho de negócio, com o dono do negócio", () => {
    const nova = defaultActionConfig("create_task");
    expect(acaoNovaParaOGatilho(nova, LIGACAO).config).toMatchObject({ atribuir_a: "dono_da_carteira" });
    expect(acaoNovaParaOGatilho(nova, "lead.created")).toBe(nova);
    expect(acaoNovaParaOGatilho(nova, "message.received")).toBe(nova);
  });

  it("uma pessoa já escolhida não é trocada", () => {
    const acao = { type: "create_task", config: { ...CONFIG, atribuir_a: { usuario_id: "u-1" } } };
    expect(acaoNovaParaOGatilho(acao, LIGACAO)).toBe(acao);
  });

  it("não oferece «Dono do negócio»", () => {
    montar({ ...CONFIG, atribuir_a: "dono_da_carteira" }, LIGACAO);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(opcoesDoResponsavel()).toEqual(["Dono da carteira do contato"]);
  });

  it("regra salva com «Dono do negócio» continua como está, com o aviso do que trocar", () => {
    const onChange = montar(CONFIG, LIGACAO);
    expect(screen.getByRole("alert")).toHaveTextContent("Este gatilho não traz um negócio");
    expect(onChange).not.toHaveBeenCalled();
    expect(opcoesDoResponsavel()).toContain("Dono do negócio");
  });

  it("gatilho de negócio segue oferecendo «Dono do negócio», sem aviso", () => {
    montar(CONFIG, "lead.created");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(opcoesDoResponsavel()).toContain("Dono do negócio");
  });
});
