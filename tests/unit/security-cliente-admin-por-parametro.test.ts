// @vitest-environment node
/**
 * EVIDÊNCIA DE SEGURANÇA — O TENANT NAS CONSULTAS QUE RECEBEM O CLIENTE ADMIN.
 *
 * O #5888 passou a prender ao `organization_id` consultas e escritas que já
 * recebiam um cliente de SERVIÇO por parâmetro (o caminho do MCP e os casos de
 * uso chamados por ele). A cerca estrutural
 * (`tests/unit/admin-client-exige-filtro-de-tenant.test.ts`) prova a FORMA: lê o
 * AST e cobra que a cadeia mencione o filtro. Ela não prova o COMPORTAMENTO —
 * que o valor aplicado é o da organização recebida e que a linha de outro
 * tenant não é alcançada.
 *
 * Este arquivo fecha essa metade. Cada caso roda a função REAL contra um cliente
 * administrativo falso que registra tabela, operação e a cadeia de filtros; as
 * asserções leem os filtros REGISTRADOS e, quando dá, também o efeito (linha de
 * outro tenant não é encontrada). Remover o `.eq("organization_id", …)` ou
 * trocar o valor reprova o caso.
 *
 * É evidência de regressão focada — não é resultado de scanner/SARIF nem
 * auditoria global. O banco é dublê de propósito: o alvo aqui é o filtro que o
 * código monta, não o RLS (que tem invariante próprio em `tests/invariants/`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: vi.fn(async () => "token-da-meta"),
  encryptWebhookSecret: vi.fn(async () => "cifrado"),
}));
vi.mock("@/lib/channels/meta/app", () => ({
  appDaMeta: vi.fn(async () => ({ appSecret: "segredo", verifyToken: "verify-do-banco" })),
}));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

// O INSERT condicionado da proposta vai pela porta SQL (`@/lib/db`), não pelo
// PostgREST — aqui a porta é dublada e o SQL/parâmetros são inspecionados.
const portaDoBanco = vi.hoisted(() => ({ queryOne: vi.fn() }));
vi.mock("@/lib/db", () => ({
  portaDaAplicacao: () => ({ queryOne: portaDoBanco.queryOne }),
}));

import { lerBaseUrlDaCredencial } from "@/lib/ai/credenciais/guardar";
import { registrarWebhookDaSessao } from "@/lib/channels/meta/webhook-da-sessao";
import { vencePropostasDeDado } from "@/lib/contacts/proposta-de-dado";
import { propoeReativacao } from "@/lib/leads/reactivation";

const ORG = "00000000-0000-4000-8000-00000000000a";
const OUTRA_ORG = "00000000-0000-4000-8000-00000000000b";
const SESSAO = "sessao-1";
const NUMERO = "111222333444555";
const WABA = "999888777666555";
const PATH_TOKEN = "tok-do-caminho";
const BASE = "https://crm.exemplo.com";
const CREDENCIAL = "credencial-1";
const LEAD = "lead-1";
const CONTATO = "contato-1";

type Linha = Record<string, unknown>;
type Operacao = "select" | "update" | "insert";

interface Filtro {
  tipo: "eq" | "is" | "lt";
  coluna: string;
  valor: unknown;
}

/** O que o dublê viu: a tabela, a operação, a representação e a cadeia de filtros. */
interface Chamada {
  tabela: string;
  operacao: Operacao;
  colunas: string | null;
  patch: Linha | null;
  filtros: Filtro[];
}

interface Estado {
  chamadas: Chamada[];
  linhas: Record<string, Linha[]>;
  proximaChave: number;
}

interface Banco extends Estado {
  cliente: ReturnType<typeof createAdminClient>;
}

const RESULTADO_VAZIO = { data: null, error: null } as const;

/**
 * A consulta falsa.
 *
 * Ela não é permissiva: `eq`/`is`/`lt` são ACUMULADOS e aplicados de verdade na
 * leitura, então um `select` sem o filtro de tenant devolve a linha do outro
 * tenant. É isso que faz o caso negativo morder.
 */
class Consulta implements PromiseLike<{ data: unknown; error: unknown }> {
  private readonly filtros: Filtro[] = [];
  private colunas: string | null = null;
  private umaSo = false;

