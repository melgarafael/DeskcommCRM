import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type * as ReactNS from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A CONVERSA ABERTA NÃO SOME QUANDO A LISTA TROCA.
 *
 * O objeto da conversa aberta vinha só da lista carregada ou da leitura por id.
 * Quando a busca (aplicada 250 ms depois da digitação) ou outro filtro tirava a
 * conversa da lista, a tela ficava sem objeto até a leitura por id responder:
 * mostrava "Selecione uma conversa", desmontava o campo de mensagem e devolvia
 * o campo VAZIO. O e2e A-6 de `atender-pelo-celular` caiu por isso.
 *
 * A leitura por id fica SEGURADA aqui: o caso mede o intervalo, não a corrida.
 */

const { ORG, CONV_A, CONV_B, linha } = vi.hoisted(() => {
  const ORG = "00000000-0000-4000-8000-0000000004aa";
  const CONV_A = "00000000-0000-4000-8000-0000000004a1";
  const CONV_B = "00000000-0000-4000-8000-0000000004b1";
  const linha = (id: string) => ({
    id,
    organization_id: ORG,
    contact_id: `${id.slice(0, -2)}c1`,
    status: "open",
    tags: [],
    contacts: { id: `${id.slice(0, -2)}c1`, display_name: id, name: null, phone_number: "+5511900000000", tags: [] },
  });
  return { ORG, CONV_A, CONV_B, linha };
});

type Leitura = { responder: (v: unknown) => void; falhar: (e: unknown) => void };
const leituras = new Map<string, Leitura>();
let primeiraLista: string | null = null;
let semAcesso = false;
const get = vi.fn(async (bruta?: string): Promise<unknown> => {
  const url = bruta ?? "";
  if (url.startsWith("/api/v1/conversations?")) {
    // Só a lista SEM o filtro novo traz a conversa; a filtrada volta sem ela.
    primeiraLista ??= url;
    return { data: url === primeiraLista ? [linha(CONV_A)] : [], meta: { has_more: false } };
  }
  const id = [CONV_A, CONV_B].find((c) => url === `/api/v1/conversations/${c}`);
  if (id && semAcesso) throw new ApiError(404, "not_found", undefined, "r-1");
  if (id) return new Promise((responder, falhar) => leituras.set(id, { responder, falhar }));
  if (url === "/api/v1/ai/automatico-ativo") return { data: { ativo: false } };
  return { data: [] };
});

