import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AtendimentoForm, type AtendimentoConfig } from "./_form";
import {
  PRAZO_MAX_MINUTOS,
  PRAZO_MAX_MINUTOS_DEVOLUCAO,
} from "@/lib/escalacao/devolucao-automatica";

/**
 * A DEVOLUÇÃO AUTOMÁTICA TEM SUPERFÍCIE — e a superfície manda o que diz.
 *
 * O knob `handoff_return_after_minutes` nasceu com tela (invariante "toda
 * configuração tem superfície"). O que se prova aqui: desligado, o corpo do
 * PATCH leva `null` (a IA-06 de sempre); ligado, leva os minutos digitados — e
 * o campo de minutos só aparece quando está ligado.
 */

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const fetcher = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetcher);
  fetcher.mockReset();
  fetcher.mockResolvedValue({ ok: true, json: async () => ({ data: {} }) });
});

const inicial: AtendimentoConfig = {
  mode: "manual",
  max_retries: 5,
  backoff_seconds: 60,
  visibility_mode: "all",
  esconder_contatos_de_outros_vendedores: false,
  handoff_return_after_minutes: null,
  conversation_stays_with_attendant: false,
  claim_fills_empty_carteira: false,
  // #3937 — o padrão do produto é DESLIGADO: o fornecedor fica fora do rodízio.
  distribuir_contato_fornecedor: false,
  manual_reply_silence_minutes: null,
  destino_do_handoff: null,
};

function corpoDoPatch(): Record<string, unknown> {
  const chamada = fetcher.mock.calls[0];
  expect(chamada, "o PATCH não saiu").toBeDefined();
  return JSON.parse((chamada![1] as { body: string }).body) as Record<string, unknown>;
}

