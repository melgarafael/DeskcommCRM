import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ConversationWithContact } from "@/hooks/inbox/useConversationsRealtime";

/**
 * A RELEITURA QUE FALHA NÃO APAGA O PAINEL QUE JÁ TINHA LIDO (#4508).
 *
 * ─── O relato ───────────────────────────────────────────────────────────────
 *
 * Instalação self-hosted com o REST lento: ao abrir ou trocar de conversa, o
 * painel lateral mostrava "Não consegui ler estes dados." em TODAS as seções —
 * mesmo quando ele já tinha lido aquele contato segundos antes e a única coisa
 * que falhou foi a releitura. Medido na `main` que este teste acompanha: o
 * `catch` do efeito zera `leads`, `orders`, `activities`, `demandas`, `fatos`,
 * `historico`, `anuncios` e `recusa_de_ofertas` sem olhar se o dado era DESTE
 * contato.
 *
 * ─── O que este arquivo prova ───────────────────────────────────────────────
 *
 *  1. releitura do MESMO contato que falha: o que estava na tela FICA, e um
 *     aviso diz que é leitura anterior (em vez de trocar tudo por erro);
 *  2. primeira leitura que falha: continua dizendo que não conseguiu ler —
 *     nada de esqueleto eterno nem de "não há negócios" mentindo;
 *  3. troca de CONTATO que falha: o painel do contato anterior NÃO aparece. O
 *     aviso de "leitura anterior" é do contato, não do componente — guardar por
 *     engano aqui mostraria o CRM de um cliente na conversa de outro.
 */

const ORG = "00000000-0000-4000-8000-0000000005bb";
const CONTATO = "c0000000-0000-4000-8000-0000000000b1";
const OUTRO_CONTATO = "c0000000-0000-4000-8000-0000000000b2";

const cenario = vi.hoisted(() => ({
  papel: "agent" as string,
  suporte: null as null | { access_mode: string },
  resumoFalha: false,
  get: vi.fn(),
}));

