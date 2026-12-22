/**
 * A TELA NÃO ACUSA "FORA DO SEU ACESSO" ANTES DE PERGUNTAR (#5886).
 *
 * O hook roda quando a Inbox já concluiu que não abre a conversa do link. Ele
 * pergunta à ação do servidor se a conversa é de outra empresa da pessoa:
 *
 *   - `trocou: true`  → a empresa ativa já é a certa e a tela RECARREGA no link;
 *   - `trocou: false` → nenhuma recarga, e a mensagem de acesso aparece: é a
 *     verdade para quem não é membro (ou para a troca que o servidor recusou).
 *
 * O `true` que o hook devolve é o "ainda verificando": enquanto ele durar, a
 * Inbox mostra o "Verificando o acesso à conversa…" que ela já usa, em vez de
 * um erro que pode estar errado.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ trocar: vi.fn(), irParaAConversa: vi.fn() }));

vi.mock("@/app/actions/inbox/trocarDeOrganizacaoParaAConversa", () => ({
  trocarDeOrganizacaoParaAConversa: h.trocar,
}));
// A navegação é um módulo próprio justamente para ser este dublê: navegar de
// verdade no jsdom não acontece, e o que importa é SE e PARA ONDE se navega.
vi.mock("@/lib/inbox/ir-para-a-conversa", () => ({ irParaAConversa: h.irParaAConversa }));

import { PRAZO_DA_TROCA_PELO_LINK_MS, useTrocaDeOrganizacaoDaConversa } from "@/hooks/inbox/useTrocaDeOrganizacaoDaConversa";
import { __zerarTrocasParaTeste, abrirTroca, trocaDeOrganizacaoEmCurso } from "@/lib/realtime/troca-de-organizacao";

const CONVERSA = "c5886000-0000-4000-8000-000000000001";
const OUTRA = "c5886000-0000-4000-8000-000000000002";

beforeEach(() => {
  vi.clearAllMocks();
  __zerarTrocasParaTeste();
});

describe("useTrocaDeOrganizacaoDaConversa", () => {
  it("membro da outra empresa: recarrega no MESMO link, já com a empresa trocada", async () => {
    h.trocar.mockResolvedValue({ trocou: true, motivo: "trocou" });

    const { result } = renderHook(() => useTrocaDeOrganizacaoDaConversa(CONVERSA));

    // Enquanto a resposta não chega, a tela não pode acusar erro.
    expect(result.current).toBe(true);
    await waitFor(() => expect(h.irParaAConversa).toHaveBeenCalledWith(CONVERSA));
    expect(h.trocar).toHaveBeenCalledWith(CONVERSA);
    expect(result.current).toBe(true);
  });

  it("quem NÃO é membro: a mensagem de acesso fica e nada recarrega", async () => {
    h.trocar.mockResolvedValue({ trocou: false, motivo: "fora_do_acesso" });

    const { result } = renderHook(() => useTrocaDeOrganizacaoDaConversa(CONVERSA));

    await waitFor(() => expect(result.current).toBe(false));
    expect(h.irParaAConversa).not.toHaveBeenCalled();
  });

  it("servidor fora: também cai na mensagem de acesso, nunca em 'verificando' para sempre", async () => {
    h.trocar.mockRejectedValue(new Error("rede"));

    const { result } = renderHook(() => useTrocaDeOrganizacaoDaConversa(CONVERSA));

    await waitFor(() => expect(result.current).toBe(false));
    expect(h.irParaAConversa).not.toHaveBeenCalled();
  });

  it("uma pergunta por conversa: re-render com o mesmo id não repete a chamada", async () => {
    h.trocar.mockResolvedValue({ trocou: false, motivo: "ja_e_a_organizacao_ativa" });

    const { result, rerender } = renderHook(
      ({ id }: { id: string | null }) => useTrocaDeOrganizacaoDaConversa(id),
      { initialProps: { id: CONVERSA } },
    );

    await waitFor(() => expect(result.current).toBe(false));
    rerender({ id: CONVERSA });
    act(() => undefined);
    expect(h.trocar).toHaveBeenCalledTimes(1);
  });

  it("conversa nova depois de uma recusa volta a perguntar", async () => {
    h.trocar
      .mockResolvedValueOnce({ trocou: false, motivo: "fora_do_acesso" })
      .mockResolvedValueOnce({ trocou: true, motivo: "trocou" });

    const { rerender } = renderHook(
      ({ id }: { id: string | null }) => useTrocaDeOrganizacaoDaConversa(id),
      { initialProps: { id: CONVERSA } },
    );
    await waitFor(() => expect(h.trocar).toHaveBeenCalledWith(CONVERSA));
    rerender({ id: OUTRA });
    await waitFor(() => expect(h.irParaAConversa).toHaveBeenCalledWith(OUTRA));
    expect(h.trocar).toHaveBeenCalledTimes(2);
  });

  /**
   * O caminho REAL da Inbox: o id chega nulo na montagem (`selectionNotFound`
   * ainda falso), vira o id quando a busca responde 404, some com a action em
   * voo (a busca refaz, ex.: evento de participação do próprio usuário) e
   * volta. A resposta que chega nesse meio-tempo não pode ser descartada: o
   * `tentadas` já impede a segunda pergunta, então descartá-la deixava a tela
   * presa em "Verificando…".
   */
  function idQueSomeEVoltaComAActionEmVoo() {
    let responder!: (r: { trocou: boolean; motivo: string }) => void;
    h.trocar.mockReturnValue(new Promise((r) => (responder = r)));
    const hook = renderHook(
      ({ id }: { id: string | null }) => useTrocaDeOrganizacaoDaConversa(id),
      { initialProps: { id: null as string | null } },
    );
    expect(h.trocar).not.toHaveBeenCalled();
    hook.rerender({ id: CONVERSA });
    expect(h.trocar).toHaveBeenCalledWith(CONVERSA);
    hook.rerender({ id: null });
    hook.rerender({ id: CONVERSA });
    expect(h.trocar).toHaveBeenCalledTimes(1);
    return { ...hook, responder };
  }

  it("id que some e volta com a action em voo: membro ainda navega para a conversa", async () => {
    const { result, responder } = idQueSomeEVoltaComAActionEmVoo();
    expect(result.current).toBe(true);

    await act(async () => responder({ trocou: true, motivo: "trocou" }));

    expect(h.irParaAConversa).toHaveBeenCalledWith(CONVERSA);
  });

  it("id que some e volta com a action em voo: recusa não deixa a tela presa em 'verificando'", async () => {
    const { result, responder } = idQueSomeEVoltaComAActionEmVoo();

    await act(async () => responder({ trocou: false, motivo: "fora_do_acesso" }));

    expect(result.current).toBe(false);
    expect(h.irParaAConversa).not.toHaveBeenCalled();
  });

  it("sem conversa selecionada não pergunta nada", () => {
    const { result } = renderHook(() => useTrocaDeOrganizacaoDaConversa(null));
    expect(result.current).toBe(false);
    expect(h.trocar).not.toHaveBeenCalled();
  });
});

