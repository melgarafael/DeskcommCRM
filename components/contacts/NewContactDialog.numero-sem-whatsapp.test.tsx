/**
 * "SALVAR E INICIAR CONVERSA" QUANDO O NÚMERO NÃO TEM WHATSAPP (#5293, #7344).
 *
 * São dois caminhos, e cada um recebe a recusa de um lugar:
 *
 *  - Cadastro avulso (tela de Contatos): o POST leva `abrir_conversa: false`, a
 *    rota responde `porta_nao_abre` sem consultar o canal, e a recusa vem da
 *    abertura pelo canal escolhido (`open-with-contact`, 422).
 *  - Cadastro pelo negócio (`leadId`): não há adiamento. A rota do negócio abre
 *    a conversa no próprio POST e já devolve `sem_whatsapp`; o diálogo avisa sem
 *    perguntar ao canal de novo.
 *
 * O dublê decide como o servidor: lê `abrir_conversa` do corpo. Um que
 * devolvesse `sem_whatsapp` ao cadastro avulso vigiaria uma resposta que a rota
 * não dá mais (#7297).
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CreateContactResult } from "@/app/api/v1/contacts/_handler";
import type { ApiSuccess } from "@/lib/api/wrappers";
import type { Contact } from "@/lib/types/contacts";
import { DEFAULT_CHANNEL_PROVIDER } from "@/lib/channels";
import { NewContactDialog } from "@/components/contacts/NewContactDialog";

const pushMock = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ({ currency: "BRL", country: null }),
  useAuth: () => ({ user: { id: "usuario-eu" } }),
  usePermission: () => true,
}));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

const CONTATO = {
  id: "ct-77",
  organization_id: "org-1",
  name: "Joana Prado",
  display_name: null,
  email: null,
  email_normalized: null,
  phone_number: "+551****4321",
  cpf_available: false,
  birthdate: null,
  is_blocked: false,
  is_personal: false,
  blocked_reason: null,
  is_anonymized: false,
  anonymized_at: null,
  is_merged_into: null,
  merged_at: null,
  consent: {},
  tags: [],
  source: "manual",
  source_metadata: {},
  custom_fields: {},
  created_at: "2026-09-14T10:00:00.000Z",
  updated_at: "2026-09-14T10:00:00.000Z",
  last_activity_at: null,
  first_service_at: null,
  ai_opt_out: false,
} satisfies Contact;

const FRASE_SEM_WHATSAPP = "Este número não tem WhatsApp.";
/** Montado em partes: o telefone é dado de teste, não literal de tela. */
const TELEFONE = ["+55", "11", "98765", "4321"].join("");

function envolver(ui: ReactNode) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