vi.mock("@/components/inbox/TarefasDaDemanda", () => ({ TarefasDaDemanda: () => null }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useModulosLigados: () => [],
  useAuth: () => ({
    user: { id: "u-eu", role: cenario.papel, support: cenario.suporte, is_platform_admin: false },
    activeOrg: { orgId: ORG, name: "Org", role: cenario.papel },
  }),
  usePermission: () => true,
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => cenario.get(...args),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/app/inbox",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock("@/hooks/pipelines/useDefaultPipeline", () => ({
  useDefaultPipeline: () => ({ data: null, isError: false, isLoading: false }),
}));
vi.mock("@/hooks/inbox/useConversationTags", () => ({
  useUpdateConversationTags: () => ({ mutate: vi.fn(), isPending: false }),
  useConversationTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: [] }),
}));
vi.mock("@/hooks/contacts/useUpdateContact", () => ({
  useUpdateContact: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/components/contacts/RoteirosDoContato", () => ({ RoteirosDoContato: () => null }));
vi.mock("@/components/contacts/CartaoDaCarteira", () => ({ CartaoDaCarteira: () => null }));

import { CRMSidePanel } from "@/components/inbox/CRMSidePanel";

function conversaDe(contactId: string, nome: string, dono: string | null) {
  return {
    id: `cv-${contactId}`,
    organization_id: ORG,
    contact_id: contactId,
    channel_session_id: "cs-1",
    status: "open",
    tags: [],
    assigned_to_user_id: dono,
    bot_silenced_until: null,
    service_revision: 1,
    current_demanda_id: null,
    last_inbound_at: "2026-11-14T12:00:00Z",
    unread_count_for_assignee: 0,
    channel_sessions: null,
    contacts: {
      id: contactId,
      display_name: nome,
      name: null,
      phone_number: "5585999998888",
      tags: [],
      is_anonymized: false,
    },
  } as unknown as ConversationWithContact;
}

cenario.get.mockImplementation(async (url?: string) => {
  if (String(url ?? "").includes("crm-summary")) {
    if (cenario.resumoFalha) throw new DOMException("A requisição não respondeu em 10000ms.", "TimeoutError");
    return {
      data: {
        leads: [
          {
            id: "lead-1",
            title: "Negócio do Zé",
            status: "open",
            value_cents: 150000,
            currency: "BRL",
            updated_at: "2026-11-14T12:00:00Z",
            pipeline_id: "p-1",
            custom_fields: null,
            field_defs: [],
            funil_nome: "Comercial",
            etapa_nome: "Novo",
          },
        ],
        orders: [],
        activities: [],
        demandas: [],
        fatos: [],
        historico: [],
        recusa_de_ofertas: null,
      },
    };
  }
  return { data: [] };
});

function montar(conversa: ConversationWithContact) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tela = (conv: ConversationWithContact) => (
    <QueryClientProvider client={qc}>
      <CRMSidePanel conversation={conv} />
    </QueryClientProvider>
  );
  const utils = render(tela(conversa));
  return { ...utils, rerenderCom: (conv: ConversationWithContact) => utils.rerender(tela(conv)) };
}

beforeEach(() => {
  cenario.papel = "agent";
  cenario.suporte = null;
  cenario.resumoFalha = false;
  cenario.get.mockClear();
});

describe("painel da conversa · releitura que falha (#4508)", () => {
  it("a releitura do MESMO contato avisa que está desatualizada e mantém o que já estava na tela", async () => {
    const painel = montar(conversaDe(CONTATO, "Oficina do Zé", null));
    // O título do negócio aparece no cartão em destaque (aba Resumo) E em
    // "Negócios recentes": o que se prende aqui é que o dado continua na tela.
    expect((await screen.findAllByText(/Negócio do Zé/)).length).toBeGreaterThan(0);

    // O REST passa a estourar e algo do MESMO contato pede releitura (aqui, o
    // dono da conversa mudou — uma das dependências do efeito).
    cenario.resumoFalha = true;
    painel.rerenderCom(conversaDe(CONTATO, "Oficina do Zé", "u-outro"));

    expect(await screen.findByTestId("painel-desatualizado")).toBeInTheDocument();
    // O dado lido antes CONTINUA na tela: é o que o operador estava usando.
    expect(screen.getAllByText(/Negócio do Zé/).length).toBeGreaterThan(0);
    expect(screen.queryByText("Não consegui ler estes dados.")).toBeNull();
  });

  it("CONTROLE — primeira leitura que falha continua dizendo que não conseguiu ler", async () => {
    cenario.resumoFalha = true;
    montar(conversaDe(CONTATO, "Oficina do Zé", null));

    expect((await screen.findAllByText("Não consegui ler estes dados.")).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("painel-desatualizado")).toBeNull();
  });

  it("CONTROLE — trocar de CONTATO com a leitura falhando não mostra o painel do anterior", async () => {
    const painel = montar(conversaDe(CONTATO, "Oficina do Zé", null));
    // O título do negócio aparece no cartão em destaque (aba Resumo) E em
    // "Negócios recentes": o que se prende aqui é que o dado continua na tela.
    expect((await screen.findAllByText(/Negócio do Zé/)).length).toBeGreaterThan(0);

    cenario.resumoFalha = true;
    painel.rerenderCom(conversaDe(OUTRO_CONTATO, "Padaria da Ana", null));

    expect((await screen.findAllByText("Não consegui ler estes dados.")).length).toBeGreaterThan(0);
    // O CRM do contato anterior NÃO pode aparecer na conversa de outro.
    expect(screen.queryAllByText(/Negócio do Zé/)).toHaveLength(0);
    expect(screen.queryByTestId("painel-desatualizado")).toBeNull();
  });

  it("voltar ao contato lido depois de a falha num OUTRO contato ter apagado o painel diz que não conseguiu ler", async () => {
    const painel = montar(conversaDe(CONTATO, "Oficina do Zé", null));
    // O título do negócio aparece no cartão em destaque (aba Resumo) E em
    // "Negócios recentes": o que se prende aqui é que o dado continua na tela.
    expect((await screen.findAllByText(/Negócio do Zé/)).length).toBeGreaterThan(0);

    cenario.resumoFalha = true;
    painel.rerenderCom(conversaDe(OUTRO_CONTATO, "Padaria da Ana", null));
    expect((await screen.findAllByText("Não consegui ler estes dados.")).length).toBeGreaterThan(0);

    painel.rerenderCom(conversaDe(CONTATO, "Oficina do Zé", null));
    expect((await screen.findAllByText("Não consegui ler estes dados.")).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("painel-desatualizado")).toBeNull();
  });
});
