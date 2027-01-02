/** Encerrar por inatividade: a regra, a gravação do prazo e a varredura do cron. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { fechar } = vi.hoisted(() => ({ fechar: vi.fn() }));
vi.mock("@/app/api/v1/conversations/[id]/_handler", () => ({ fecharConversaHandler: fechar }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { encerrarInativas } from "@/app/api/v1/cron/encerrar-inatividade/route";
import { ApiError } from "@/lib/api/types";
import {
  clienteInativo,
  encerramentoPorInatividade,
  inatividadeEntradaSchema,
  proximaConfiguracao,
} from "@/lib/atendimento/encerramento-por-inatividade";

const AGORA = new Date("2027-01-10T12:00:00.000Z");
const ha = (min: number) => new Date(AGORA.getTime() - min * 60_000).toISOString();
const CONFIG = { ativo: true, minutos: 30, ligado_em: ha(1000) };

describe("a regra", () => {
  const nossa = (min: number, status = "delivered") => ({ direction: "outbound", status, sent_at: ha(min) });

  it("encerra só depois do prazo, contado da nossa última mensagem", () => {
    expect(clienteInativo(nossa(30), CONFIG, AGORA)).toBe(true);
    expect(clienteInativo(nossa(29), CONFIG, AGORA)).toBe(false);
  });

  it.each(["received", "read"])("cliente à espera de resposta (`%s`) não é inativo", (status) => {
    expect(clienteInativo({ direction: "inbound", status, sent_at: ha(500) }, CONFIG, AGORA)).toBe(false);
  });

  it.each(["failed", "queued", "sending"])("mensagem nossa em `%s` não conta como resposta", (status) => {
    expect(clienteInativo(nossa(500, status), CONFIG, AGORA)).toBe(false);
  });

  it("conversa parada desde antes de ligar fica de fora", () => {
    expect(clienteInativo(nossa(1001), CONFIG, AGORA)).toBe(false);
  });

  it("bloco ausente ou torto é desligado", () => {
    expect(encerramentoPorInatividade({})).toBeNull();
    expect(encerramentoPorInatividade({ encerramento_por_inatividade: { ativo: true, minutos: 1, ligado_em: null } })).toBeNull();
  });

  it("a entrada recusa prazo fora da faixa e `ligado_em` vindo da tela", () => {
    for (const minutos of [4, 10081, 5.5]) {
      expect(inatividadeEntradaSchema.safeParse({ ativo: true, minutos }).success).toBe(false);
    }
    expect(inatividadeEntradaSchema.safeParse({ ativo: true, minutos: 30, ligado_em: ha(9) }).success).toBe(false);
  });

  it("mudar o prazo preserva `ligado_em`; desligar e religar recomeça", () => {
    expect(proximaConfiguracao(CONFIG, { ativo: true, minutos: 60 }, AGORA).ligado_em).toBe(CONFIG.ligado_em);
    const desligada = proximaConfiguracao(CONFIG, { ativo: false, minutos: 60 }, AGORA);
    expect(desligada.ligado_em).toBeNull();
    expect(proximaConfiguracao(desligada, { ativo: true, minutos: 60 }, AGORA).ligado_em).toBe(AGORA.toISOString());
  });
});

// ─── A varredura ────────────────────────────────────────────────────────────

type Linha = Record<string, unknown>;
let banco: Record<string, Linha[]>;
/** Quantas consultas cada tabela recebeu. */
let consultas: Record<string, number>;

const valor = (l: Linha, caminho: string) =>
  caminho.split(/->>?/).reduce<unknown>((v, k) => (v as Linha | null | undefined)?.[k], l) ?? null;

