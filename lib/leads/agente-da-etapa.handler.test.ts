import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as passagem from "@/lib/agent-engine/agent/transferir-agente";
import { TransferenciaDeAgenteRecusada, transferirAgenteDaConversa } from "@/lib/agent-engine/agent/transferir-agente";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import type { EventRow } from "@/lib/event-log/dispatcher";
import { createAdminClient } from "@/lib/supabase/admin";

import { agenteDaEtapaHandler, ESPERA_ENTRE_TENTATIVAS_MS, TETO_DA_ESPERA_MS } from "./agente-da-etapa.handler";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: vi.fn() }));
vi.mock("@/lib/agent-engine/agent/transferir-agente", async (importOriginal) => ({
  ...(await importOriginal<typeof passagem>()),
  transferirAgenteDaConversa: vi.fn(),
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

type Conversa = {
  id: string;
  assignee_kind: string | null;
  assigned_to_user_id: string | null;
  bot_silenced_until: string | null;
};
const daIA = (id: string, extra: Partial<Conversa> = {}): Conversa => ({
  id,
  assignee_kind: null,
  assigned_to_user_id: null,
  bot_silenced_until: null,
  ...extra,
});

function banco(opcoes: {
  agenteDaEtapa?: string | null;
  lead?: { contact_id: string | null; status: string } | null;
  conversas?: Conversa[];
  turnoRodando?: boolean;
}) {
  const tabelas: Record<string, unknown> = {
    crm_stages: opcoes.agenteDaEtapa === undefined ? { agent_id: "agente-b" } : { agent_id: opcoes.agenteDaEtapa },
    crm_leads: opcoes.lead === undefined ? { contact_id: "contato", status: "open" } : opcoes.lead,
    conversations: opcoes.conversas ?? [daIA("conv-1")],
  };
  const filtros: Array<[string, string, unknown]> = [];
  const from = vi.fn((tabela: string) => {
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = (k: string, v: unknown) => (filtros.push([tabela, k, v]), q);
    q.in = (k: string, v: unknown) => (filtros.push([tabela, k, v]), q);
    q.maybeSingle = () => Promise.resolve({ data: tabelas[tabela], error: null });
    q.then = (ok: (x: unknown) => unknown) => Promise.resolve({ data: tabelas[tabela], error: null }).then(ok);
    return q;
  });
  vi.mocked(createAdminClient).mockReturnValue({ from } as never);
  const query = vi.fn(async () => ({ rows: opcoes.turnoRodando ? [{ "?column?": 1 }] : [] }));
  vi.mocked(getRequestPool).mockReturnValue({ query } as never);
  return { filtros, query };
}

const evento = (over: Partial<EventRow> = {}): EventRow => ({
  id: "ev",
  organization_id: "org-a",
  event_type: "lead.stage_changed",
  entity_kind: "lead",
  entity_id: "lead-1",
  payload: { from_stage_id: "etapa-1", to_stage_id: "etapa-2" },
  metadata: {},
  consumed_by: [],
  attempts: 0,
  created_at: new Date().toISOString(),
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("o agente da etapa passa a conversa quando o negócio entra nela (A15)", () => {
  it("etapa com agente: a conversa da IA passa para ele, pela passagem de sempre, com o motivo da regra", async () => {
    const { filtros } = banco({});
    vi.mocked(transferirAgenteDaConversa).mockResolvedValue({} as never);

    const r = await agenteDaEtapaHandler.handle(evento());

    expect(r).toMatchObject({ status: "ok", detail: "conversas_passadas:1" });
    expect(transferirAgenteDaConversa).toHaveBeenCalledWith(expect.anything(), {
      organizationId: "org-a",
      conversationId: "conv-1",
      agenteDestinoId: "agente-b",
      motivo: "regra_de_automacao",
      solicitadoPor: null,
    });
    // Leitura com o client de service role: toda consulta leva a organização.
    expect(filtros).toContainEqual(["crm_stages", "organization_id", "org-a"]);
    expect(filtros).toContainEqual(["conversations", "organization_id", "org-a"]);
  });

  it("etapa SEM agente não faz nada (o roteador decide, como sempre)", async () => {
    banco({ agenteDaEtapa: null });
    const r = await agenteDaEtapaHandler.handle(evento());
    expect(r).toMatchObject({ status: "skipped", detail: "etapa_sem_agente" });
    expect(transferirAgenteDaConversa).not.toHaveBeenCalled();
  });

  it("conversa com PESSOA ou com a IA silenciada não troca de agente", async () => {
    banco({
      conversas: [
        // Cada campo sozinho já basta: um não pode esconder a falta do outro.
        daIA("so-pelo-tipo", { assignee_kind: "user" }),
        daIA("so-pelo-usuario", { assigned_to_user_id: "u1" }),
        daIA("silenciada", { bot_silenced_until: "infinity" }),
        daIA("silencio-futuro", { bot_silenced_until: new Date(Date.now() + 3_600_000).toISOString() }),
      ],
    });
    const r = await agenteDaEtapaHandler.handle(evento());
    expect(r).toMatchObject({ status: "skipped", detail: "sem_conversa_com_a_ia" });
    expect(transferirAgenteDaConversa).not.toHaveBeenCalled();
  });

  it("silêncio que já venceu não conta: a IA volta a poder falar", async () => {
    banco({ conversas: [daIA("conv-1", { bot_silenced_until: new Date(Date.now() - 1000).toISOString() })] });
    vi.mocked(transferirAgenteDaConversa).mockResolvedValue({} as never);
    expect(await agenteDaEtapaHandler.handle(evento())).toMatchObject({ status: "ok" });
  });

  it("negócio ganho/perdido ou sem contato não recebe agente", async () => {
    banco({ lead: { contact_id: "contato", status: "lost" } });
    expect(await agenteDaEtapaHandler.handle(evento())).toMatchObject({ detail: "negocio_encerrado" });
    banco({ lead: { contact_id: null, status: "open" } });
    expect(await agenteDaEtapaHandler.handle(evento())).toMatchObject({ detail: "negocio_sem_contato" });
    expect(transferirAgenteDaConversa).not.toHaveBeenCalled();
  });

  it("toda recusa da passagem vira `skipped` com o código, nunca erro", async () => {
    banco({});
    vi.mocked(transferirAgenteDaConversa).mockRejectedValue(
      new TransferenciaDeAgenteRecusada("sem_roteador", "sem roteador"),
    );
    expect(await agenteDaEtapaHandler.handle(evento())).toMatchObject({
      status: "skipped",
      detail: "recusada:sem_roteador",
    });
  });

  it("falha de verdade (banco) vira `error`, para o dreno contar tentativa", async () => {
    banco({});
    vi.mocked(transferirAgenteDaConversa).mockRejectedValue(new Error("banco fora"));
    expect(await agenteDaEtapaHandler.handle(evento())).toMatchObject({ status: "error" });
  });

  it("evento sem etapa de destino ou na mesma etapa é ignorado", async () => {
    banco({});
    expect(await agenteDaEtapaHandler.handle(evento({ payload: {} }))).toMatchObject({ status: "skipped" });
    expect(
      await agenteDaEtapaHandler.handle(evento({ payload: { from_stage_id: "etapa-2", to_stage_id: "etapa-2" } })),
    ).toMatchObject({ detail: "mesma_etapa" });
  });
});

describe("espera o turno terminar — o fim do turno regrava o agente da conversa", () => {
  it("com turno do contato rodando: NÃO passa; devolve `retry` para daqui a 30 s", async () => {
    banco({ turnoRodando: true });
    const antes = Date.now();
    const r = await agenteDaEtapaHandler.handle(evento());
    expect(r).toMatchObject({ status: "retry", detail: "turno_em_andamento" });
    expect(Date.parse(r.retry_at!) - antes).toBeGreaterThanOrEqual(ESPERA_ENTRE_TENTATIVAS_MS - 1000);
    expect(transferirAgenteDaConversa).not.toHaveBeenCalled();
  });

  it("turno que não termina além do teto: desiste com `skipped`, não gira para sempre", async () => {
    banco({ turnoRodando: true });
    const velho = new Date(Date.now() - TETO_DA_ESPERA_MS - 1000).toISOString();
    expect(await agenteDaEtapaHandler.handle(evento({ created_at: velho }))).toMatchObject({
      status: "skipped",
      detail: "turno_nao_terminou",
    });
  });
});