  constructor(
    private readonly estado: Estado,
    private readonly tabela: string,
    private readonly operacao: Operacao,
    private readonly patch: Linha | null = null,
  ) {}

  select(colunas?: string): this {
    this.colunas = colunas ?? "";
    return this;
  }

  eq(coluna: string, valor: unknown): this {
    this.filtros.push({ tipo: "eq", coluna, valor });
    return this;
  }

  is(coluna: string, valor: unknown): this {
    this.filtros.push({ tipo: "is", coluna, valor });
    return this;
  }

  lt(coluna: string, valor: unknown): this {
    this.filtros.push({ tipo: "lt", coluna, valor });
    return this;
  }

  maybeSingle(): this {
    this.umaSo = true;
    return this;
  }

  single(): this {
    this.umaSo = true;
    return this;
  }

  private casa(linha: Linha): boolean {
    return this.filtros.every(({ tipo, coluna, valor }) => {
      const atual = linha[coluna] ?? null;
      if (tipo === "lt") return String(atual ?? "") < String(valor ?? "");
      return atual === valor;
    });
  }

  private executar(): { data: unknown; error: unknown } {
    this.estado.chamadas.push({
      tabela: this.tabela,
      operacao: this.operacao,
      colunas: this.colunas,
      patch: this.patch,
      filtros: this.filtros.map((f) => ({ ...f })),
    });

    if (this.operacao === "select") {
      const achadas = (this.estado.linhas[this.tabela] ?? []).filter((linha) => this.casa(linha));
      return { data: this.umaSo ? (achadas[0] ?? null) : achadas, error: null };
    }

    if (this.operacao === "update") {
      for (const linha of this.estado.linhas[this.tabela] ?? []) {
        if (this.casa(linha)) Object.assign(linha, this.patch);
      }
      return RESULTADO_VAZIO;
    }

    this.estado.proximaChave += 1;
    const nova: Linha = { id: `linha-${this.estado.proximaChave}`, ...(this.patch ?? {}) };
    const lista = this.estado.linhas[this.tabela] ?? [];
    lista.push(nova);
    this.estado.linhas[this.tabela] = lista;
    return { data: this.colunas === null ? null : nova, error: null };
  }

