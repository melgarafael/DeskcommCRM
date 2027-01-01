import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  argumentos,
  bancoFalso,
  operacao,
  type BancoFalso,
  type Cadeia,
  type Resposta,
} from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({ erro: vi.fn(), aviso: vi.fn(), auditorias: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/logger", () => ({ logger: { warn: h.aviso, error: h.erro, info: vi.fn() } }));
vi.mock("@/lib/audit", () => ({
  audit: async (entrada: Record<string, unknown>) => {
    h.auditorias.push(entrada);
  },
}));

import { confirmarPagamento, lerRecebimentoDoAviso } from "./confirmar";
import type { Recebimento } from "./registrar";

const ORG = "cccccccc-0000-4000-8000-000000000001";
const CONV = "cccccccc-0000-4000-8000-000000000002";
const LEAD = "cccccccc-0000-4000-8000-000000000004";
const REC = "cccccccc-0000-4000-8000-000000000005";
const ETAPA_GANHO = "cccccccc-0000-4000-8000-000000000007";
const ETAPA_ATUAL = "cccccccc-0000-4000-8000-000000000008";
const PIPELINE = "cccccccc-0000-4000-8000-000000000009";
const CONTATO = "cccccccc-0000-4000-8000-00000000000a";

const QUANDO = new Date("2026-10-27T12:00:00Z");

const pendente = (over: Partial<Recebimento> = {}): Recebimento => ({
  id: REC,
  organization_id: ORG,
  conversation_id: CONV,
  lead_id: LEAD,
  provedor: "infinitepay",
  external_id: null,
  valor_cents: 15000,
  moeda: "BRL",
  status: "pendente",
  pago_em: null,
  ...over,
});

interface Mundo {
  linhas: Recebimento[];
  cas: Resposta;
  moveu: Resposta;
  etapa: { id: string; name: string } | null;
  lead: {
    id: string;
    stage_id: string | null;
    pipeline_id: string | null;
    status: string;
    contact_id: string | null;
    custom_fields?: Record<string, unknown> | null;
  } | null;
  /** O status que a SEGUNDA leitura do negócio vê (a do fecho compartilhado). */
  statusNoFecho?: string;
  /** `crm_pipelines.settings` — é dele que a régua de campos obrigatórios lê. */
  settings: Record<string, unknown> | null;
  atividade: Resposta;
}

let m: Mundo;
let banco: BancoFalso;
let leiturasDoNegocio = 0;

function responder(c: Cadeia): Resposta {
  const op = operacao(c);
  if (c.tabela === "pagamento_recebimentos") {
    if (op === "update") return m.cas;
    return { data: m.linhas };
  }
  if (c.tabela === "crm_stages") return { data: m.etapa };
  if (c.tabela === "crm_leads") {
    if (op === "update") return m.moveu;
    leiturasDoNegocio += 1;
    if (leiturasDoNegocio > 1 && m.lead && m.statusNoFecho) return { data: { ...m.lead, status: m.statusNoFecho } };
    return { data: m.lead };
  }
  if (c.tabela === "crm_pipelines") return { data: { settings: m.settings } };
  if (c.tabela === "crm_lead_activities") return m.atividade;
  return {};
}

const cadeias = (tabela: string) => banco.cadeias.filter((c) => c.tabela === tabela);
const escritas = (tabela: string) => cadeias(tabela).filter((c) => operacao(c) !== "select");

beforeEach(() => {
  vi.clearAllMocks();
  h.auditorias = [];
  leiturasDoNegocio = 0;
  m = {
    linhas: [pendente()],
    cas: { data: [{ id: REC }] },
    moveu: { data: [{ id: LEAD }] },
    etapa: { id: ETAPA_GANHO, name: "Pago" },
    lead: { id: LEAD, stage_id: ETAPA_ATUAL, pipeline_id: PIPELINE, status: "open", contact_id: CONTATO },
    atividade: { data: null },
    settings: null,
  };
  banco = bancoFalso(responder);
});

/** O aviso de R$ 150,00 do pagamento `slug-123` no provedor. */
const pedido = (over: Partial<Recebimento> = {}, valorAvisadoCents: number | null = 15000) => ({
  recebimento: m.linhas[0] ? { ...m.linhas[0], ...over } : pendente(over),
  idNoProvedor: "slug-123",
  valorAvisadoCents,
  quando: QUANDO,
});

describe("confirmar o pagamento", () => {
  it("⭐ aviso válido: marca paga UMA vez, move o negócio e escreve uma linha na timeline", async () => {
    const r = await confirmarPagamento(banco.cliente as never, pedido());
    expect(r).toMatchObject({ ok: true, efeito: "pago" });
    if (!r.ok || r.efeito !== "pago") return;
    expect(r.recebimento.status).toBe("paga");
    expect(r.movido).toEqual({ moveu: true });

    // O compare-and-set: o filtro LEVA `status = 'pendente'` — é ele que faz a
    // segunda entrega não encontrar linha nenhuma.
    const cas = argumentos(cadeias("pagamento_recebimentos").find((c) => operacao(c) === "update")!, "update")?.[0];
    expect(cas).toMatchObject({ status: "paga", external_id: "slug-123" });
    const filtro = cadeias("pagamento_recebimentos").find((c) => operacao(c) === "update")!;
    expect(filtro.passos.filter((p) => p.metodo === "eq").map((p) => p.args)).toContainEqual(["status", "pendente"]);

    // A timeline: UMA linha de pagamento, com o tipo próprio e o valor.
    const linhas = cadeias("crm_lead_activities").map(
      (c) => argumentos(c, "insert")?.[0] as { type: string; reason: string; payload: { movimento: { moveu: boolean } } },
    );
    const atividades = linhas.find((l) => l.type === "payment_confirmed")!;
    expect(linhas.filter((l) => l.type === "payment_confirmed")).toHaveLength(1);
    expect(atividades.reason).toContain("Pagamento confirmado pelo aviso da InfinitePay");
    expect(atividades.payload.movimento.moveu).toBe(true);
  });

  it("⭐ evento REPETIDO (já pago): nada muda — sem update, sem etapa, sem segunda linha na timeline", async () => {
    m.linhas = [pendente({ status: "paga", pago_em: QUANDO.toISOString() })];
    const r = await confirmarPagamento(banco.cliente as never, pedido());
    expect(r).toEqual({ ok: true, efeito: "duplicado", status: "paga" });
    expect(escritas("pagamento_recebimentos")).toEqual([]);
    expect(escritas("crm_leads")).toEqual([]);
    expect(cadeias("crm_lead_activities")).toEqual([]);
  });

  it("⭐ CORRIDA: o compare-and-set atualiza zero linhas (outra entrega chegou antes) — nada acontece", async () => {
    m.cas = { data: [] };
    const r = await confirmarPagamento(banco.cliente as never, pedido());
    expect(r).toEqual({ ok: true, efeito: "duplicado", status: "paga" });
    expect(escritas("crm_leads")).toEqual([]);
    expect(cadeias("crm_lead_activities")).toEqual([]);
  });

  it("⭐ ganhar pelo pagamento é o MESMO fecho do botão Ganhar: grava a etapa de ganho, a linha de encerramento e a auditoria `lead.won`", async () => {
    const r = await confirmarPagamento(banco.cliente as never, pedido());
    expect(r.ok && r.efeito === "pago" && r.movido).toEqual({ moveu: true });
    const patch = argumentos(escritas("crm_leads")[0]!, "update")?.[0] as { stage_id: string };
    expect(patch.stage_id).toBe(ETAPA_GANHO);
    const tipos = cadeias("crm_lead_activities").map((c) => (argumentos(c, "insert")?.[0] as { type: string }).type);
    expect(tipos).toContain("demand_closed");
    expect(h.auditorias).toContainEqual(
      expect.objectContaining({ action: "lead.won", organizationId: ORG, resourceId: LEAD, actorUserId: null }),
    );
  });

  it("⭐ a RÉGUA de campos obrigatórios vale também aqui: funil exige campo ao ganhar, o pagamento vale e o card NÃO anda", async () => {
    m.settings = {
      fields: [{ key: "nota_fiscal", label: "Nota fiscal", type: "text", obrigatorio_em: { ao_ganhar: true } }],
    };
    const r = await confirmarPagamento(banco.cliente as never, pedido());
    expect(r).toMatchObject({ ok: true, efeito: "pago" });
    if (!r.ok || r.efeito !== "pago") return;
    expect(r.recebimento.status).toBe("paga");
    expect(r.movido).toMatchObject({ moveu: false, motivo: "campos_obrigatorios" });
    expect(JSON.stringify(r.movido)).toContain("Nota fiscal");
    expect(escritas("crm_leads")).toEqual([]);
    expect(h.auditorias.filter((a) => a.action === "lead.won")).toEqual([]);
    // A timeline diz POR QUE o card ficou: sem isso o vendedor vê "pago" e o card parado.
    const linha = cadeias("crm_lead_activities")
      .map((c) => argumentos(c, "insert")?.[0] as { type: string; reason: string })
      .find((l) => l.type === "payment_confirmed")!;
    expect(linha.reason).toContain("Nota fiscal");
  });

  it("motivo de ganho exigido pelo funil também segura o card (a mesma régua do botão)", async () => {
    m.settings = { won_reason_required: true };
    const r = await confirmarPagamento(banco.cliente as never, pedido());
    expect(r.ok && r.efeito === "pago" && r.movido).toMatchObject({ moveu: false, motivo: "campos_obrigatorios" });
    expect(escritas("crm_leads")).toEqual([]);
  });

  it("alguém ganhou o negócio entre a nossa leitura e o fecho: `ja_esta_la`, nada reescrito", async () => {
    m.statusNoFecho = "won";
    const r = await confirmarPagamento(banco.cliente as never, pedido());
    expect(r.ok && r.efeito === "pago" && r.movido).toEqual({ moveu: false, motivo: "ja_esta_la" });
    expect(escritas("crm_leads")).toEqual([]);
  });

  it("⭐ humano PERDEU o negócio entre a nossa leitura e o fecho: `conflito_humano`, e o desfecho dele vence", async () => {
    m.statusNoFecho = "lost";
    const r = await confirmarPagamento(banco.cliente as never, pedido());
    expect(r.ok && r.efeito === "pago" && r.movido).toEqual({ moveu: false, motivo: "conflito_humano" });
    expect(escritas("crm_leads")).toEqual([]);
    expect(h.auditorias.filter((a) => a.action === "lead.won")).toEqual([]);
  });

  it("⭐ humano mexeu no card entre a leitura e a escrita: `conflito_humano`, e a decisão dele vence", async () => {
    m.moveu = { data: [] };
    const r = await confirmarPagamento(banco.cliente as never, pedido());
    expect(r.ok && r.efeito === "pago" && r.movido).toEqual({ moveu: false, motivo: "conflito_humano" });
    // O update leva o estado LIDO no filtro — é a trava otimista: etapa de origem e negócio aberto.
    const upd = cadeias("crm_leads").find((c) => operacao(c) === "update")!;
    const eqs = upd.passos.filter((p) => p.metodo === "eq").map((p) => p.args);
    expect(eqs).toContainEqual(["stage_id", ETAPA_ATUAL]);
    expect(eqs).toContainEqual(["status", "open"]);
    expect(h.auditorias.filter((a) => a.action === "lead.won")).toEqual([]);
  });

  it("funil SEM etapa de ganho: não move (estado legítimo, não erro)", async () => {
    m.etapa = null;
    const r = await confirmarPagamento(banco.cliente as never, pedido());
    expect(r.ok && r.efeito === "pago" && r.movido).toEqual({ moveu: false, motivo: "sem_etapa_de_ganho" });
    expect(escritas("crm_leads")).toEqual([]);
  });

  it("negócio já encerrado (ganho ou perdido): não reescreve o desfecho", async () => {
    m.lead!.status = "lost";
    const r = await confirmarPagamento(banco.cliente as never, pedido());
    expect(r.ok && r.efeito === "pago" && r.movido).toEqual({ moveu: false, motivo: "negocio_encerrado" });
    expect(escritas("crm_leads")).toEqual([]);
  });

  it("sem negócio vinculado: marca pago e não escreve timeline (não há negócio onde escrever)", async () => {
    m.linhas = [pendente({ lead_id: null })];
    const r = await confirmarPagamento(banco.cliente as never, pedido());
    expect(r.ok && r.efeito === "pago" && r.movido).toEqual({ moveu: false, motivo: "sem_negocio" });
    expect(cadeias("crm_leads")).toEqual([]);
    expect(cadeias("crm_lead_activities")).toEqual([]);
  });

  it("falha ao gravar o ganho: `falha_de_escrita`, e o pagamento continua pago", async () => {
    m.moveu = { error: { code: "XX000", message: "queda" } };
    const r = await confirmarPagamento(banco.cliente as never, pedido());
    expect(r.ok && r.efeito === "pago" && r.movido).toEqual({ moveu: false, motivo: "falha_de_escrita" });
    expect(h.aviso).toHaveBeenCalled();
  });

  it("falha ao marcar o pagamento: 500 (o provedor reentrega) e nada mais é escrito", async () => {
    m.cas = { error: { code: "42501", message: "rls" } };
    const r = await confirmarPagamento(banco.cliente as never, pedido());
    expect(r).toMatchObject({ ok: false, status: 500 });
    expect(cadeias("crm_lead_activities")).toEqual([]);
  });


  it.each([
    [100, "a_menor"],
    [20_000, "a_maior"],
  ])("⭐ valor do aviso DIFERENTE do registrado (%i): fica a conferir com o que entrou, e o negócio não fecha", async (valor, motivo) => {
    const r = await confirmarPagamento(banco.cliente as never, pedido({}, valor));
    expect(r).toMatchObject({ ok: true, efeito: "a_conferir", recebimento: { status: "a_conferir" } });
    expect(argumentos(escritas("pagamento_recebimentos")[0]!, "update")![0]).toMatchObject({ status: "a_conferir", valor_pago_cents: valor, conferir_motivo: motivo });
    expect(escritas("crm_leads")).toEqual([]);
    expect(escritas("agent_inbox_items")).toHaveLength(1);
    // Aviso sem releitura não vira venda, automação nem follow-up.
    expect(cadeias("vendas_registradas")).toEqual([]);
  });

  it("⭐ aviso SEM valor não prova nada: nada marcado", async () => {
    const r = await confirmarPagamento(banco.cliente as never, pedido({}, null));
    expect(r).toEqual({ ok: true, efeito: "valor_divergente" });
    expect(escritas("pagamento_recebimentos")).toEqual([]);
  });

  it("o mesmo pagamento do provedor já confirmou OUTRO recebimento (índice único): nada mais acontece", async () => {
    m.cas = { error: { code: "23505", message: "duplicate key" } };
    const r = await confirmarPagamento(banco.cliente as never, pedido());
    expect(r).toEqual({ ok: true, efeito: "id_ja_usado" });
    expect(escritas("crm_leads")).toEqual([]);
    expect(cadeias("crm_lead_activities")).toEqual([]);
  });
});

describe("achar o recebimento do aviso", () => {
  it("⭐ pelo id que veio NA URL e pelo provedor — nunca por um dado que outra empresa escreve", async () => {
    m.linhas = [pendente()];
    banco = bancoFalso(() => ({ data: { ...pendente(), aviso_token_hash: "a".repeat(64) } }));
    const r = await lerRecebimentoDoAviso(banco.cliente as never, "infinitepay", REC);
    expect(r).toMatchObject({ ok: true, recebimento: { id: REC, aviso_token_hash: "a".repeat(64) } });
    const leitura = banco.cadeias[0]!;
    const eqs = leitura.passos.filter((p) => p.metodo === "eq").map((p) => p.args);
    expect(eqs).toEqual([
      ["id", REC],
      ["provedor", "infinitepay"],
    ]);
  });

  it("banco que não respondeu: `ok: false` (a rota devolve 500 e o provedor reentrega)", async () => {
    banco = bancoFalso(() => ({ error: { code: "XX000", message: "queda" } }));
    expect(await lerRecebimentoDoAviso(banco.cliente as never, "infinitepay", REC)).toEqual({ ok: false });
  });
});
