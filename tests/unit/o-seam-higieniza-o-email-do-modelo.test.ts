import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * O SEAM HIGIENIZA O E-MAIL — não basta a função saber.
 *
 * ═══ Por que este arquivo existe, separado do irmão ═════════════════════════
 *
 * `email-de-aterro-do-modelo-nao-vira-convite.test.ts` prova uma propriedade de
 * `higienizarEmailsDeAterro`: dado o schema e o payload, ela apaga a chave certa.
 * Uma função correta que ninguém chama não protege nada — o repo já catalogou
 * esse modo de falha no irmão do uuid (`o-seam-higieniza-o-uuid-do-modelo.test.ts`).
 *
 * Aqui a asserção é sobre a CADEIA INTEIRA: monta a ferramenta como o turno do
 * agente a monta (`pickToolsFromMcp`), executa `crm_book_appointment` com o
 * `guest_email` que o modelo mandou em produção (#6253), e lê o payload que
 * chegou ao handler de marcação. Se qualquer elo parar de higienizar, a recusa
 * `convidado_fora_da_equipe` dispara antes do handler — sobre um supabase vazio,
 * o teste quebra alto, não silenciosamente.
 */

vi.mock("@/lib/agenda/consulta", async (original) => {
  const real = await original<typeof import("@/lib/agenda/consulta")>();
  return { ...real, idDoTipoPorSlug: vi.fn() };
});
vi.mock("@/app/api/v1/agenda/agendamentos/_handler", async (original) => {
  const real = await original<typeof import("@/app/api/v1/agenda/agendamentos/_handler")>();
  return { ...real, marcarAgendamentoHandler: vi.fn() };
});
// O audit escreve no Supabase e não é o objeto desta medição.
vi.mock("@/lib/mcp/audit", () => ({ auditMcpToolCall: vi.fn().mockResolvedValue(undefined) }));
// O escopo de funil pergunta ao Supabase qual é o funil do negócio; com o
// supabase vazio ele responde "indisponivel" antes do handler. A medição aqui
// é a higiene do e-mail, não o escopo — liberada de propósito.
vi.mock("@/lib/leads/escopo-de-funil", async (original) => {
  const real = await original<typeof import("@/lib/leads/escopo-de-funil")>();
  return { ...real, podeChamarFerramenta: vi.fn().mockResolvedValue({ permitido: true }) };
});

const { idDoTipoPorSlug } = await import("@/lib/agenda/consulta");
const { marcarAgendamentoHandler } = await import("@/app/api/v1/agenda/agendamentos/_handler");
const { pickToolsFromMcp } = await import("@/lib/ai/runtime/tools");

const ATERRO = "paulo@example.com";
const BOM = "paulo@clinica.com.br";

/**
 * Supabase de mentira cuja equipe tem UM membro: `paulo@clinica.com.br`. O
 * controle do convite legítimo precisa de `convidadoEhDaEquipe` respondendo SIM
 * para o BOM atravessar; e, se a higiene quebrar, o aterro chega à mesma
 * pergunta com a resposta NÃO — recusa nomeada, não erro de protocolo.
 */
const supabaseDaEquipe = {
  from: () => ({
    select: () => ({
      eq: () => ({
        is: () => Promise.resolve({ data: [{ user_id: "u-1" }], error: null }),
      }),
    }),
  }),
  auth: {
    admin: {
      getUserById: async () => ({ data: { user: { email: BOM } }, error: null }),
    },
  },
} as never;

const TIPO = {
  id: "tipo-1",
  servicoLigado: false,
  requires_confirmation: false,
  service_booking_mode: "individual",
};

function montarTurno() {
  return pickToolsFromMcp({
    toolIds: ["crm_book_appointment"],
    auth: {
      organizationId: "org-1",
      role: "ai_operator",
      scopes: ["mcp:read", "mcp:write"],
      actor: { type: "ai_agent", id: "ag-1", role: "ai_operator" },
      apiTokenId: "tok-1",
    },
    ctx: {
      organizationId: "org-1",
      role: "ai_operator",
      actor: { type: "ai_agent", id: "ag-1", role: "ai_operator" },
      apiTokenId: "tok-1",
      requestId: "req-1",
      supabase: supabaseDaEquipe,
    },
    supabase: supabaseDaEquipe,
    pipelineIds: null,
    handoffToolEnabled: false,
  } as never);
}

async function executarMarcacao(
  guestEmail: string,
): Promise<Record<string, unknown> | undefined> {
  vi.mocked(idDoTipoPorSlug).mockResolvedValue(TIPO as never);
  vi.mocked(marcarAgendamentoHandler).mockResolvedValue({
    status: "confirmed",
    compromisso: { id: "apt-1" },
  } as never);

  const tools = montarTurno();
  const alvo = tools["crm_book_appointment"] as unknown as {
    execute: (a: unknown) => Promise<unknown>;
  };
  expect(alvo, "pickToolsFromMcp não montou crm_book_appointment").toBeTruthy();

  await alvo.execute({
    event_type_slug: "aula-experimental",
    starts_at: "2027-02-01T11:00:00.000Z",
    contact_id: "fb8061a5-27c0-4b13-9728-833b8f06828a",
    guest_email: guestEmail,
  });

  // O 3º argumento do handler é o payload do compromisso — é lá que o convite
  // chegaria. A recusa do convite vem ANTES dele: payload ausente = a chamada
  // bateu na recusa `convidado_fora_da_equipe` com a equipe de mentira.
  return vi.mocked(marcarAgendamentoHandler).mock.calls[0]?.[2] as
    | Record<string, unknown>
    | undefined;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("o seam do agente higieniza o e-mail de aterro", () => {
  it("o e-mail de aterro NÃO chega ao handler — a marcação segue sem convite", async () => {
    const payload = await executarMarcacao(ATERRO);

    expect(payload, "a recusa do convite comeu a chamada — o aterro passou").toBeTruthy();
    expect(payload).not.toHaveProperty("guest_email");
  });

  it("um convidado LEGÍTIMO atravessa intacto — a higiene não come dado bom", async () => {
    // O controle. Sem ele, uma higiene que apagasse `guest_email` sempre
    // satisfaria o caso acima e quebraria o convite a quem é da equipe.
    const payload = await executarMarcacao(BOM);

    expect(payload?.guest_email).toBe(BOM);
  });
});
