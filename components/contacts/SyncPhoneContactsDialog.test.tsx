/**
 * A TELA CONTINUA A AGENDA DE ONDE PAROU (#2736, ponto 2 do CR do #2776).
 *
 * O mantenedor mediu uma agenda dublê de 1.500 salvos: quatro cliques
 * importavam 500, 500, 0 e 0, todos com `truncado: true`, e os 500 depois do
 * milésimo nunca entravam. A causa era a tela (e o serviço) recomeçarem do
 * offset zero a cada clique.
 *
 * Aqui roda o componente de VERDADE, sobre o hook de verdade, com o `fetch`
 * devolvendo o corpo EXATO da rota: o que este arquivo prende é o fio que
 * faltava — o `proximo_offset` do resumo vira o `offset` do corpo do clique
 * seguinte. Dublar o hook provaria só que a tela sabe chamar uma função; o
 * defeito morava justamente no que atravessa a rede.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as ModuloDeAuth from "@/hooks/auth/AuthProvider";

import type { ResumoDaAgenda } from "@/hooks/contacts/useSyncPhoneContacts";
import { SyncPhoneContactsDialog } from "./SyncPhoneContactsDialog";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() } }));
const papel = vi.hoisted(() => ({ atual: "admin" }));
vi.mock("@/hooks/auth/AuthProvider", async (original) => ({
  ...(await original<typeof ModuloDeAuth>()),
  useAuth: () => ({ user: { is_platform_admin: false }, activeOrg: { role: papel.atual } }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
// O seletor de número é dublado (a lista de canais tem testes próprios); o
// `channelLabel` vem do mesmo módulo, então o dublê precisa dos dois.
const canaisFixture = vi.hoisted(() => ({ ids: ["canal-1"] }));
vi.mock("@/hooks/channels/useChannelSessions", async () => {
  // O provider padrão é o canal que TEM agenda do aparelho (capability
  // `phonebook`); o diálogo filtra por capability, e a fixture não nomeia o
  // provider (cerca `lint-channels`).
  const { DEFAULT_CHANNEL_PROVIDER } = await vi.importActual<
    typeof import("@/lib/channels/capabilities")
  >("@/lib/channels/capabilities");
  return {
    useChannelSessions: () => ({
      data: canaisFixture.ids.map((id) => ({
        id,
        provider: DEFAULT_CHANNEL_PROVIDER,
        status: "WORKING",
        display_name: id === "canal-1" ? "Comercial" : "Suporte",
        phone_number: id === "canal-1" ? "+5511900000000" : "+5511900000001",
      })),
      isLoading: false,
      isError: false,
    }),
    channelLabel: (c: { display_name: string | null }) => c.display_name ?? "",
  };
});

/** Corpo que a rota devolve — o MESMO contrato de `ResumoDaAgenda`. */
function resumo(parcial: Partial<ResumoDaAgenda>): ResumoDaAgenda {
  return {
    lidos: 0,
    importados: 0,
    ja_existentes: 0,
    ignorados: 0,
    erros: 0,
    truncado: false,
    proximo_offset: null,
    ...parcial,
  };
}

const fetchMock = vi.fn();

function respostaDaRota(data: ResumoDaAgenda) {
  return Promise.resolve(new Response(JSON.stringify({ data }), { status: 200 }));
}

/** O corpo que a tela mandou em cada clique. */
function corposEnviados(): Array<{ channel_session_id: string; offset: number }> {
  return fetchMock.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)));
}

function montar() {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } });
  const onOpenChange = vi.fn();
  const view = (open: boolean) => (
    <QueryClientProvider client={qc}>
      <SyncPhoneContactsDialog open={open} onOpenChange={onOpenChange} />
    </QueryClientProvider>
  );
  const utils = render(view(true));
  return { ...utils, onOpenChange, atualizar: (open = true) => utils.rerender(view(open)) };
}