/** PostgREST mínimo. Filtro que não está modelado estoura, não passa batido. */
function admin() {
  return {
    from(tabela: string) {
      consultas[tabela] = (consultas[tabela] ?? 0) + 1;
      let linhas = [...(banco[tabela] ?? [])];
      const filtrar = (f: (l: Linha) => boolean) => ((linhas = linhas.filter(f)), q);
      // O embed `messages(...)` da conversa: filtro, ordem e limite são dele.
      let embutidas = [...(banco.messages ?? [])];
      let limiteDoEmbed = Infinity;
      const doEmbed = (f: (l: Linha) => boolean) => ((embutidas = embutidas.filter(f)), q);
      const resolver = () =>
        tabela !== "conversations"
          ? linhas
          : linhas.map((l) => ({
              ...l,
              messages: embutidas.filter((m) => m.conversation_id === l.id).slice(0, limiteDoEmbed),
            }));
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) =>
          c.startsWith("messages.") ? doEmbed((m) => valor(m, c.slice(9)) === v) : filtrar((l) => valor(l, c) === v),
        in: (c: string, vs: unknown[]) => filtrar((l) => vs.includes(valor(l, c))),
        is: (c: string) => filtrar((l) => valor(l, c) === null),
        gt: (c: string, v: string) => filtrar((l) => String(valor(l, c)) > v),
        gte: (c: string, v: string) => filtrar((l) => String(valor(l, c)) >= v),
        lte: (c: string, v: string) => filtrar((l) => String(valor(l, c)) <= v),
        not: (c: string, op: string, v: unknown) => {
          if (op === "is" && v === null) return filtrar((l) => valor(l, c) !== null);
          if (op === "in") {
            const fora = String(v).slice(1, -1).split(",");
            return c.startsWith("messages.")
              ? doEmbed((m) => !fora.includes(String(valor(m, c.slice(9)))))
              : filtrar((l) => !fora.includes(String(valor(l, c))));
          }
          throw new Error(`not ${op} não modelado`);
        },
        or: (expr: string) => {
          const m = /^bot_silenced_until\.is\.null,bot_silenced_until\.lte\.(.+)$/.exec(expr);
          if (!m) throw new Error(`or não modelado: ${expr}`);
          return filtrar((l) => l.bot_silenced_until == null || String(l.bot_silenced_until) <= m[1]!);
        },
        order: (c: string, o: { ascending: boolean; referencedTable?: string }) => {
          (o.referencedTable ? embutidas : linhas).sort((a, b) => String(valor(a, c)).localeCompare(String(valor(b, c))) * (o.ascending ? 1 : -1));
          return q;
        },
        limit: (n: number, o?: { referencedTable?: string }) => {
          if (o?.referencedTable) limiteDoEmbed = n;
          else linhas = linhas.slice(0, n);
          return q;
        },
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: resolver(), error: null }).then(ok),
      };
      return q;
    },
  } as never;
}

const conversa = (id: string, extra: Linha = {}): Linha => ({
  id,
  organization_id: "org",
  contact_id: `contato-${id}`,
  status: "open",
  is_group: false,
  assigned_to_user_id: null,
  snooze_until: null,
  bot_silenced_until: null,
  service_revision: 3,
  last_inbound_at: ha(50),
  last_message_at: ha(40),
  contato_pessoal: false,
  assignee_kind: null,
  current_demanda_id: null,
  ...extra,
});
const resposta = (id: string, extra: Linha = {}): Linha => ({
  organization_id: "org",
  conversation_id: id,
  type: "text",
  direction: "outbound",
  status: "read",
  sent_at: ha(40),
  ...extra,
});
let descanso: Map<string, number>;
const rodar = (agora = AGORA) => encerrarInativas(admin(), "req", agora, descanso);
const fechadas = () => fechar.mock.calls.map((c) => c[2]);

beforeEach(() => {
  consultas = {};
  descanso = new Map();
  fechar.mockReset().mockResolvedValue({ already_closed: false });
  banco = {
    organizations: [{ id: "org", status: "active", settings: { encerramento_por_inatividade: CONFIG } }],
    conversations: [conversa("a")],
    messages: [resposta("a")],
  };
});