/**
 * O cookie novo chega na resposta da action, e o documento velho segue vivo até
 * o `location.replace`. Sem calar os canais, evento da empresa anterior era
 * buscado com o cookie novo (404) — o mesmo defeito do seletor (#6889).
 */
describe("a troca pelo link cala os canais da empresa anterior", () => {
  it("cala antes da resposta da action e continua calado até a navegação", async () => {
    let responder!: (r: { trocou: boolean; motivo: string }) => void;
    h.trocar.mockReturnValue(new Promise((r) => { responder = r; }));

    renderHook(() => useTrocaDeOrganizacaoDaConversa(CONVERSA));
    expect(trocaDeOrganizacaoEmCurso(), "action em voo com os canais ouvindo").toBe(true);

    await act(async () => responder({ trocou: true, motivo: "trocou" }));
    expect(h.irParaAConversa).toHaveBeenCalledWith(CONVERSA);
    expect(trocaDeOrganizacaoEmCurso(), "documento velho voltou a ouvir").toBe(true);
  });

  it("recusa e falha devolvem os canais", async () => {
    h.trocar.mockResolvedValueOnce({ trocou: false, motivo: "fora_do_acesso" });
    const recusa = renderHook(() => useTrocaDeOrganizacaoDaConversa(CONVERSA));
    await waitFor(() => expect(recusa.result.current).toBe(false));
    expect(trocaDeOrganizacaoEmCurso()).toBe(false);

    h.trocar.mockRejectedValueOnce(new Error("rede"));
    const falha = renderHook(() => useTrocaDeOrganizacaoDaConversa(OUTRA));
    await waitFor(() => expect(falha.result.current).toBe(false));
    expect(trocaDeOrganizacaoEmCurso()).toBe(false);
  });
});

describe("a troca pelo link não segura os canais para sempre", () => {
  it("action presa: no prazo os canais voltam e a tela mostra o desfecho da falha", async () => {
    vi.useFakeTimers();
    try {
      h.trocar.mockReturnValue(new Promise(() => {}));
      const { result } = renderHook(() => useTrocaDeOrganizacaoDaConversa(CONVERSA));
      expect(trocaDeOrganizacaoEmCurso()).toBe(true);

      await act(async () => { await vi.advanceTimersByTimeAsync(PRAZO_DA_TROCA_PELO_LINK_MS - 1); });
      expect(trocaDeOrganizacaoEmCurso(), "devolveu antes do prazo").toBe(true);
      expect(result.current).toBe(true);

      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(trocaDeOrganizacaoEmCurso(), "canais calados depois do prazo").toBe(false);
      expect(result.current, "tela presa em verificando").toBe(false);
      expect(h.irParaAConversa).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("action que troca DEPOIS do prazo: cala de novo e navega, porque o cookie mudou", async () => {
    vi.useFakeTimers();
    try {
      let responder!: (r: { trocou: boolean; motivo: string }) => void;
      h.trocar.mockReturnValue(new Promise((r) => { responder = r; }));
      renderHook(() => useTrocaDeOrganizacaoDaConversa(CONVERSA));
      await act(async () => { await vi.advanceTimersByTimeAsync(PRAZO_DA_TROCA_PELO_LINK_MS); });
      expect(trocaDeOrganizacaoEmCurso()).toBe(false);

      await act(async () => responder({ trocou: true, motivo: "trocou" }));
      expect(trocaDeOrganizacaoEmCurso()).toBe(true);
      expect(h.irParaAConversa).toHaveBeenCalledWith(CONVERSA);
    } finally {
      vi.useRealTimers();
    }
  });

  it("recusa do link com o seletor trocando não reabre os canais", async () => {
    const fecharSeletor = abrirTroca();
    h.trocar.mockResolvedValueOnce({ trocou: false, motivo: "fora_do_acesso" });
    const { result } = renderHook(() => useTrocaDeOrganizacaoDaConversa(CONVERSA));
    await waitFor(() => expect(result.current).toBe(false));
    expect(trocaDeOrganizacaoEmCurso(), "a recusa do link reabriu com o seletor em voo").toBe(true);
    fecharSeletor();
    expect(trocaDeOrganizacaoEmCurso()).toBe(false);
  });
});