beforeEach(() => {
  papel.atual = "admin";
  canaisFixture.ids = ["canal-1"];
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SyncPhoneContactsDialog — retomada", () => {
  it("o clique seguinte manda o `proximo_offset` que o resumo devolveu", async () => {
    const usuario = userEvent.setup();
    fetchMock
      // 1º clique: bateu no teto de importação e disse de onde continuar.
      .mockReturnValueOnce(
        respostaDaRota(
          resumo({ lidos: 1000, importados: 500, ja_existentes: 500, truncado: true, proximo_offset: 500 }),
        ),
      )
      // 2º clique: a agenda acabou.
      .mockReturnValueOnce(respostaDaRota(resumo({ lidos: 500, importados: 500 })));

    montar();
    await usuario.click(await screen.findByRole("button", { name: "Sincronizar" }));

    // A tela mostra o resumo da passada e oferece CONTINUAR (não recomeçar).
    expect(await screen.findByText("1000 lido(s) no aparelho")).toBeInTheDocument();
    expect(screen.getByText("500 importado(s)")).toBeInTheDocument();
    const continuar = await screen.findByRole("button", { name: "Continuar de onde parou" });
    // Enquanto há cursor, "Sincronizar de novo" (que volta ao zero) não aparece.
    expect(screen.queryByRole("button", { name: "Sincronizar de novo" })).toBeNull();

    await usuario.click(continuar);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    // O QUE IMPORTA: os dois cliques, no fio. O primeiro começa do zero; o
    // segundo começa na linha 500 — o cursor devolvido, não o zero de novo.
    expect(corposEnviados()).toEqual([
      { channel_session_id: "canal-1", offset: 0 },
      { channel_session_id: "canal-1", offset: 500 },
    ]);

    // A agenda acabou: some o aviso de teto e volta o "Sincronizar de novo".
    expect(await screen.findByRole("button", { name: "Sincronizar de novo" })).toBeInTheDocument();
    expect(screen.queryByText(/bateu no teto/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Continuar de onde parou" })).toBeNull();
  });

  it("keeps the next offset tied to the original phonebook when channels reorder", async () => {
    canaisFixture.ids = ["canal-1", "canal-2"];
    fetchMock.mockReturnValueOnce(respostaDaRota(resumo({ lidos: 500, truncado: true, proximo_offset: 500 })));
    fetchMock.mockReturnValueOnce(respostaDaRota(resumo({ lidos: 2, importados: 2 })));
    const { atualizar } = montar();
    const usuario = userEvent.setup();
    await usuario.click(await screen.findByRole("button", { name: "Sincronizar" }));
    await screen.findByRole("button", { name: "Continuar de onde parou" });

    canaisFixture.ids = ["canal-2", "canal-1"];
    atualizar();
    await usuario.click(screen.getByRole("button", { name: "Continuar de onde parou" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(corposEnviados()).toEqual([
      { channel_session_id: "canal-1", offset: 0 },
      { channel_session_id: "canal-1", offset: 500 },
    ]);
  });

  it("waits for the original number to reconnect rather than continuing another phonebook", async () => {
    canaisFixture.ids = ["canal-1", "canal-2"];
    fetchMock.mockReturnValueOnce(respostaDaRota(resumo({ lidos: 500, truncado: true, proximo_offset: 500 })));
    fetchMock.mockReturnValueOnce(respostaDaRota(resumo({ lidos: 2, importados: 2 })));
    const { atualizar } = montar();
    const usuario = userEvent.setup();
    await usuario.click(await screen.findByRole("button", { name: "Sincronizar" }));
    await screen.findByRole("button", { name: "Continuar de onde parou" });

    canaisFixture.ids = ["canal-2"];
    atualizar();
    const continuar = screen.getByRole("button", { name: "Continuar de onde parou" });
    expect(continuar).toBeDisabled();
    expect(screen.getByText("Reconecte o número usado na sincronização para continuar de onde parou.")).toBeInTheDocument();
    await usuario.click(continuar);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    canaisFixture.ids = ["canal-2", "canal-1"];
    atualizar();
    expect(continuar).toBeEnabled();
    await usuario.click(continuar);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(corposEnviados()[1]).toEqual({ channel_session_id: "canal-1", offset: 500 });
  });

  it("starts at offset zero when a completed dialog is opened for another number", async () => {
    fetchMock.mockReturnValueOnce(respostaDaRota(resumo({ lidos: 500, truncado: true, proximo_offset: 500 })));
    fetchMock.mockReturnValueOnce(respostaDaRota(resumo({ lidos: 2, importados: 2 })));
    const { atualizar, onOpenChange } = montar();
    const usuario = userEvent.setup();
    await usuario.click(await screen.findByRole("button", { name: "Sincronizar" }));
    await usuario.click(await screen.findByRole("button", { name: "Concluir" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    atualizar(false);
    canaisFixture.ids = ["canal-2"];
    atualizar(true);
    await usuario.click(await screen.findByRole("button", { name: "Sincronizar" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(corposEnviados()).toEqual([
      { channel_session_id: "canal-1", offset: 0 },
      { channel_session_id: "canal-2", offset: 0 },
    ]);
  });

  it("agenda que cabe numa passada resolve no primeiro clique, sem cursor pendente", async () => {
    const usuario = userEvent.setup();
    fetchMock.mockReturnValueOnce(respostaDaRota(resumo({ lidos: 12, importados: 12 })));

    montar();
    await usuario.click(await screen.findByRole("button", { name: "Sincronizar" }));

    expect(await screen.findByText("12 importado(s)")).toBeInTheDocument();
    expect(screen.queryByText(/bateu no teto/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Continuar de onde parou" })).toBeNull();
    expect(screen.getByRole("button", { name: "Sincronizar de novo" })).toBeInTheDocument();
    expect(corposEnviados()).toEqual([{ channel_session_id: "canal-1", offset: 0 }]);
  });
});

/** O envelope de erro da rota — o mesmo `{ error: { code, message, request_id } }`. */
function erroDaRota(status: number, code: string, message: string) {
  return Promise.resolve(
    new Response(JSON.stringify({ error: { code, message, request_id: "req-1" } }), { status }),
  );
}

describe("SyncPhoneContactsDialog — o motivo da falha (#4102)", () => {
  it("acervo desligado aparece como o PROBLEMA DA OPÇÃO, com o caminho para ligá-la", async () => {
    const usuario = userEvent.setup();
    fetchMock.mockReturnValueOnce(
      erroDaRota(
        409,
        "channel_acervo_desligado",
        "A agenda do celular não pode ser lida: ligue a opção 'Guardar o histórico anterior à vinculação' em Conexões e conecte o número de novo. Sem ela o aparelho não entrega a agenda.",
      ),
    );

    montar();
    await usuario.click(await screen.findByRole("button", { name: "Sincronizar" }));

    // O aviso fica na TELA (não só no toast): é o que a pessoa lê para destravar.
    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent("Guardar o histórico anterior à vinculação");
    // O dano do relato era justamente a frase de número fora do ar.
    expect(aviso).not.toHaveTextContent(/não respondeu/i);
    expect(aviso).not.toHaveTextContent(/está conectado/i);
    // E o caminho: um atalho para a tela onde a opção mora.
    expect(screen.getByRole("link", { name: "Abrir Conexões" })).toHaveAttribute("href", "/app/connections");
    // O toast também conta a causa certa — e não a de conexão.
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(expect.stringContaining("Guardar o histórico"));
  });

  it.each(["agent", "manager"])("%s lê a causa e a quem pedir, sem o link", async (quem) => {
    papel.atual = quem;
    const usuario = userEvent.setup();
    fetchMock.mockReturnValueOnce(
      erroDaRota(409, "channel_acervo_desligado", "Ligue a opção 'Guardar o histórico anterior à vinculação' em Conexões."),
    );

    montar();
    await usuario.click(await screen.findByRole("button", { name: "Sincronizar" }));

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent("Guardar o histórico anterior à vinculação");
    expect(aviso).toHaveTextContent("Peça a quem administra");
    expect(screen.queryByRole("link", { name: "Abrir Conexões" })).toBeNull();
  });

  it("timeout real continua dizendo que o WhatsApp não respondeu, sem prometer opção nenhuma", async () => {
    const usuario = userEvent.setup();
    fetchMock.mockReturnValueOnce(
      erroDaRota(
        504,
        "channel_timeout",
        "O WhatsApp deste número não respondeu. Confira se ele está conectado e tente de novo.",
      ),
    );

    montar();
    await usuario.click(await screen.findByRole("button", { name: "Sincronizar" }));

    const aviso = await screen.findByRole("alert");
    expect(aviso).toHaveTextContent("não respondeu");
    expect(aviso).not.toHaveTextContent(/Guardar o histórico/i);
    expect(screen.queryByRole("link", { name: "Abrir Conexões" })).toBeNull();
  });
});