describe("Distribuição de atendimento — devolver ao agente sozinho", () => {
  it("desligado por padrão: sem campo de minutos, e o corpo salvo leva null", async () => {
    render(<AtendimentoForm initial={{ ...inicial, mode: "round_robin" }} />);
    expect(screen.getByTestId("devolver-sozinho")).not.toBeChecked();
    expect(screen.queryByLabelText("Minutos sem resposta da equipe")).not.toBeInTheDocument();

    // Mexe em outra coisa só para o Salvar destravar.
    fireEvent.click(screen.getByTestId("opcao-modo-manual"));
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(corpoDoPatch()).toMatchObject({ mode: "manual", handoff_return_after_minutes: null });
  });

  it("ligar sugere 60 min, aceita outro valor e o corpo salvo leva os minutos", async () => {
    render(<AtendimentoForm initial={inicial} />);
    fireEvent.click(screen.getByTestId("devolver-sozinho"));

    const minutos = screen.getByLabelText("Minutos sem resposta da equipe");
    expect(minutos).toHaveValue(60);
    fireEvent.change(minutos, { target: { value: "45" } });

    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(corpoDoPatch()).toMatchObject({ handoff_return_after_minutes: 45 });
  });

  it("desligar de novo volta a null — não guarda o número escondido", async () => {
    render(<AtendimentoForm initial={{ ...inicial, handoff_return_after_minutes: 90 }} />);
    expect(screen.getByLabelText("Minutos sem resposta da equipe")).toHaveValue(90);
    fireEvent.click(screen.getByTestId("devolver-sozinho"));
    expect(screen.queryByLabelText("Minutos sem resposta da equipe")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(corpoDoPatch()).toMatchObject({ handoff_return_after_minutes: null });
  });

  /**
   * PRAZO LIVRE (#3313, item 3): o teto de 24 h caiu para ESTE campo.
   *
   * O defeito era o campo RECUSAR (e o cron descartar em silêncio) o prazo de
   * uma cotação com fornecedor: 5.000 minutos são três dias e meio, e a agência
   * de viagens da issue precisava exatamente disso. O teto do silêncio depois de
   * resposta pelo celular continua de 24 h — os dois campos deixaram de
   * compartilhar a mesma constante.
   *
   * ─── SABOTAGEM ────────────────────────────────────────────────────────────
   *   - voltar `max={PRAZO_MAX_MINUTOS}`: o primeiro caso acusa (o corpo salvo
   *     sairia truncado pelo navegador, e o campo anunciaria 24 h).
   */
  it("aceita 5.000 minutos: salva 5.000 no corpo e o campo anuncia o teto de 30 dias", async () => {
    render(<AtendimentoForm initial={inicial} />);
    fireEvent.click(screen.getByTestId("devolver-sozinho"));

    const minutos = screen.getByLabelText("Minutos sem resposta da equipe");
    expect(minutos).toHaveAttribute("max", String(PRAZO_MAX_MINUTOS_DEVOLUCAO));
    fireEvent.change(minutos, { target: { value: "5000" } });

    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(corpoDoPatch()).toMatchObject({ handoff_return_after_minutes: 5000 });
  });

  it("empresa com 5.000 minutos salvos vê 5.000 no campo ao recarregar", () => {
    render(<AtendimentoForm initial={{ ...inicial, handoff_return_after_minutes: 5000 }} />);
    expect(screen.getByLabelText("Minutos sem resposta da equipe")).toHaveValue(5000);
  });

  it("controle do outro knob: o silêncio do celular continua com teto de 24 h", () => {
    render(<AtendimentoForm initial={inicial} />);
    expect(screen.getByLabelText("Minutos de silêncio da IA depois de uma resposta pelo celular")).toHaveAttribute(
      "max",
      String(PRAZO_MAX_MINUTOS),
    );
  });
});

describe("Distribuição de atendimento — a conversa fica com quem atendeu", () => {
  it("desligado por padrão, e salvar outra coisa manda false", async () => {
    render(<AtendimentoForm initial={inicial} />);
    expect(screen.getByTestId("fica-com-quem-atendeu")).not.toBeChecked();
    fireEvent.click(screen.getByTestId("opcao-modo-round_robin"));
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(corpoDoPatch()).toMatchObject({ conversation_stays_with_attendant: false });
  });

  it("ligar manda true", async () => {
    render(<AtendimentoForm initial={inicial} />);
    fireEvent.click(screen.getByTestId("fica-com-quem-atendeu"));
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(corpoDoPatch()).toMatchObject({ conversation_stays_with_attendant: true });
  });

  it("empresa com o ajuste ligado vê a caixa marcada", () => {
    render(<AtendimentoForm initial={{ ...inicial, conversation_stays_with_attendant: true }} />);
    expect(screen.getByTestId("fica-com-quem-atendeu")).toBeChecked();
  });
});

describe("Distribuição de atendimento — silêncio da IA depois de resposta pelo celular (#2005)", () => {
  const ROTULO = "Minutos de silêncio da IA depois de uma resposta pelo celular";

  it("empresa sem ajuste vê o padrão de 60, e salvar outra coisa não grava número nenhum", async () => {
    render(<AtendimentoForm initial={inicial} />);
    expect(screen.getByLabelText(ROTULO)).toHaveValue(60);
    fireEvent.click(screen.getByTestId("opcao-modo-round_robin"));
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(corpoDoPatch()).toMatchObject({ manual_reply_silence_minutes: null });
  });

  it("digitar 15 manda 15 no corpo salvo", async () => {
    render(<AtendimentoForm initial={inicial} />);
    fireEvent.change(screen.getByLabelText(ROTULO), { target: { value: "15" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(corpoDoPatch()).toMatchObject({ manual_reply_silence_minutes: 15 });
  });

  it("empresa com 15 min salvos vê 15 no campo", () => {
    render(<AtendimentoForm initial={{ ...inicial, manual_reply_silence_minutes: 15 }} />);
    expect(screen.getByLabelText(ROTULO)).toHaveValue(15);
  });
});

/**
 * A ENTREGA AO DONO, AO PASSAR PARA HUMANO (#3804 item 3) — a tela que LIGA.
 *
 * A decisão existia no código do handoff e não tinha como ser ligada por quem
 * instala o produto. O que se prova aqui: desligada, o corpo leva `null` (o
 * handoff de hoje, fila da Central); ligada, leva a cadeia na ordem da
 * TENTATIVA (responsável do negócio, depois carteira) e o fallback escolhido —
 * e nada de pessoa fixa escondida.
 */
describe("Distribuição de atendimento — a IA entrega a conversa ao dono (#3804)", () => {
  it("desligado por padrão: sem bloco de destinos, e o corpo leva null", async () => {
    render(<AtendimentoForm initial={{ ...inicial, mode: "round_robin" }} />);
    expect(screen.getByTestId("destino-do-handoff-ligado")).not.toBeChecked();
    expect(screen.queryByTestId("destinos-do-handoff")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("opcao-modo-manual"));
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(corpoDoPatch()).toMatchObject({ destino_do_handoff: null });
  });

  it("ligar manda a cadeia na ordem da tentativa e o rodízio como fallback", async () => {
    render(<AtendimentoForm initial={inicial} />);
    fireEvent.click(screen.getByTestId("destino-do-handoff-ligado"));

    expect(screen.getByTestId("handoff-destino-responsavel_do_negocio")).toBeChecked();
    expect(screen.getByTestId("handoff-destino-dono_da_carteira")).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(corpoDoPatch()).toMatchObject({
      destino_do_handoff: {
        modo: "destino",
        destinos: ["responsavel_do_negocio", "dono_da_carteira"],
        fallback: { modo: "rodizio" },
      },
    });
  });

  it("tirar um destino mantém o outro, na ordem canônica", async () => {
    render(<AtendimentoForm initial={inicial} />);
    fireEvent.click(screen.getByTestId("destino-do-handoff-ligado"));
    fireEvent.click(screen.getByTestId("handoff-destino-responsavel_do_negocio"));

    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(corpoDoPatch()).toMatchObject({
      destino_do_handoff: { modo: "destino", destinos: ["dono_da_carteira"] },
    });
  });

  it("o último destino não pode ser desligado — a configuração não fica sem o que tentar", () => {
    render(
      <AtendimentoForm
        initial={{
          ...inicial,
          destino_do_handoff: {
            modo: "destino",
            destinos: ["dono_da_carteira"],
            fallback: { modo: "rodizio" },
          },
        }}
      />,
    );
    expect(screen.getByTestId("handoff-destino-dono_da_carteira")).toBeDisabled();
  });

  it("escolher a fila da Central grava fallback null e a empresa reabre assim", async () => {
    render(<AtendimentoForm initial={inicial} />);
    fireEvent.click(screen.getByTestId("destino-do-handoff-ligado"));
    fireEvent.change(screen.getByLabelText("Se nenhum destino servir"), {
      target: { value: "fila" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    const salvo = corpoDoPatch().destino_do_handoff as Record<string, unknown>;
    // `null` e não `{ modo: "fixo", user_id: <qualquer> }`: sem dono, a
    // conversa vai para a fila — nunca para uma pessoa escolhida no escuro.
    expect(salvo.fallback).toBeNull();
  });

  it("empresa com a entrega ligada reabre com a caixa marcada e o fallback salvo", () => {
    render(
      <AtendimentoForm
        initial={{
          ...inicial,
          destino_do_handoff: {
            modo: "destino",
            destinos: ["responsavel_do_negocio", "dono_da_carteira"],
            fallback: null,
          },
        }}
      />,
    );
    expect(screen.getByTestId("destino-do-handoff-ligado")).toBeChecked();
    expect(screen.getByLabelText("Se nenhum destino servir")).toHaveValue("fila");
  });
});

describe("O que cada atendente enxerga — o modo do setor é do módulo de setores (#4022)", () => {
  const TITULO = "Os seus e os do seu setor";
  it("módulo desligado: o modo do setor não é oferecido", () => {
    render(<AtendimentoForm initial={inicial} />);
    expect(screen.queryByText(TITULO)).toBeNull();
  });
  it("módulo ligado: o modo do setor aparece", () => {
    render(<AtendimentoForm initial={inicial} setoresLigado />);
    expect(screen.getByText(TITULO)).toBeInTheDocument();
  });
  it("módulo desligado com o modo JÁ gravado: continua visível, para a empresa poder trocar", () => {
    render(<AtendimentoForm initial={{ ...inicial, visibility_mode: "own_and_sector" }} />);
    expect(screen.getByText(TITULO)).toBeInTheDocument();
  });
});

describe("Distribuição de atendimento — assumir preenche a carteira", () => {
  it("desligado por padrão, e salvar outra coisa manda false", async () => {
    render(<AtendimentoForm initial={inicial} />);
    expect(screen.getByTestId("assumir-preenche-carteira-chave")).not.toBeChecked();
    fireEvent.click(screen.getByTestId("opcao-modo-round_robin"));
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(corpoDoPatch()).toMatchObject({ claim_fills_empty_carteira: false });
  });

  it("ligar manda true", async () => {
    render(<AtendimentoForm initial={inicial} />);
    fireEvent.click(screen.getByTestId("assumir-preenche-carteira-chave"));
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(corpoDoPatch()).toMatchObject({ claim_fills_empty_carteira: true });
  });

  it("empresa com o ajuste ligado vê a caixa marcada", () => {
    render(<AtendimentoForm initial={{ ...inicial, claim_fills_empty_carteira: true }} />);
    expect(screen.getByTestId("assumir-preenche-carteira-chave")).toBeChecked();
  });
});

/**
 * O FORNECEDOR NO RODÍZIO (#3937, o RESTO da issue) — a tela que liga.
 *
 * A recusa era incondicional no worker e não havia como pedir o contrário: quem
 * quer distribuir o fornecedor como cliente (a agência que trata operadora como
 * parceira) não tinha caminho no produto. O que se prova aqui: desligada — o
 * padrão —, o corpo salvo leva `false`; ligada, leva `true`; e o texto diz a
 * consequência das duas posições, inclusive que o padrão é não distribuir.
 */
describe("Distribuição de atendimento — conversa de fornecedor no rodízio (#3937)", () => {
  it("desligado por padrão, e salvar outra coisa manda false", async () => {
    render(<AtendimentoForm initial={inicial} />);
    expect(screen.getByTestId("distribuir-contato-fornecedor-chave")).not.toBeChecked();
    fireEvent.click(screen.getByTestId("opcao-modo-round_robin"));
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(corpoDoPatch()).toMatchObject({ distribuir_contato_fornecedor: false });
  });

  it("ligar manda true", async () => {
    render(<AtendimentoForm initial={inicial} />);
    fireEvent.click(screen.getByTestId("distribuir-contato-fornecedor-chave"));
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(corpoDoPatch()).toMatchObject({ distribuir_contato_fornecedor: true });
  });

  it("empresa com o ajuste ligado vê a caixa marcada", () => {
    render(<AtendimentoForm initial={{ ...inicial, distribuir_contato_fornecedor: true }} />);
    expect(screen.getByTestId("distribuir-contato-fornecedor-chave")).toBeChecked();
  });

  it("o texto diz a consequência de ligar E que o padrão é não distribuir", () => {
    render(<AtendimentoForm initial={inicial} />);
    const cartao = screen.getByTestId("distribuir-contato-fornecedor");
    expect(cartao.textContent).toContain("Distribuir conversas de fornecedor entre a equipe");
    expect(cartao.textContent).toContain("O padrão é não distribuir");
  });
});
