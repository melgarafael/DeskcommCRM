/**
 * R1 — `triggerHandoff` (o caminho de handoff do CRM: worker de sentimento,
 * tool MCP, worker legado) só passa bot→humano uma conversa que a IA PODERIA
 * estar atendendo agora. Numa conversa que o gate `allowlist` barra — cliente
 * antigo irritado dispara `low_sentiment` —, disparar mandaria "um humano vai te
 * atender" e mexeria no estado de uma conversa que nunca foi da IA.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const CONV = "44444444-4444-4444-8444-444444444444";
const ORG = "22222222-2222-4222-8222-222222222222";
const CONTACT = "66666666-6666-4666-8666-666666666666";

const avisarLeadDoCrm = vi.fn(async (..._a: unknown[]) => ({ avisado: true }));
const decidir = vi.fn();

vi.mock("@/lib/ai/handoff/aviso-ao-lead", () => ({ avisarLeadDoCrm: (...a: unknown[]) => avisarLeadDoCrm(...a) }));
vi.mock("@/lib/ai/elegibilidade/consulta-supabase", () => ({
  decidirElegibilidadeDaConversaViaSupabase: (...a: unknown[]) => decidir(...a),
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const updates: Array<Record<string, unknown>> = [];
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chain: any = {
      select: () => chain,
      update: (p: Record<string, unknown>) => {
        updates.push(p);
        return chain;
      },
      insert: () => chain,
      eq: () => chain,
      maybeSingle: () =>
        Promise.resolve({
          data: { id: CONV, organization_id: ORG, contact_id: CONTACT, last_handoff_at: null, last_handoff_reason: null },
          error: null,
        }),
      then: (r: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(r),
    };
    return {
      from: () => chain,
      rpc: () => Promise.resolve({ error: null }),
      channel: () => ({ send: () => Promise.resolve(), subscribe: () => ({}) }),
    };
  },
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(), isServiceRoleConfigured: () => false }));
const entregarAoDonoDoHandoff = vi.fn(async (..._a: unknown[]) => ({
  entregue: false,
  motivo: "sem_configuracao",
  descartes: [],
}));
vi.mock("@/lib/escalacao/destino-do-handoff", () => ({
  entregarAoDonoDoHandoff: (...a: unknown[]) => entregarAoDonoDoHandoff(...a),
}));

import { triggerHandoff } from "@/lib/ai/handoff/orchestrator";

beforeEach(() => {
  vi.clearAllMocks();
  updates.length = 0;
});

describe("triggerHandoff · gate de elegibilidade", () => {
  it("gate 'allowlist' + não autorizado (bloqueioPorAllowlist) → NÃO dispara, NÃO avisa, NÃO mexe na conversa", async () => {
    decidir.mockResolvedValue({ permite: false, motivo: "sem_autorizacao", bloqueioPorAllowlist: true });
    const r = await triggerHandoff({ conversationId: CONV, organizationId: ORG, reason: "low_sentiment", origem: "sentimento" });
    expect(r.triggered).toBe(false);
    expect(r.reason).toContain("nao_elegivel");
    expect(avisarLeadDoCrm).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0);
  });

  it("já duravelmente silenciada (conversa_silenciada) → NÃO re-dispara nem re-avisa", async () => {
    decidir.mockResolvedValue({ permite: false, motivo: "conversa_silenciada", bloqueioPorAllowlist: false });
    const r = await triggerHandoff({ conversationId: CONV, organizationId: ORG, reason: "low_confidence", origem: "legado_confianca" });
    expect(r.triggered).toBe(false);
    expect(avisarLeadDoCrm).not.toHaveBeenCalled();
  });

  it("erro ao ler elegibilidade → NÃO dispara (fail-closed, o evento re-tenta)", async () => {
    decidir.mockRejectedValue(new Error("db down"));
    const r = await triggerHandoff({ conversationId: CONV, organizationId: ORG, reason: "low_sentiment", origem: "sentimento" });
    expect(r.triggered).toBe(false);
    expect(r.reason).toBe("elegibilidade_indeterminada");
    expect(avisarLeadDoCrm).not.toHaveBeenCalled();
  });

  it("o silêncio herdado que o menu conduz chega à checagem, e só quando o menu o passa", async () => {
    decidir.mockResolvedValue({ permite: true, motivo: "autorizado", bloqueioPorAllowlist: false });
    await triggerHandoff({
      conversationId: CONV,
      organizationId: ORG,
      reason: "requested_human",
      origem: "runtime_nativo",
      silencioHerdadoDoMenu: "infinity",
    });
    expect(decidir.mock.calls[0]?.[1]).toMatchObject({ silencioIgnorado: "infinity" });
    // O passo que regrava o silêncio continua rodando: a linha sai `infinity`.
    expect(updates.some((u) => u.bot_silenced_until === "infinity")).toBe(true);

    decidir.mockClear();
    await triggerHandoff({ conversationId: CONV, organizationId: ORG, reason: "requested_human", origem: "legado_pedido" });
    expect(decidir.mock.calls[0]?.[1]).not.toHaveProperty("silencioIgnorado");
  });

  it("conversa elegível (permite) → segue: avisa o lead", async () => {
    decidir.mockResolvedValue({ permite: true, motivo: "autorizado", bloqueioPorAllowlist: false });
    const r = await triggerHandoff({ conversationId: CONV, organizationId: ORG, reason: "requested_human", origem: "legado_pedido" });
    expect(avisarLeadDoCrm).toHaveBeenCalledOnce();
    expect(r.triggered).toBe(true);
  });

  it("motivo teto_do_visitante_anonimo é aceito pelo vocabulário da passagem", async () => {
    // Se o motivo não estiver em MOTIVO_DA_PASSAGEM, o orchestrador não
    // reconheceria o teto do visitante anônimo como motivo válido.
    decidir.mockResolvedValue({ permite: true, motivo: "autorizado", bloqueioPorAllowlist: false });
    const r = await triggerHandoff({
      conversationId: CONV,
      organizationId: ORG,
      reason: "teto_do_visitante_anonimo",
      origem: "teto_de_gasto",
    });
    expect(avisarLeadDoCrm).toHaveBeenCalledOnce();
    expect(r.triggered).toBe(true);
  });
});

/**
 * #3804, item 3 de 04/11 — `pularEntregaAoDono` é o que deixa o `target_user_id`
 * da ferramenta MCP vencer o dono configurado. Ignorar a flag aqui é o defeito
 * original de volta: o dono recebe e o alvo pedido é descartado em silêncio.
 */
describe("triggerHandoff · entrega ao dono configurado", () => {
  beforeEach(() => {
    decidir.mockResolvedValue({ permite: true, motivo: "autorizado", bloqueioPorAllowlist: false });
  });

  it("sem a flag, a entrega ao dono é consultada", async () => {
    const r = await triggerHandoff({ conversationId: CONV, organizationId: ORG, reason: "requested_human", origem: "mcp_externo" });
    expect(r.triggered).toBe(true);
    expect(entregarAoDonoDoHandoff).toHaveBeenCalledOnce();
  });

  it("com `pularEntregaAoDono`, a entrega NÃO roda e o desfecho volta nulo", async () => {
    const r = await triggerHandoff({
      conversationId: CONV,
      organizationId: ORG,
      reason: "requested_human",
      origem: "mcp_externo",
      pularEntregaAoDono: true,
    });
    expect(r.triggered).toBe(true);
    expect(entregarAoDonoDoHandoff).not.toHaveBeenCalled();
    expect(r.entrega).toBeNull();
  });
});
