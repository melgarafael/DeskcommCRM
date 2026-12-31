/**
 * #4364 — o botão "+" escolhe VÁRIOS anexos de uma vez.
 *
 * O arraste já entregava a lista desde a v1.95.0 (`onDrop` →
 * `escolherArquivos(Array.from(files))`), mas o menu "+" parava no primeiro
 * arquivo: `e.target.files?.[0]` e nenhum `multiple` nos dois inputs. Quem não
 * sabia do arraste — e no celular ele não existe — anexava um por um.
 *
 * O que este arquivo segura:
 *   1. os DOIS inputs aceitam vários (`multiple`): são dois gestos diferentes
 *      (fotos/vídeos e documento) com o mesmo defeito, e consertar só um deixa
 *      o outro quebrado sem ninguém notar;
 *   2. a escolha de dois arquivos chega ao `onPick` numa chamada SÓ, na ordem
 *      em que o operador selecionou — um `[0]` esquecido derruba aqui;
 *   3. o caso de UM arquivo continua igual (controle positivo): o conserto não
 *      pode mudar o contrato de quem anexa um só.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { AttachMenu } from "@/components/inbox/composer/AttachMenu";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

const arquivo = (nome: string, tipo = "application/pdf") =>
  new File(["conteudo"], nome, { type: tipo });

/**
 * Os inputs vivem fora do popover, na ordem do componente: primeiro o de
 * fotos/vídeos, depois o de documento. O de documento NÃO tem `accept` desde a
 * #6439 — a seleção é por posição para o caso continuar legível quando a lista
 * de aceite sumir.
 */
const inputDeMidia = (container: HTMLElement) =>
  container.querySelectorAll<HTMLInputElement>('input[type="file"]')[0]!;
const inputDeDocumento = (container: HTMLElement) =>
  container.querySelectorAll<HTMLInputElement>('input[type="file"]')[1]!;

/**
 * Os nomes que o `onPick` recebeu em cada chamada, achatados numa lista por
 * chamada. O `unknown` é de propósito: se o menu voltar a entregar UM arquivo
 * solto no lugar da lista, o caso cai como asserção (`[["contrato.pdf"]]` ×
 * `[["contrato.pdf","proposta.pdf"]]`) em vez de estourar num `TypeError` — o
 * vermelho tem de dizer o que faltou, não que o teste não sabia ler a entrada.
 */
const nomesPorChamada = (calls: unknown[][]) =>
  calls.map(([recebido]) =>
    (Array.isArray(recebido) ? recebido : [recebido])
      .filter((f): f is File => f instanceof File)
      .map((f) => f.name),
  );

describe("o botão + aceita vários anexos (#4364)", () => {
  it("os dois inputs do menu são `multiple`", async () => {
    const { container } = render(<AttachMenu onPick={vi.fn()} />);

    expect(inputDeMidia(container)).toHaveAttribute("multiple");
    expect(inputDeDocumento(container)).toHaveAttribute("multiple");
  });

  it("⭐ dois arquivos escolhidos chegam ao onPick na MESMA chamada", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn<(files: File[]) => void>();
    const { container } = render(<AttachMenu onPick={onPick} />);

    await user.click(screen.getByRole("button", { name: /anexar/i }));
    await user.click(await screen.findByRole("button", { name: "Documento" }));
    fireEvent.change(inputDeDocumento(container), {
      target: { files: [arquivo("contrato.pdf"), arquivo("proposta.pdf")] },
    });

    // Uma chamada com os DOIS na ordem da seleção: o `[0]` de antes devolveria
    // só o contrato, e a proposta sumiria sem aviso.
    expect(nomesPorChamada(onPick.mock.calls)).toEqual([["contrato.pdf", "proposta.pdf"]]);
  });

  it("controle: UM arquivo continua chegando sozinho, numa chamada", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn<(files: File[]) => void>();
    const { container } = render(<AttachMenu onPick={onPick} />);

    await user.click(screen.getByRole("button", { name: /anexar/i }));
    await user.click(await screen.findByRole("button", { name: "Documento" }));
    fireEvent.change(inputDeDocumento(container), {
      target: { files: [arquivo("unico.pdf")] },
    });

    expect(nomesPorChamada(onPick.mock.calls)).toEqual([["unico.pdf"]]);
  });

  it("⭐ o input de Documento aceita qualquer arquivo — foto entra e o onPick avisa que é documento", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn<(files: File[], opcoes?: { comoDocumento?: boolean }) => void>();
    const { container } = render(<AttachMenu onPick={onPick} />);

    // Sem lista de aceite: o seletor do sistema mostra qualquer arquivo, como
    // no WhatsApp. A única recusa (executáveis) fica no servidor.
    expect(inputDeDocumento(container)).not.toHaveAttribute("accept");

    await user.click(screen.getByRole("button", { name: /anexar/i }));
    await user.click(await screen.findByRole("button", { name: "Documento" }));
    fireEvent.change(inputDeDocumento(container), {
      target: { files: [arquivo("foto.jpg", "image/jpeg")] },
    });

    expect(nomesPorChamada(onPick.mock.calls as unknown as unknown[][])).toEqual([["foto.jpg"]]);
    expect(onPick.mock.calls[0]?.[1]).toEqual({ comoDocumento: true });
  });

  it("Fotos e vídeos continua com a lista de imagem/vídeo e NÃO marca o envio como documento", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn<(files: File[], opcoes?: { comoDocumento?: boolean }) => void>();
    const { container } = render(<AttachMenu onPick={onPick} />);

    expect(inputDeMidia(container)).toHaveAttribute("accept", "image/*,video/*");

    await user.click(screen.getByRole("button", { name: /anexar/i }));
    await user.click(await screen.findByRole("button", { name: "Fotos e vídeos" }));
    fireEvent.change(inputDeMidia(container), {
      target: { files: [arquivo("foto.jpg", "image/jpeg")] },
    });

    expect(nomesPorChamada(onPick.mock.calls as unknown as unknown[][])).toEqual([["foto.jpg"]]);
    expect(onPick.mock.calls[0]?.[1]).toBeUndefined();
  });
});