function resposta(corpo: unknown, status = 200) {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** O desfecho da porta `manual` que o `POST /api/v1/contacts` devolve. */
type Desfecho = CreateContactResult["conversa"];

const NEGOCIO = "lead-1";
const CADASTRO_PELO_NEGOCIO = `/api/v1/leads/${NEGOCIO}/contact`;

/** `conversa` é o que o servidor decide quando ELE abre, sem adiamento. */
function rotear(opts: { conversa?: Desfecho; abertura?: () => Response } = {}) {
  const cadastrar = (init: RequestInit | undefined, peloNegocio: boolean) => {
    const pedido = JSON.parse(String(init?.body ?? "{}")) as { abrir_conversa?: boolean };
    const adiada = !peloNegocio && pedido.abrir_conversa === false;
    const corpo: ApiSuccess<CreateContactResult> = {
      data: {
        contact: CONTATO,
        action: "created",
        conversa: adiada
          ? { aberta: false, motivo: "porta_nao_abre" }
          : (opts.conversa ?? { aberta: true, conversationId: "conv-1" }),
      },
    };
    return resposta(corpo, 201);
  };
  const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
    const caminho = String(url);
    if (caminho.includes("/api/v1/contact-tags")) return resposta({ data: [] });
    if (caminho.includes("/api/v1/channel-sessions"))
      return resposta({
        data: [
          {
            id: "canal-1",
            display_name: "Canal 1",
            provider: DEFAULT_CHANNEL_PROVIDER,
            status: "WORKING",
            phone_number: "+551****5430",
            metadata: {},
          },
        ],
      });
    if (caminho.endsWith(CADASTRO_PELO_NEGOCIO)) return cadastrar(init, true);
    if (caminho.includes("/api/v1/contacts")) {
      if (init?.method !== "POST") return resposta({ data: [], meta: { has_more: false } });
      return cadastrar(init, false);
    }
    if (caminho.includes("/open-with-contact"))
      return opts.abertura ? opts.abertura() : resposta({ data: { conversation_id: "conv-1" } });
    if (caminho.endsWith("/claim")) return resposta({ data: {} });
    return resposta({ data: [] });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Só os pedidos que interessam, na ORDEM em que saíram. */
function caminhos(fetchMock: ReturnType<typeof rotear>): string[] {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method === "POST")
    .map(([url]) => String(url))
    .filter(
      (c) =>
        c.includes("/api/v1/contacts") ||
        c.endsWith(CADASTRO_PELO_NEGOCIO) ||
        c.includes("/open-with-contact") ||
        c.endsWith("/claim"),
    )
    .map((c) => c.replace("http://localhost", ""));
}

/** O corpo do cadastro, como saiu da tela. */
function corpoDoCadastro(fetchMock: ReturnType<typeof rotear>, caminho: string) {
  const chamada = fetchMock.mock.calls.find(
    ([url, init]) => init?.method === "POST" && String(url).endsWith(caminho),
  );
  return JSON.parse(String(chamada?.[1]?.body)) as Record<string, unknown>;
}

async function salvarEIniciar(leadId?: string) {
  const user = userEvent.setup();
  envolver(
    <NewContactDialog open onOpenChange={vi.fn()} nomeInicial="Joana Prado" leadId={leadId} />,
  );
  await user.type(screen.getByLabelText(/Telefone/i), TELEFONE);
  await user.click(screen.getByRole("button", { name: "Salvar e iniciar conversa" }));
  const cadastro = screen.getByRole("dialog", { name: "Novo contato" });
  return { user, cadastro: within(cadastro) };
}

beforeEach(() => {
  pushMock.mockReset();
  Object.values(toastMock).forEach((f) => f.mockReset());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("NewContactDialog · número sem WhatsApp, cadastro avulso", () => {
  it("a abertura recusa com 422: avisa, mantém a ficha e não assume nem navega", async () => {
    const fetchMock = rotear({
      abertura: () =>
        resposta({ error: { code: "numero_sem_whatsapp", message: FRASE_SEM_WHATSAPP } }, 422),
    });

    await salvarEIniciar();

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(FRASE_SEM_WHATSAPP));
    expect(corpoDoCadastro(fetchMock, "/api/v1/contacts")).toMatchObject({ abrir_conversa: false });
    expect(caminhos(fetchMock)).toEqual([
      "/api/v1/contacts",
      "/api/v1/conversations/open-with-contact",
    ]);
    expect(pushMock).not.toHaveBeenCalled();
    // A ficha continua salva: perder a conversa não pode custar o cadastro.
    expect(toastMock.success).toHaveBeenCalledWith("Contato criado");
  });

  it("a abertura aceita: assume, vai para o Inbox e não avisa", async () => {
    const fetchMock = rotear();

    await salvarEIniciar();

    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/app/inbox?id=conv-1"));
    expect(caminhos(fetchMock)).toEqual([
      "/api/v1/contacts",
      "/api/v1/conversations/open-with-contact",
      "/api/v1/conversations/conv-1/claim",
    ]);
    expect(toastMock.error).not.toHaveBeenCalledWith(FRASE_SEM_WHATSAPP);
  });
});

describe("NewContactDialog · número sem WhatsApp, cadastro pelo negócio", () => {
  it("não adia a abertura; com sem_whatsapp, avisa e NÃO pergunta ao canal de novo", async () => {
    const fetchMock = rotear({ conversa: { aberta: false, motivo: "sem_whatsapp" } });

    await salvarEIniciar(NEGOCIO);

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(FRASE_SEM_WHATSAPP));
    expect(corpoDoCadastro(fetchMock, CADASTRO_PELO_NEGOCIO)).not.toHaveProperty("abrir_conversa");
    expect(caminhos(fetchMock)).toEqual([CADASTRO_PELO_NEGOCIO]);
    expect(pushMock).not.toHaveBeenCalled();
    expect(toastMock.success).toHaveBeenCalledWith("Contato criado");
  });

  it("consulta que falhou não é 'não': segue e abre a conversa, sem aviso", async () => {
    const fetchMock = rotear({ conversa: { aberta: false, motivo: "falhou" } });

    await salvarEIniciar(NEGOCIO);

    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/app/inbox?id=conv-1"));
    expect(caminhos(fetchMock)).toEqual([
      CADASTRO_PELO_NEGOCIO,
      "/api/v1/conversations/open-with-contact",
      "/api/v1/conversations/conv-1/claim",
    ]);
    expect(toastMock.error).not.toHaveBeenCalledWith(FRASE_SEM_WHATSAPP);
  });
});