vi.mock("@/lib/api/client", () => ({ apiClient: { get: (url: string) => get(url) } }));
vi.mock("@/app/actions/inbox/trocarDeOrganizacaoParaAConversa", () => ({
  trocarDeOrganizacaoParaAConversa: vi.fn(async () => ({ trocou: false })),
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/lib/supabase/browser", () => ({
  prepareRealtimeAuthentication: vi.fn().mockResolvedValue(undefined),
  createClient: () => ({
    channel: () => ({ on: () => ({ subscribe: () => ({}) }), subscribe: () => ({}) }),
    removeChannel: () => {},
  }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/app/inbox",
  useRouter: () => ({
    replace: (url: string) => window.history.replaceState(null, "", url),
    push: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useModulosLigados: () => [],
  useAuth: () => ({ user: { id: "u-1", role: "admin" }, activeOrg: { orgId: ORG } }),
  usePermission: () => true,
}));
vi.mock("@/hooks/inbox/useMarkAsRead", () => ({ useMarkAsRead: () => undefined }));
vi.mock("@/hooks/inbox/useClaimConversation", () => ({
  useClaimConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/inbox/useCloseConversation", () => ({
  useCloseConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/components/inbox/CRMSidePanel", () => ({ CRMSidePanel: () => null }));
vi.mock("@/components/inbox/ConversationList", () => ({
  ConversationList: ({ onSelect }: { onSelect: (id: string) => void }) => (
    <>
      <button onClick={() => onSelect(CONV_A)}>Abrir A</button>
      <button onClick={() => onSelect(CONV_B)}>Abrir B</button>
    </>
  ),
}));
const FILTROS = vi.hoisted(() => ({
  busca: { search: "cliente" },
  aba: { tab: "closed" },
  "não lidas": { onlyUnread: true },
  grupos: { onlyGroups: true },
  etiqueta: { tag: ["vip"] },
  conexão: { channel_session_id: "00000000-0000-4000-8000-0000000004e1" },
  atendente: { assigned_to: "00000000-0000-4000-8000-0000000004f1" },
  setor: { sector_id: "00000000-0000-4000-8000-0000000004f2" },
}));
vi.mock("@/components/inbox/InboxFilters", () => ({
  InboxFilters: ({ value, onChange }: { value: object; onChange: (v: object) => void }) => (
    <>
      {Object.entries(FILTROS).map(([nome, filtro]) => (
        <button key={nome} onClick={() => onChange({ ...value, ...filtro })}>{`Filtrar ${nome}`}</button>
      ))}
    </>
  ),
}));
vi.mock("@/components/inbox/ChatThread", () => ({ ChatThread: () => null }));
vi.mock("@/components/inbox/Composer", async () => {
  const { useState } = await vi.importActual<typeof ReactNS>("react");
  // Suspenso (verificando o acesso), o de verdade fica montado e escondido.
  function Composer({ suspenso }: { suspenso?: boolean }) {
    const [texto, setTexto] = useState("");
    return <textarea aria-label="Mensagem" hidden={suspenso} value={texto} onChange={(e) => setTexto(e.target.value)} />;
  }
  return { Composer };
});
vi.mock("@/components/inbox/ConversationHeader", () => ({
  ConversationHeader: ({ conversation }: { conversation: { id: string; status: string } }) => (
    <div data-testid="cabecalho" data-conversa={conversation.id} data-status={conversation.status} />
  ),
}));
vi.mock("@/components/inbox/RetentionNotice", () => ({ RetentionNotice: () => null }));
vi.mock("@/components/inbox/InboxKeyboardShortcuts", () => ({ InboxKeyboardShortcuts: () => null }));
vi.mock("@/components/inbox/ShortcutsHelpDialog", () => ({ ShortcutsHelpDialog: () => null }));
vi.mock("@/components/inbox/JanelaFechadaAviso", () => ({ JanelaFechadaAviso: () => null }));

import { InboxLayout } from "@/components/inbox/InboxLayout";
import { ApiError } from "@/lib/api/types";

const TEXTO = "texto digitado";
const VAZIO = "Selecione uma conversa";
/** O campo que a pessoa vê: o suspenso fica escondido e não conta. */
const campoVisivel = () => screen.queryByRole("textbox", { name: "Mensagem" });

/** Abre A pela lista, digita e aplica o filtro que tira A da lista. */
async function abrirDigitarEFiltrar(filtro: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <InboxLayout />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(qc.getQueryCache().findAll({ queryKey: ["conversations"] }).some((q) => q.state.status === "success")).toBe(true),
  );
  fireEvent.click(screen.getByRole("button", { name: "Abrir A" }));
  const campo = await screen.findByLabelText("Mensagem");
  fireEvent.change(campo, { target: { value: TEXTO } });
  // Controle: A veio da LISTA, sem leitura por id. Senão o caso não mede a troca.
  expect(leituras.has(CONV_A)).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: `Filtrar ${filtro}` }));
  // A leitura por id saiu e está segurada: é o intervalo em que a tela esvaziava.
  await waitFor(() => expect(leituras.has(CONV_A)).toBe(true));
  return { campo, qc };
}

describe("a conversa aberta quando um filtro a tira da lista", () => {
  beforeEach(() => {
    leituras.clear();
    primeiraLista = null;
    semAcesso = false;
    window.localStorage.clear();
    window.history.replaceState(null, "", "/app/inbox?filter=all");
  });

  it.each(Object.keys(FILTROS))("filtro %s: segue na tela, com o texto digitado", async (filtro) => {
    const { campo } = await abrirDigitarEFiltrar(filtro);

    expect(screen.queryByText(VAZIO)).not.toBeInTheDocument();
    expect(screen.getByTestId("cabecalho")).toHaveAttribute("data-conversa", CONV_A);
    expect(screen.getByLabelText("Mensagem")).toBe(campo);
    expect(campo).toHaveValue(TEXTO);

    // A resposta assume o lugar da cópia guardada, sem remontar o campo.
    await act(async () => leituras.get(CONV_A)!.responder({ data: { ...linha(CONV_A), status: "closed" } }));
    await waitFor(() => expect(screen.getByTestId("cabecalho")).toHaveAttribute("data-status", "closed"));
    expect(screen.getByLabelText("Mensagem")).toBe(campo);
    expect(campo).toHaveValue(TEXTO);
  });

  it("falha passageira da leitura não tira a conversa nem o texto", async () => {
    const { campo } = await abrirDigitarEFiltrar("busca");
    await act(async () => leituras.get(CONV_A)!.falhar(new ApiError(503, "unavailable", undefined, "r-1")));
    expect(screen.getByLabelText("Mensagem")).toBe(campo);
    expect(campo).toHaveValue(TEXTO);
  });

  it("recusa 404: a conversa sai da tela e o aviso de acesso aparece, como antes", async () => {
    await abrirDigitarEFiltrar("busca");
    // O 404 dispara a pergunta da outra organização e a revalidação: as leituras
    // seguintes também são recusadas, como no servidor.
    semAcesso = true;
    await act(async () => leituras.get(CONV_A)!.falhar(new ApiError(404, "not_found", undefined, "r-1")));
    expect(await screen.findByText("Conversa não encontrada ou fora do seu acesso.")).toBeInTheDocument();
    expect(screen.queryByTestId("cabecalho")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Mensagem")).not.toBeInTheDocument();
  });

  it.each([
    [401, "unauthenticated"],
    [403, "forbidden"],
  ])("recusa %s: a conversa sai da tela, como antes", async (status, code) => {
    const { qc } = await abrirDigitarEFiltrar("busca");
    await act(async () => leituras.get(CONV_A)!.falhar(new ApiError(status, code, undefined, "r-1")));
    expect(await screen.findByText(VAZIO)).toBeInTheDocument();
    expect(screen.queryByTestId("cabecalho")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Mensagem")).not.toBeInTheDocument();

    // A releitura (volta à aba, reconexão) limpa o erro enquanto está no ar:
    // a conversa recusada não pode reaparecer nesse intervalo.
    leituras.clear();
    act(() => void qc.refetchQueries({ queryKey: ["conversation", CONV_A] }));
    await waitFor(() => expect(leituras.has(CONV_A)).toBe(true));
    await waitFor(() => expect(qc.getQueryState(["conversation", CONV_A])?.error).toBeNull());
    expect(screen.queryByTestId("cabecalho")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Mensagem")).not.toBeInTheDocument();
  });

  it.each([
    [401, "unauthenticated"],
    [403, "forbidden"],
    [404, "not_found"],
  ])("releitura recusada com %s depois de uma leitura boa: a conversa sai da tela", async (status, code) => {
    const { qc } = await abrirDigitarEFiltrar("busca");
    await act(async () => leituras.get(CONV_A)!.responder({ data: { ...linha(CONV_A), status: "closed" } }));
    await waitFor(() => expect(screen.getByTestId("cabecalho")).toHaveAttribute("data-status", "closed"));

    leituras.clear();
    act(() => void qc.invalidateQueries({ queryKey: ["conversation", CONV_A] }));
    await waitFor(() => expect(leituras.has(CONV_A)).toBe(true));
    // Enquanto a releitura não responde, a conversa continua aberta.
    expect(screen.getByTestId("cabecalho")).toBeInTheDocument();
    if (status === 404) semAcesso = true;
    await act(async () => leituras.get(CONV_A)!.falhar(new ApiError(status, code, undefined, "r-1")));
    await waitFor(() => expect(screen.queryByTestId("cabecalho")).not.toBeInTheDocument());
    expect(campoVisivel()).not.toBeInTheDocument();
    if (status === 404) {
      expect(await screen.findByText("Conversa não encontrada ou fora do seu acesso.")).toBeInTheDocument();
      expect(screen.queryByLabelText("Mensagem")).not.toBeInTheDocument();
    }
  });

  it.each([
    [401, "unauthenticated"],
    [403, "forbidden"],
    [404, "not_found"],
  ])("recusa %s e depois falha passageira: a conversa não volta à tela", async (status, code) => {
    const { qc } = await abrirDigitarEFiltrar("busca");
    await act(async () => leituras.get(CONV_A)!.responder({ data: { ...linha(CONV_A), status: "closed" } }));
    await waitFor(() => expect(screen.getByTestId("cabecalho")).toHaveAttribute("data-status", "closed"));

    const reler = () => act(() => void qc.refetchQueries({ queryKey: ["conversation", CONV_A], exact: true }));
    leituras.clear();
    reler();
    await waitFor(() => expect(leituras.has(CONV_A)).toBe(true));
    const recusada = leituras.get(CONV_A)!;
    leituras.clear();
    await act(async () => recusada.falhar(new ApiError(status, code, undefined, "r-1")));
    await waitFor(() => expect(screen.queryByTestId("cabecalho")).not.toBeInTheDocument());

    // Depois do 404 a própria tela relê, para confirmar o acesso; nos outros
    // dois a releitura vem de fora (volta à aba, reconexão, evento).
    if (status !== 404) reler();
    await waitFor(() => expect(leituras.has(CONV_A)).toBe(true));
    await act(async () => leituras.get(CONV_A)!.falhar(new ApiError(503, "unavailable", undefined, "r-2")));
    const aviso = status === 404 ? "Não foi possível recuperar a conversa agora." : VAZIO;
    expect(await screen.findByText(aviso)).toBeInTheDocument();
    expect(screen.queryByTestId("cabecalho")).not.toBeInTheDocument();
    expect(campoVisivel()).not.toBeInTheDocument();
  });

  it("releitura com falha passageira, sem recusa antes: a conversa e o texto continuam", async () => {
    const { campo, qc } = await abrirDigitarEFiltrar("busca");
    await act(async () => leituras.get(CONV_A)!.responder({ data: { ...linha(CONV_A), status: "closed" } }));
    await waitFor(() => expect(screen.getByTestId("cabecalho")).toHaveAttribute("data-status", "closed"));

    leituras.clear();
    const erro = new ApiError(503, "unavailable", undefined, "r-1");
    act(() => void qc.refetchQueries({ queryKey: ["conversation", CONV_A], exact: true }));
    await waitFor(() => expect(leituras.has(CONV_A)).toBe(true));
    await act(async () => leituras.get(CONV_A)!.falhar(erro));
    await waitFor(() => expect(qc.getQueryState(["conversation", CONV_A])?.error).toBe(erro));
    expect(screen.getByTestId("cabecalho")).toHaveAttribute("data-status", "closed");
    expect(screen.getByLabelText("Mensagem")).toBe(campo);
    expect(campo).toHaveValue(TEXTO);
  });

  it("ir para outra conversa fora da lista não mostra a anterior no lugar dela", async () => {
    await abrirDigitarEFiltrar("busca");
    fireEvent.click(screen.getByRole("button", { name: "Abrir B" }));
    await waitFor(() => expect(leituras.has(CONV_B)).toBe(true));
    expect(screen.queryByTestId("cabecalho")).not.toBeInTheDocument();
    await act(async () => leituras.get(CONV_B)!.responder({ data: linha(CONV_B) }));
    await waitFor(() => expect(screen.getByTestId("cabecalho")).toHaveAttribute("data-conversa", CONV_B));
    expect(screen.getByLabelText("Mensagem")).toHaveValue("");
  });
});