  then<R1 = { data: unknown; error: unknown }, R2 = never>(
    onfulfilled?: ((valor: { data: unknown; error: unknown }) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((motivo: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return Promise.resolve(this.executar()).then(onfulfilled, onrejected);
  }
}

function bancoFalso(linhas: Record<string, Linha[]> = {}): Banco {
  const estado: Estado = { chamadas: [], linhas, proximaChave: 0 };
  const cliente = {
    from: (tabela: string) => ({
      select: (colunas?: string) => new Consulta(estado, tabela, "select").select(colunas),
      update: (patch: Linha) => new Consulta(estado, tabela, "update", patch),
      insert: (patch: Linha) => new Consulta(estado, tabela, "insert", patch),
    }),
  } as unknown as ReturnType<typeof createAdminClient>;

  return { ...estado, cliente };
}

/** A chamada de uma tabela/operação; exige exatamente UMA, para o caso medir o caminho. */
function chamadaUnica(banco: Banco, tabela: string, operacao: Operacao): Chamada {
  const achadas = banco.chamadas.filter((c) => c.tabela === tabela && c.operacao === operacao);
  expect(achadas).toHaveLength(1);
  const [primeira] = achadas;
  if (!primeira) throw new Error(`esperava 1 ${operacao} em ${tabela}, achei ${achadas.length}`);
  return primeira;
}

function chamadasDe(banco: Banco, tabela: string, operacao: Operacao): Chamada[] {
  return banco.chamadas.filter((c) => c.tabela === tabela && c.operacao === operacao);
}

/** Todos os valores aplicados a uma coluna — a lista vazia é o filtro ausente. */
function valoresDe(chamada: Chamada, coluna: string): unknown[] {
  return chamada.filtros.filter((f) => f.coluna === coluna).map((f) => f.valor);
}

beforeEach(() => {
  // Duas chamadas à Graph API (inscrição na WABA e override do número): o alvo
  // aqui não é a Meta, é a escrita do desfecho depois dela.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }) as unknown as Response),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("registrarWebhookDaSessao — a escrita do desfecho presa ao tenant", () => {
  it("grava com o id da sessão E o organization_id recebido", async () => {
    const banco = bancoFalso({ channel_sessions: [{ id: SESSAO, organization_id: ORG }] });

    const desfecho = await registrarWebhookDaSessao({
      admin: banco.cliente,
      organizationId: ORG,
      channelSessionId: SESSAO,
      phoneNumberId: NUMERO,
      wabaId: WABA,
      tokenCifrado: "cifrado",
      webhookPathToken: PATH_TOKEN,
      base: BASE,
    });

    // Prova que a função real percorreu o caminho inteiro e chegou ao gravar.
    expect(desfecho).toMatchObject({ registrado: true, erro: null });

    const escrita = chamadaUnica(banco, "channel_sessions", "update");
    expect(valoresDe(escrita, "id")).toEqual([SESSAO]);
    expect(valoresDe(escrita, "organization_id")).toEqual([ORG]);
    expect(escrita.patch).toMatchObject({
      meta_webhook_override_uri: `${BASE}/api/v1/webhooks/meta/${PATH_TOKEN}`,
    });
  });

  it("o filtro carrega o organizationId do chamador, não uma constante", async () => {
    const banco = bancoFalso();

    await registrarWebhookDaSessao({
      admin: banco.cliente,
      organizationId: OUTRA_ORG,
      channelSessionId: "sessao-2",
      phoneNumberId: NUMERO,
      wabaId: WABA,
      tokenCifrado: "cifrado",
      webhookPathToken: PATH_TOKEN,
      base: BASE,
    });

    const escrita = chamadaUnica(banco, "channel_sessions", "update");
    expect(valoresDe(escrita, "id")).toEqual(["sessao-2"]);
    expect(valoresDe(escrita, "organization_id")).toEqual([OUTRA_ORG]);
  });

  it("uma sessão de outra organização permanece rigorosamente inalterada", async () => {
    const linhaEstrangeira = {
      id: SESSAO,
      organization_id: OUTRA_ORG,
      meta_webhook_override_uri: "https://outra.exemplo.com/webhook",
      meta_webhook_override_erro: "erro-da-outra-org",
      meta_webhook_override_em: "2026-12-01T10:00:00.000Z",
    };
    const banco = bancoFalso({
      channel_sessions: [
        { id: SESSAO, organization_id: ORG },
        linhaEstrangeira,
      ],
    });
    const snapshot = structuredClone(linhaEstrangeira);

    await registrarWebhookDaSessao({
      admin: banco.cliente,
      organizationId: ORG,
      channelSessionId: SESSAO,
      phoneNumberId: NUMERO,
      wabaId: WABA,
      tokenCifrado: "cifrado",
      webhookPathToken: PATH_TOKEN,
      base: BASE,
    });

    expect(banco.linhas.channel_sessions?.find((linha) => linha.organization_id === OUTRA_ORG)).toStrictEqual(
      snapshot,
    );
  });
});

describe("lerBaseUrlDaCredencial — o SELECT preso ao tenant", () => {
  const linhasDaCredencial = () => ({
    ai_provider_credentials: [
      { id: CREDENCIAL, organization_id: ORG, base_url: " https://llm.exemplo.com/v1 " },
    ],
  });

  it("lê a credencial pelo id E pela organização, e devolve o endereço gravado", async () => {
    const banco = bancoFalso(linhasDaCredencial());

    const url = await lerBaseUrlDaCredencial(banco.cliente, CREDENCIAL, ORG);

    expect(url).toBe("https://llm.exemplo.com/v1");

    const leitura = chamadaUnica(banco, "ai_provider_credentials", "select");
    expect(leitura.colunas).toContain("base_url");
    expect(valoresDe(leitura, "id")).toEqual([CREDENCIAL]);
    expect(valoresDe(leitura, "organization_id")).toEqual([ORG]);
  });

  it("organização diferente não encontra a credencial — o filtro é aplicado, não só escrito", async () => {
    const banco = bancoFalso(linhasDaCredencial());

    // O dublê devolve linhas filtradas: sem o `.eq("organization_id", …)` na
    // consulta real, a linha de ORG apareceria e a resposta seria a URL.
    await expect(lerBaseUrlDaCredencial(banco.cliente, CREDENCIAL, OUTRA_ORG)).resolves.toBeUndefined();
  });
});

describe("propoeReativacao — leituras presas ao tenant e insert condicionado com ela", () => {
  const bancoComNegocio = () =>
    bancoFalso({
      crm_leads: [{ id: LEAD, organization_id: ORG, contact_id: CONTATO, status: "open" }],
      crm_lead_reactivations: [],
    });

  it("lê o negócio e a proposta viva pela organização, e grava a proposta com ela", async () => {
    const banco = bancoComNegocio();
    portaDoBanco.queryOne.mockResolvedValue({ id: "proposta-1" });

    const proposta = await propoeReativacao(banco.cliente, {
      organizationId: ORG,
      leadId: LEAD,
      coldHours: 48,
    });

    expect(proposta).not.toBeNull();

    const leituraDoNegocio = chamadaUnica(banco, "crm_leads", "select");
    expect(valoresDe(leituraDoNegocio, "id")).toEqual([LEAD]);
    expect(valoresDe(leituraDoNegocio, "organization_id")).toEqual([ORG]);

    const leituraDaViva = chamadaUnica(banco, "crm_lead_reactivations", "select");
    expect(valoresDe(leituraDaViva, "lead_id")).toEqual([LEAD]);
    expect(valoresDe(leituraDaViva, "organization_id")).toEqual([ORG]);
    expect(valoresDe(leituraDaViva, "status")).toEqual(["pending"]);

    // O INSERT é o condicionado da porta SQL: negócio `open` do MESMO tenant,
    // com o organizationId e o leadId recebidos nos parâmetros vinculados.
    expect(chamadasDe(banco, "crm_lead_reactivations", "insert")).toHaveLength(0);
    const [sql, parametros] = portaDoBanco.queryOne.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("l.organization_id = $2::uuid");
    expect(sql).toContain("l.status = 'open'");
    expect(parametros.slice(0, 2)).toEqual([LEAD, ORG]);
  });

  it("negócio de OUTRA organização não vira proposta", async () => {
    const banco = bancoComNegocio();

    const proposta = await propoeReativacao(banco.cliente, {
      organizationId: OUTRA_ORG,
      leadId: LEAD,
      coldHours: 48,
    });

    expect(proposta).toBeNull();
    expect(chamadasDe(banco, "crm_lead_reactivations", "insert")).toHaveLength(0);
    expect(portaDoBanco.queryOne).not.toHaveBeenCalled();
  });
});

describe("vencePropostasDeDado — o UPDATE do vencimento preso ao tenant", () => {
  const AGORA = new Date("2026-12-08T12:00:00Z");
  const bancoComPropostaVencida = () =>
    bancoFalso({
      contact_field_proposals: [
        {
          id: "proposta-1",
          organization_id: ORG,
          contact_id: CONTATO,
          campo: "phone_number",
          status: "pending",
          expires_at: "2026-12-01T00:00:00.000Z",
        },
      ],
      organizations: [{ id: ORG, locale: "pt-BR" }],
      agent_inbox_items: [],
    });

  it("vence pela organização e mantém id e status pending no WHERE", async () => {
    const banco = bancoComPropostaVencida();

    const resultado = await vencePropostasDeDado(banco.cliente, ORG, AGORA);

    expect(resultado.vencidas).toBe(1);

    const leitura = chamadaUnica(banco, "contact_field_proposals", "select");
    expect(valoresDe(leitura, "organization_id")).toEqual([ORG]);
    expect(valoresDe(leitura, "status")).toEqual(["pending"]);

    const escrita = chamadaUnica(banco, "contact_field_proposals", "update");
    expect(valoresDe(escrita, "id")).toEqual(["proposta-1"]);
    expect(valoresDe(escrita, "organization_id")).toEqual([ORG]);
    expect(valoresDe(escrita, "status")).toEqual(["pending"]);
    expect(escrita.patch).toMatchObject({ status: "expired" });
  });

  it("proposta de OUTRA organização não é vencida", async () => {
    const banco = bancoComPropostaVencida();

    const resultado = await vencePropostasDeDado(banco.cliente, OUTRA_ORG, AGORA);

    expect(resultado.vencidas).toBe(0);
    expect(chamadasDe(banco, "contact_field_proposals", "update")).toHaveLength(0);
  });
});