describe("a varredura", () => {
  it("encerra pela porta segura, ancorada no que leu", async () => {
    expect(await rodar()).toMatchObject({ encerradas: 1, falhas: 0 });
    expect(fechar).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ organization_id: "org" }),
      "a",
      { safeClose: true, expectedRevision: 3, expectedLastInboundAt: ha(50), porInatividade: { minutos: 30 } },
    );
  });

  it.each<[string, Linha]>([
    ["com atendente responsável", { assigned_to_user_id: "u" }],
    ["assumida por pessoa, ainda sem dono gravado", { assignee_kind: "user" }],
    ["em grupo", { is_group: true }],
    ["com lembrete", { snooze_until: ha(-60) }],
    ["à espera de uma pessoa", { bot_silenced_until: ha(-60) }],
    ["de contato pessoal", { contato_pessoal: true }],
    ["em que o cliente nunca escreveu", { last_inbound_at: null }],
    ["já encerrada", { status: "closed" }],
    ["parada desde antes de ligar", { last_message_at: ha(2000) }],
  ])("não encerra conversa %s", async (_nome, extra) => {
    banco.conversations = [conversa("a", extra)];
    await rodar();
    expect(fechar).not.toHaveBeenCalled();
  });

  it.each<[string, string, Linha]>([
    ["follow-up em andamento", "followup_enrollments", { contact_id: "contato-a", status: "waiting_reply" }],
    ["follow-up dormente", "followup_enrollments", { contact_id: "contato-a", status: "dormente" }],
    ["turno da IA na fila", "job_queue", { contact_id: "contato-a", status: "pending" }],
    ["mensagem agendada", "mensagens_agendadas", { conversation_id: "a", status: "agendada" }],
    ["caso em aberto", "agent_cases", { conversation_id: "a", status: "awaiting_lead" }],
    ["proposta em aberto", "crm_proposals", { conversation_id: "a", status: "enviada" }],
    ["tarefa em aberto", "crm_tasks", { contact_id: "contato-a", status: "pending" }],
    ["demanda com uma pessoa", "demandas", { id: "d", dono_kind: "humano", estado: "aberta", fechada_em: null }],
    ["retorno combinado", "cron_jobs", { contact_id: "contato-a", kind: "at", job_kind: "followup_turn", enabled: true }],
  ])("não encerra com %s", async (_nome, tabela, linha) => {
    banco.conversations = [conversa("a", { current_demanda_id: "d" })];
    banco[tabela] = [{ organization_id: "org", ...linha }];
    await rodar();
    expect(fechar).not.toHaveBeenCalled();
  });

  it("não encerra quando a última fala é do cliente; reação não conta como fala", async () => {
    banco.messages = [
      resposta("a", { sent_at: ha(45) }),
      resposta("a", { direction: "inbound", status: "received", sent_at: ha(42) }),
      resposta("a", { type: "reaction", sent_at: ha(40) }),
    ];
    await rodar();
    expect(fechar).not.toHaveBeenCalled();
  });

  it("pendência já resolvida não segura", async () => {
    banco.conversations = [conversa("a", { current_demanda_id: "d" })];
    const org = { organization_id: "org" };
    banco.crm_tasks = [{ ...org, contact_id: "contato-a", status: "done" }];
    banco.crm_proposals = [{ ...org, conversation_id: "a", status: "aceita" }];
    banco.demandas = [{ ...org, id: "d", dono_kind: "humano", estado: "resolvida", fechada_em: null }];
    expect(await rodar()).toMatchObject({ encerradas: 1 });
  });

  it("conversas que não podem ser encerradas não custam consulta por conversa", async () => {
    const ids = Array.from({ length: 90 }, (_, i) => `c${i}`);
    banco.conversations = ids.map((id) => conversa(id));
    banco.messages = ids.map((id, i) =>
      resposta(id, [{ direction: "inbound", status: "received" }, { status: "failed" }, {}][i % 3]),
    );
    banco.crm_tasks = ids.map((id) => ({ organization_id: "org", contact_id: `contato-${id}`, status: "pending" }));
    expect(await rodar()).toMatchObject({ examinadas: 90, encerradas: 0, recusadas: 0 });
    expect(fechar).not.toHaveBeenCalled();
    expect(Math.max(...Object.values(consultas))).toBe(1);
  });

  it("a conversa que falha descansa 30 minutos e depois é tentada de novo", async () => {
    fechar.mockRejectedValue(new Error("rede"));
    const em = (min: number) => new Date(AGORA.getTime() + min * 60_000);
    expect(await rodar()).toMatchObject({ falhas: 1 });
    expect(await rodar(em(25))).toMatchObject({ falhas: 0 });
    expect(await rodar(em(30))).toMatchObject({ falhas: 1 });
    expect(fechar).toHaveBeenCalledTimes(2);
  });

  it("a recusa (409) não descansa: a conversa volta na rodada seguinte", async () => {
    fechar.mockRejectedValueOnce(new ApiError(409, "conflict", undefined, "req", "mudou"));
    expect(await rodar()).toMatchObject({ recusadas: 1 });
    expect(await rodar()).toMatchObject({ encerradas: 1 });
  });

  it("opção desligada ou empresa suspensa: nada é varrido", async () => {
    banco.organizations = [
      { id: "org", status: "suspended", settings: { encerramento_por_inatividade: CONFIG } },
      { id: "org", status: "active", settings: { encerramento_por_inatividade: { ...CONFIG, ativo: false } } },
    ];
    expect(await rodar()).toMatchObject({ organizacoes: 0, encerradas: 0 });
    expect(fechar).not.toHaveBeenCalled();
  });

  it("recusa do banco (409) não é falha, erro é; nenhum dos dois para a varredura", async () => {
    banco.conversations = ["a", "b", "c"].map((id) => conversa(id));
    banco.messages = ["a", "b", "c"].map((id) => resposta(id));
    fechar
      .mockRejectedValueOnce(new ApiError(409, "conflict", undefined, "req", "mudou"))
      .mockRejectedValueOnce(new Error("rede"));
    expect(await rodar()).toMatchObject({ recusadas: 1, falhas: 1, encerradas: 1 });
  });

  it("passa da primeira página e respeita o teto de 30 por rodada", async () => {
    const ids = Array.from({ length: 150 }, (_, i) => `c${String(i).padStart(3, "0")}`);
    banco.conversations = ids.map((id) => conversa(id));
    // Só as 50 últimas (segunda página) têm resposta nossa.
    banco.messages = ids.slice(100).map((id) => resposta(id));
    expect(await rodar()).toMatchObject({ encerradas: 30 });
    expect(fechadas()[0]).toBe("c100");
  });
});
