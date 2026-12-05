import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/**
 * O RÓTULO DO CANAL COM A COR DO NÚMERO, NA MESMA TELA (issue #5469).
 *
 * O defeito era um `Badge` cinza igual para todos os números: com dois WhatsApps
 * na mesma empresa, só lendo o nome em cada cartão se sabia por onde a conversa
 * entrou. O critério de aceite é o caso real — DOIS números na MESMA tela, com
 * CORES DIFERENTES — e ele só se prova montando os dois juntos.
 *
 * A lista de canais vem do `CoresDosCanaisProvider`. Aqui o hook é dublado: o que
 * está sob teste é a leitura da cor pelo id, não a chamada HTTP.
 */
const canais = vi.hoisted(() => ({ lista: [] as Array<Record<string, unknown>> }));

vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: canais.lista, isLoading: false, isError: false }),
  channelLabel: (c: { display_name?: string | null; phone_number?: string | null }) =>
    c.display_name || c.phone_number || "Número sem nome",
}));

import { ConversationListItem } from "./ConversationListItem";
import { CoresDosCanaisProvider } from "@/hooks/channels/useCoresDosCanais";
import { conversaDeExemplo } from "./__fixtures__/conversa";

const ID_A = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const ID_B = "16fd2706-8baf-433b-82eb-8c7fada847da";

function canal(id: string, nome: string, telefone: string) {
  return {
    ...conversaDeExemplo.conversation.channel_sessions!,
    id,
    display_name: nome,
    phone_number: telefone,
  };
}

// A conversa como a API de conversas a devolve: o id do número em
// `channel_session_id`, e `channel_sessions` SEM `id` (o `SELECT_COLS` de
// `app/api/v1/conversations/_handler.ts` não o traz). Pôr o id ali dentro faria
// o teste passar com um item que lê `channel_sessions.id`, cinza na tela real.
function conversaPor(canalId: string, nome: string, telefone: string) {
  return {
    ...conversaDeExemplo.conversation,
    channel_session_id: canalId,
    channel_sessions: {
      ...conversaDeExemplo.conversation.channel_sessions!,
      display_name: nome,
      phone_number: telefone,
    },
  };
}

const A = conversaPor(ID_A, "Comercial", "+55 11 90000-0001");
const B = conversaPor(ID_B, "Corretora", "+55 11 90000-0002");

function montar(conversa: typeof A) {
  return (
    <ConversationListItem
      conversation={conversa}
      {...conversaDeExemplo.props}
      mostrarCanal
    />
  );
}

describe("rótulo do canal com cor por número (#5469)", () => {
  it("dois números na mesma tela saem em cores diferentes, com o nome à vista", () => {
    canais.lista = [canal(ID_A, "Comercial", "+55 11 90000-0001"), canal(ID_B, "Corretora", "+55 11 90000-0002")];
    render(
      <CoresDosCanaisProvider>
        {montar(A)}
        {montar(B)}
      </CoresDosCanaisProvider>,
    );
    const rotulos = screen.getAllByTestId("canal-da-conversa-linha");
    expect(rotulos).toHaveLength(2);
    const [rotuloA, rotuloB] = rotulos;
    if (!rotuloA || !rotuloB) throw new Error("esperava dois rótulos de canal");
    const corA = rotuloA.getAttribute("data-cor-do-canal");
    const corB = rotuloB.getAttribute("data-cor-do-canal");
    expect(corA).toBeTruthy();
    expect(corB).toBeTruthy();
    expect(corA).not.toBe(corB);
    // A cor NÃO substitui o nome: quem não distingue os tons lê o mesmo texto.
    expect(rotuloA).toHaveTextContent("Comercial");
    expect(rotuloB).toHaveTextContent("Corretora");
  });

  it("o mesmo número tem a mesma cor em toda leitura (estável, não por posição)", () => {
    canais.lista = [canal(ID_A, "Comercial", "+55 11 90000-0001"), canal(ID_B, "Corretora", "+55 11 90000-0002")];
    const { unmount } = render(
      <CoresDosCanaisProvider>{montar(A)}</CoresDosCanaisProvider>,
    );
    const primeira = screen.getByTestId("canal-da-conversa-linha").getAttribute("data-cor-do-canal");
    unmount();
    // A lista chega na ORDEM INVERSA na segunda tela: a cor não pode mudar.
    canais.lista = [canal(ID_B, "Corretora", "+55 11 90000-0002"), canal(ID_A, "Comercial", "+55 11 90000-0001")];
    render(<CoresDosCanaisProvider>{montar(A)}</CoresDosCanaisProvider>);
    expect(screen.getByTestId("canal-da-conversa-linha")).toHaveAttribute(
      "data-cor-do-canal",
      primeira!,
    );
  });

  it("sem a lista de canais, o rótulo fica o cinza de antes — e o nome continua", () => {
    canais.lista = [];
    render(montar(A));
    const rotulo = screen.getByTestId("canal-da-conversa-linha");
    expect(rotulo).not.toHaveAttribute("data-cor-do-canal");
    expect(rotulo).toHaveTextContent("Comercial");
  });

  it("com um número só, o rótulo não aparece (regra da #2383 preservada)", () => {
    canais.lista = [canal(ID_A, "Comercial", "+55 11 90000-0001")];
    render(
      <ConversationListItem
        conversation={A}
        {...conversaDeExemplo.props}
        mostrarCanal={false}
      />,
    );
    expect(screen.queryByTestId("canal-da-conversa-linha")).not.toBeInTheDocument();
  });
});
