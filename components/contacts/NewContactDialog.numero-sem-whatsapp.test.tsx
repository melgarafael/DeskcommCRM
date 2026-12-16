/**
 * "SALVAR E INICIAR CONVERSA" QUANDO O NÚMERO NÃO TEM WHATSAPP (#5293).
 *
 * ─── O defeito que estes casos prendem ──────────────────────────────────────
 *
 * A porta `manual` de `lib/contacts/conversa-ao-criar.ts` já pergunta ao canal
 * se o telefone tem conta (#5335) e devolve o desfecho na resposta do
 * `POST /api/v1/contacts`: `{ aberta: false, motivo: "sem_whatsapp" }` quando
 * todas as grafias responderam "não existe". O diálogo ignorava esse campo e
 * mandava abrir de novo pelo `open-with-contact`, que fazia OUTRA consulta ao
 * check-exists para chegar à mesma conclusão.
 *
 * Duas consequências medidas:
 *
 *  1. o aviso "Este número não tem WhatsApp." só aparecia depois da segunda
 *     consulta — e uma falha de transporte nessa segunda consulta vira `null`
 *     ("não deu para saber"), abre a conversa e a equipe volta a descobrir o
 *     número sem conta pelo tique único;
 *  2. o cadastro manual pagava dois GETs ao check-exists para o mesmo telefone.
 *
 * A regra é a mesma de sempre, e é de três estados: `false` = não existe,
 * avisa e não abre; `true` = existe, abre; `null` (falha de transporte) NÃO é
 * "não" — abre como antes, sem aviso. Aqui os três chegam como o desfecho que
 * a porta devolveu, e o diálogo não pergunta de novo.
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

function rotear(opts: { conversa: Desfecho }) {
  const corpo: ApiSuccess<CreateContactResult> = {
    data: { contact: CONTATO, action: "created", conversa: opts.conversa },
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
    if (caminho.includes("/api/v1/contacts")) {
      if (init?.method !== "POST") return resposta({ data: [], meta: { has_more: false } });
      return resposta(corpo, 201);
    }
    if (caminho.includes("/open-with-contact"))
      return resposta({ data: { conversation_id: "conv-1" } });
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
        c.includes("/api/v1/contacts") || c.includes("/open-with-contact") || c.endsWith("/claim"),
    )
    .map((c) => c.replace("http://localhost", ""));
}

async function salvarEIniciar() {
  const user = userEvent.setup();
  envolver(<NewContactDialog open onOpenChange={vi.fn()} nomeInicial="Joana Prado" />);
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

describe("NewContactDialog · número sem WhatsApp (#5293)", () => {
  it("check-exists false: avisa na hora e NÃO pergunta ao canal de novo", async () => {
    const fetchMock = rotear({ conversa: { aberta: false, motivo: "sem_whatsapp" } });

    await salvarEIniciar();

    // O aviso é o da frase do produto, e não um erro genérico.
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(FRASE_SEM_WHATSAPP));
    // A prova de que a decisão NÃO foi refeita: o único POST é o do cadastro.
    expect(caminhos(fetchMock)).toEqual(["/api/v1/contacts"]);
    expect(pushMock).not.toHaveBeenCalled();
    // A ficha continua salva: perder a conversa não pode custar o cadastro.
    expect(toastMock.success).toHaveBeenCalledWith("Contato criado");
  });

  it("check-exists true: abre como hoje, sem aviso", async () => {
    const fetchMock = rotear({ conversa: { aberta: true, conversationId: "conv-1" } });

    await salvarEIniciar();

    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/app/inbox?id=conv-1"));
    expect(caminhos(fetchMock)).toEqual([
      "/api/v1/contacts",
      "/api/v1/conversations/open-with-contact",
      "/api/v1/conversations/conv-1/claim",
    ]);
    expect(toastMock.error).not.toHaveBeenCalledWith(FRASE_SEM_WHATSAPP);
  });

  it("check-exists null (falhou): não avisa e NÃO bloqueia — falha não é 'não'", async () => {
    const fetchMock = rotear({ conversa: { aberta: false, motivo: "falhou" } });

    await salvarEIniciar();

    // Transporte fora do ar não pode impedir o cadastro de abrir a conversa.
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/app/inbox?id=conv-1"));
    expect(caminhos(fetchMock)).toEqual([
      "/api/v1/contacts",
      "/api/v1/conversations/open-with-contact",
      "/api/v1/conversations/conv-1/claim",
    ]);
    expect(toastMock.error).not.toHaveBeenCalledWith(FRASE_SEM_WHATSAPP);
  });
});
