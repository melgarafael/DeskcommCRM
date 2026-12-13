/**
 * NOTAS DO LEAD — UMA FONTE PARA O FIO E A LATERAL (revisão do vedor no #21).
 *
 * 1. Uma leitura da rota por abertura, por mais leitores que a conversa tenha
 *    (fio + lateral), e nenhuma releitura quando as notas desta conversa
 *    terminam de carregar (o 0 → N do hook de notas).
 * 2. Criar/apagar nota no fio aparece na lateral na hora, sem reler a rota.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("@/lib/api/client", () => ({ apiClient: { get: (...a: unknown[]) => get(...a) } }));

import { NotasDoLeadNoPainel } from "@/components/inbox/NotasDoLeadNoPainel";
import { __zerarNotasDoLead, useNotasDoLead, usePublicarNotasDaConversa } from "@/hooks/inbox/useNotasDoLead";
import type { NotaDoLead } from "@/lib/conversas/notas-do-lead";
import type { Note } from "@/lib/types/messaging";

const CONVERSA = "c0000000-0000-4000-8000-000000000001";

function nota(id: string, body: string, quando: string): Note {
  return {
    id, conversation_id: CONVERSA, body, created_by_user_id: "u1", created_by_name: "Ana", created_at: quando,
    media_storage_path: null, media_mime: null, media_size_bytes: null, media_expired_at: null, media_retention_days: null,
  } as Note;
}

const daIrma: NotaDoLead = {
  id: "n-irma", origem: "outra_conversa", conversation_id: "c2", body: "nota da conversa irmã",
  created_by_user_id: "u2", created_by_name: "Bia", created_at: "2026-12-01T09:00:00.000Z",
  media_storage_path: null, media_mime: null, media_size_bytes: null, media_expired_at: null, media_retention_days: null,
  conversa_rotulo: "whatsapp · Loja 2", negocio_titulo: null, contato_relacionado: false, contato_rotulo: null,
};

/** O fio, reduzido ao que importa aqui: lê a fonte e publica as notas desta conversa. */
function Fio({ notas }: { notas: Note[] }) {
  const todas = useNotasDoLead(CONVERSA);
  usePublicarNotasDaConversa(CONVERSA, notas);
  return <div data-testid="fio">{todas.length}</div>;
}

beforeEach(() => {
  __zerarNotasDoLead();
  get.mockReset();
  get.mockResolvedValue({ data: [daIrma] });
});

describe("notas do lead: uma fonte", () => {
  it("fio + lateral na mesma abertura = UMA leitura, mesmo com as notas desta conversa chegando depois", async () => {
    const { rerender } = render(
      <>
        <Fio notas={[]} />
        <NotasDoLeadNoPainel conversationId={CONVERSA} podeLer />
      </>,
    );
    await waitFor(() => expect(screen.getByText("nota da conversa irmã")).toBeTruthy());
    // O hook de notas desta conversa termina de carregar (0 → 1).
    rerender(
      <>
        <Fio notas={[nota("n1", "nota daqui", "2026-12-01T10:00:00.000Z")]} />
        <NotasDoLeadNoPainel conversationId={CONVERSA} podeLer />
      </>,
    );
    await waitFor(() => expect(screen.getByText("nota daqui")).toBeTruthy());
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("nota criada e apagada no fio aparece e some na lateral na hora, sem reler a rota", async () => {
    const um = [nota("n1", "primeira", "2026-12-01T10:00:00.000Z")];
    const dois = [...um, nota("n2", "acabei de escrever", "2026-12-01T11:00:00.000Z")];
    const { rerender } = render(
      <>
        <Fio notas={um} />
        <NotasDoLeadNoPainel conversationId={CONVERSA} podeLer />
      </>,
    );
    await waitFor(() => expect(screen.getByText("primeira")).toBeTruthy());
    await act(async () => {
      rerender(
        <>
          <Fio notas={dois} />
          <NotasDoLeadNoPainel conversationId={CONVERSA} podeLer />
        </>,
      );
    });
    expect(screen.getByText("acabei de escrever")).toBeTruthy();
    await act(async () => {
      rerender(
        <>
          <Fio notas={um} />
          <NotasDoLeadNoPainel conversationId={CONVERSA} podeLer />
        </>,
      );
    });
    expect(screen.queryByText("acabei de escrever")).toBeNull();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("falha da rota é silenciosa: a lateral mostra o que o fio tem", async () => {
    get.mockRejectedValue(new Error("500"));
    render(
      <>
        <Fio notas={[nota("n1", "só a daqui", "2026-12-01T10:00:00.000Z")]} />
        <NotasDoLeadNoPainel conversationId={CONVERSA} podeLer />
      </>,
    );
    await waitFor(() => expect(screen.getByText("só a daqui")).toBeTruthy());
    expect(screen.queryByText("nota da conversa irmã")).toBeNull();
  });

  it("abaixo de agent (viewer, suporte só leitura): a rota NÃO é chamada e a lateral não mostra nota", async () => {
    function FioSemPermissao() {
      useNotasDoLead(CONVERSA, false);
      return null;
    }
    const { container } = render(
      <>
        <FioSemPermissao />
        <NotasDoLeadNoPainel conversationId={CONVERSA} podeLer={false} />
      </>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(get).not.toHaveBeenCalled();
    expect(container.querySelector("[data-testid=inbox-notas-do-lead]")).toBeNull();
  });

  it("trocar de usuário ou organização zera o cache: a mesma conversa é relida", async () => {
    function Leitor({ escopo }: { escopo: string }) {
      useNotasDoLead(CONVERSA, true, escopo);
      return null;
    }
    const { rerender } = render(<Leitor escopo="u1:orgA" />);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    rerender(<Leitor escopo="u1:orgA" />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(get).toHaveBeenCalledTimes(1);
    rerender(<Leitor escopo="u1:orgB" />);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });
});
