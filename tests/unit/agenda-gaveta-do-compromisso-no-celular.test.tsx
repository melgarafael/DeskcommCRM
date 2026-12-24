import { readFileSync } from "node:fs";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DetalheDoCompromisso } from "@/components/agenda/DetalheDoCompromisso";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ERRO_SEM_AGENDA_DE_DESTINO } from "@/lib/agenda/google/mensagens";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

/**
 * A GAVETA DO COMPROMISSO NO CELULAR.
 *
 * O defeito: em 390 px a gaveta usava 75% da tela, o X cobria o título, e a
 * pessoa lia o estado do Google e do Meet antes de saber o horário.
 *
 * O jsdom não faz layout. Aqui se prende a ORDEM do que se lê (DOM real, com o
 * Sheet de verdade) e o contrato de classes da folga do X; a geometria é medida
 * em `tests/e2e/agenda-google-sync.spec.ts`, em 390 px.
 */
const api = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), delete: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/agenda/usePessoasDaAgenda", () => ({ usePessoasDaAgenda: () => ({ data: [] }) }));

const sync = {
  revision: "1",
  local_revision: "1",
  etag: null,
  synced_at: "2026-12-01T12:00:00Z",
  error: null as string | null,
  pending: false,
  conflict: null,
  can_resolve: true,
};
const compromisso = {
  id: "appointment",
  title: "Conversa de implantação",
  description: null,
  notes: null,
  location_kind: "google_meet",
  location_details: null,
  starts_at: "2099-12-08T11:00:00Z",
  ends_at: "2099-12-08T11:30:00Z",
  time_zone: "America/Sao_Paulo",
  status: "confirmed",
  revision: 1,
  contact_id: "contato",
  conversation_id: "conversa",
  outcome_source_kind: null,
  outcome_recorded_at: null,
  recovery: null,
  evidence_messages: [],
  google_sync: sync,
  meeting: {
    state: "pending",
    url: null,
    request_id: "r",
    error: null,
    delivery_state: "waiting_for_link",
    can_manage: true,
    destinations: [{ id: "conversa", label: "Maria" }],
  },
};
let client: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  cleanup();
  client.clear();
});
async function abrir(mudancas: Record<string, unknown> = {}) {
  api.get.mockResolvedValue({ data: { ...compromisso, ...mudancas } });
  render(
    <IdiomaProvider locale="pt-BR">
      <QueryClientProvider client={client}>
        <DetalheDoCompromisso id="appointment" onClose={() => {}} />
      </QueryClientProvider>
    </IdiomaProvider>,
  );
  await screen.findByTestId("compromisso-horario");
}
/** `a` é lido antes de `b`. */
const vemAntes = (a: Element, b: Element) =>
  !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const google = () => screen.getByRole("region", { name: "Sincronização Google" });
const meet = () => screen.getByRole("region", { name: "Google Meet" });

describe("a ordem da gaveta do compromisso", () => {
  it("horário e situação ficam no cabeçalho, fora do corpo que rola", async () => {
    await abrir();
    const corpo = screen.getByTestId("compromisso-corpo");
    expect(corpo).not.toContainElement(screen.getByTestId("compromisso-horario"));
    expect(corpo).not.toContainElement(screen.getByText("Agendado"));
    expect(corpo).not.toContainElement(screen.getByRole("button", { name: "Fechar" }));
  });

  it("ao abrir, o foco vai para o título, não para o X", async () => {
    await abrir();
    expect(screen.getByRole("heading", { name: "Conversa de implantação" })).toHaveFocus();
  });

  it("conversa e contato vêm antes do Meet, e a sincronização em dia fica por último", async () => {
    await abrir();
    const conversa = screen.getByRole("link", { name: "Abrir conversa" });
    expect(conversa).toHaveAttribute("href", "/app/inbox/conversa");
    expect(vemAntes(conversa, meet())).toBe(true);
    expect(vemAntes(screen.getByTestId("compromisso-presenca"), google())).toBe(true);
  });

  it("sincronização travada sobe, e não desce sozinha quando o erro some", async () => {
    await abrir({ google_sync: { ...sync, error: "Conexão indisponível" } });
    expect(vemAntes(google(), meet())).toBe(true);
    client.setQueryData(["agenda", "detalhe", "appointment"], compromisso);
    await screen.findByText("Alterações sincronizadas.");
    expect(vemAntes(google(), meet())).toBe(true);
  });

  it("depois do horário, registrar a presença vem antes do Meet", async () => {
    await abrir({ starts_at: "2020-01-01T12:00:00Z", ends_at: "2020-01-01T13:00:00Z" });
    expect(vemAntes(screen.getByTestId("compromisso-presenca"), meet())).toBe(true);
  });
});

describe("sem agenda de destino, a tela aponta a saída", () => {
  it("oferece a configuração como ação e não promete um link que não está sendo criado", async () => {
    await abrir({ google_sync: { ...sync, pending: true, error: ERRO_SEM_AGENDA_DE_DESTINO } });
    const saidas = screen.getAllByRole("link", { name: "Configurar suas agendas" });
    expect(saidas).toHaveLength(1);
    expect(
      vemAntes(saidas[0]!, screen.getByRole("button", { name: "Tentar sincronizar novamente" })),
    ).toBe(true);
    expect(screen.queryByText("Criando link do Google Meet")).toBeNull();
    expect(meet()).toHaveTextContent(
      "O link só será criado depois que a sincronização com o Google for resolvida.",
    );
  });

  it("a frase reconhecida é a que o banco grava", () => {
    expect(readFileSync("supabase/baseline.sql", "utf8")).toContain(
      `google_sync_error='${ERRO_SEM_AGENDA_DE_DESTINO}'`,
    );
  });
});

describe("o X não cobre o título", () => {
  const classes = (el: Element) => el.className.split(/\s+/);

  it("a gaveta reserva a faixa do X e ocupa a largura toda no celular", () => {
    render(
      <Sheet open>
        <SheetContent>
          <SheetHeader data-testid="cabecalho">
            <SheetTitle>Título</SheetTitle>
          </SheetHeader>
        </SheetContent>
      </Sheet>,
    );
    expect(classes(screen.getByTestId("cabecalho"))).toContain("pr-8");
    expect(classes(screen.getByRole("dialog"))).toContain("w-full");
    // Anel só para quem navega por teclado: o foco inicial cai no X.
    expect(classes(screen.getByRole("button", { name: "Fechar" }))).not.toContain("focus:ring-2");
  });

  it("a janela reserva a faixa do X dos dois lados enquanto o título é centralizado", () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogHeader data-testid="cabecalho">
            <DialogTitle>Título</DialogTitle>
          </DialogHeader>
        </DialogContent>
      </Dialog>,
    );
    expect(classes(screen.getByTestId("cabecalho"))).toEqual(
      expect.arrayContaining(["px-6", "sm:pr-6"]),
    );
    expect(classes(screen.getByRole("button", { name: "Fechar" }))).not.toContain("focus:ring-2");
  });
});
