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

import { useTrocaDeOrganizacaoDaConversa } from "@/hooks/inbox/useTrocaDeOrganizacaoDaConversa";

const CONVERSA = "c5886000-0000-4000-8000-000000000001";
const OUTRA = "c5886000-0000-4000-8000-000000000002";

beforeEach(() => {
  vi.clearAllMocks();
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

  it("sem conversa selecionada não pergunta nada", () => {
    const { result } = renderHook(() => useTrocaDeOrganizacaoDaConversa(null));
    expect(result.current).toBe(false);
    expect(h.trocar).not.toHaveBeenCalled();
  });
});
