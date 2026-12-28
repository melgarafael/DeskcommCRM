/**
 * O lembrete da agenda por E-MAIL quando não dá pelo WhatsApp (migration 9800).
 *
 * Mesmo dublê de `lembrete-por-modelo-fora-da-janela.test.ts`: caminho real do cron, filtros
 * aplicados, transporte capturado.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  enviar: vi.fn(),
  email: vi.fn(),
  temEmail: vi.fn(),
  teto: vi.fn(),
  conversa: vi.fn(),
  janela: vi.fn(),
  audit: vi.fn(),
  rows: {} as Record<string, Array<Record<string, unknown>>>,
  erro: null as string | null,
  ordem: [] as string[],
}));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/email/envio-da-organizacao", async (original) => ({
  ...(await original<typeof import("@/lib/email/envio-da-organizacao")>()),
  enviarEmailDaOrganizacao: m.email,
  organizacaoEnviaEmail: m.temEmail,
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: m.teto }));
vi.mock("@/lib/branding/saida", async (original) => ({
  ...(await original<typeof import("@/lib/branding/saida")>()),
  marcaDaSaida: async () => ({ nome: "Clínica", logoUrl: null, accent: "#506d48", accentFg: "#ffffff" }),
}));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler: m.enviar }));
vi.mock("@/lib/automation/start-conversation", () => ({ ensureConversation: m.conversa }));
vi.mock("@/lib/automation/janela-do-canal", () => ({ adiarAteAJanelaAbrir: m.janela }));
vi.mock("@/lib/automation/throttle", () => ({ espacarEnvio: async () => {} }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async () => ({ data: 0, error: null }),
    from(table: string) {
      const filtros: Array<(r: Record<string, unknown>) => boolean> = [];
      let escrito: Record<string, unknown> | null = null;
      let inserido: Record<string, unknown> | null = null;
      let limite = Infinity;
      function resultado(unico = false) {
        if (m.erro === table) return { data: null, error: { message: "falha simulada" } };
        const rows = (m.rows[table] ?? [])
          .filter((r) => filtros.every((f) => f(r)))
          .slice(0, limite);
        if (escrito) {
          for (const r of rows) Object.assign(r, escrito);
          m.ordem.push(`update:${table}`);
        }
        if (inserido) {
          const novo = { id: `novo-${m.rows[table]?.length ?? 0}`, ...inserido };
          (m.rows[table] ??= []).push(novo);
          m.ordem.push(`insert:${table}`);
          return { data: novo, error: null };
        }
        return { data: unico ? (rows[0] ?? null) : rows, error: null };
      }
      const q = {
        select: () => q,
        eq(k: string, v: unknown) {
          if (!k.includes(".")) filtros.push((r) => r[k] === v);
          return q;
        },
        is(k: string, v: unknown) {
          filtros.push((r) => r[k] === v);
          return q;
        },
        in(k: string, v: unknown[]) {
          filtros.push((r) => v.includes(r[k]));
          return q;
        },
        not: () => q,
        gt: () => q,
        lte: () => q,
        order: () => q,
        or: () => q,
        limit(n: number) {
          limite = n;
          return q;
        },
        update(v: Record<string, unknown>) {
          escrito = v;
          return q;
        },
        insert(v: Record<string, unknown>) {
          inserido = v;
          return q;
        },
        maybeSingle: async () => resultado(true),
        then(r: (x: unknown) => unknown) {
          return Promise.resolve(resultado()).then(r);
        },
      };
      return q;
    },
  }),
}));
import { GET } from "@/app/api/v1/cron/agenda-reminder/route";
function linhas(tabela: string) {
  const rows = m.rows[tabela];
  if (!rows) throw new Error(`Fixture ausente: ${tabela}`);
  return rows;
}
function linha(tabela: string, indice = 0) {
  const row = linhas(tabela)[indice];
  if (!row) throw new Error(`Linha de fixture ausente: ${tabela}[${indice}]`);
  return row;
}
const rodar = () => GET(new Request("http://localhost/api/v1/cron/agenda-reminder") as never);
const reserva = () => linha("calendar_appointments");
const tipo = () => reserva().calendar_event_types as Record<string, unknown>;
const contato = () => linha("contacts");
const email = () => m.email.mock.calls.at(0)?.[2] as { to: string; subject: string; html: string; text: string };
const motivos = async (res: Response) =>
  ((await res.json()) as { data: { motivos: Record<string, number> } }).data.motivos;

beforeEach(() => {
  vi.clearAllMocks();
  m.erro = null;
  m.ordem = [];
  m.temEmail.mockResolvedValue(true);
  m.teto.mockResolvedValue({ allowed: true });
  m.janela.mockResolvedValue(null);
  m.email.mockImplementation(async () => {
    m.ordem.push("email");
    return { ok: true, id: "e1", via: "smtp" };
  });
  m.enviar.mockImplementation(async () => {
    m.ordem.push("enviar");
    return { id: "msg", status: "queued" };
  });
  m.conversa.mockImplementation(async (_a, _org, _contato, canal) => `conversa-${canal}`);
  m.rows = {
    organizations: [{ id: "org", timezone: "America/Sao_Paulo", locale: "pt-BR" }],
    calendar_appointments: [
      {
        id: "reserva",
        organization_id: "org",
        // `not null default 'local'` desde a 9392: o cron só lembra compromisso local.
        authority: "local",
        contact_id: "cliente",
        conversation_id: null,
        title: "Consulta de retorno",
        status: "confirmed",
        starts_at: new Date(Date.now() + 30 * 60_000).toISOString(),
        reminder_sent_offsets_minutes: [],
        reminder_sent_at: null,
        calendar_event_types: {
          name: "Consulta de retorno",
          reminder_enabled: true,
          reminder_minutes_before: 60,
          reminder_email_enabled: true,
        },
        organizations: { status: "active" },
      },
    ],
    contacts: [
      { id: "cliente", organization_id: "org", name: "Ana Teste", phone_number: "+5511900000000", is_blocked: false, email: "ana@example.com" },
    ],
    // A empresa não tem número nenhum.
    channel_sessions: [],
    conversations: [],
    agent_inbox_items: [],
  };
});

describe("sem WhatsApp, o lembrete sai por e-mail", () => {
  it("empresa sem número: manda ao e-mail do contato, carimba antes e não abre aviso", async () => {
    expect((await rodar()).status).toBe(200);
    expect(m.enviar).not.toHaveBeenCalled();
    expect(m.email).toHaveBeenCalledTimes(1);
    expect(email().to).toBe("ana@example.com");
    expect(email().subject).toContain("Consulta de retorno");
    expect(email().text).toContain("Ana");
    expect(m.ordem.indexOf("update:calendar_appointments")).toBeLessThan(m.ordem.indexOf("email"));
    expect(reserva().reminder_sent_offsets_minutes).toEqual([60]);
    expect(linhas("agent_inbox_items")).toHaveLength(0);
    expect(JSON.stringify(m.audit.mock.calls)).not.toContain("ana@example.com");
  });

  it("a rodada seguinte não manda de novo", async () => {
    await rodar();
    await rodar();
    expect(m.email).toHaveBeenCalledTimes(1);
  });

  it("contato sem telefone também recebe por e-mail", async () => {
    contato().phone_number = null;
    await rodar();
    expect(m.email).toHaveBeenCalledTimes(1);
  });

  it("contato pessoal sem telefone não recebe por e-mail", async () => {
    Object.assign(contato(), { phone_number: null, is_personal: true });
    const res = await rodar();
    expect(m.email).not.toHaveBeenCalled();
    expect(reserva().reminder_sent_offsets_minutes).toEqual([]);
    expect(await motivos(res)).toMatchObject({ sem_telefone: 1 });
  });

  it("com número que pode enviar, sai só pelo WhatsApp", async () => {
    m.rows.channel_sessions = [
      { id: "qr", organization_id: "org", provider: "waha", status: "WORKING", archived_at: null },
    ];
    await rodar();
    expect(m.enviar).toHaveBeenCalledTimes(1);
    expect(m.email).not.toHaveBeenCalled();
  });

  it.each([
    ["opção desligada no tipo", () => void (tipo().reminder_email_enabled = false)],
    ["contato sem e-mail", () => void (contato().email = null)],
    ["e-mail inválido", () => void (contato().email = "ana@")],
    ["sem envio configurado", () => void m.temEmail.mockResolvedValue(false)],
    ["contato pessoal", () => void (contato().is_personal = true)],
  ])("%s: nada sai, nada é carimbado e a equipe é avisada como antes", async (_caso, preparar) => {
    preparar();
    const res = await rodar();
    expect(m.email).not.toHaveBeenCalled();
    expect(reserva().reminder_sent_offsets_minutes).toEqual([]);
    expect(linhas("agent_inbox_items")).toHaveLength(1);
    expect(await motivos(res)).toMatchObject({ sem_canal: 1 });
  });

  it("falha ao ler o canal não vira e-mail: a próxima rodada tenta o número", async () => {
    m.erro = "channel_sessions";
    await rodar();
    expect(m.email).not.toHaveBeenCalled();
    expect(reserva().reminder_sent_offsets_minutes).toEqual([]);
  });

  it("teto de envios: não gasta o lembrete", async () => {
    m.teto.mockResolvedValue({ allowed: false });
    await rodar();
    expect(m.email).not.toHaveBeenCalled();
    expect(reserva().reminder_sent_offsets_minutes).toEqual([]);
  });

  it("provedor recusou: não repete e avisa a equipe", async () => {
    m.email.mockResolvedValue({ ok: false, error: "send_failed" });
    await rodar();
    await rodar();
    expect(m.email).toHaveBeenCalledTimes(1);
    expect(linha("agent_inbox_items").title).toBe("O lembrete por e-mail não foi enviado");
  });

  it("link ainda pendente não promete que chega pela conversa", async () => {
    Object.assign(reserva(), {
      location_kind: "google_meet",
      meeting_state: "pending",
      starts_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    await rodar();
    expect(email().text).not.toContain("chega por aqui");
  });
});

describe("reserva pelo chat do site: o visitante já pode ter fechado a janela", () => {
  const sessao = (id: string, provider: string) => ({
    id,
    organization_id: "org",
    provider,
    status: "WORKING",
    archived_at: null,
  });
  /** A reserva nasceu numa conversa daquele canal. */
  const reservaDaConversaDe = (canal: string) => {
    reserva().conversation_id = "conversa-da-reserva";
    m.rows.conversations = [
      {
        id: "conversa-da-reserva",
        organization_id: "org",
        contact_id: "cliente",
        channel_session_id: canal,
        last_inbound_at: new Date().toISOString(),
      },
    ];
  };
  const soPorEmail = () => {
    expect(m.email).toHaveBeenCalledTimes(1);
    expect(email().to).toBe("ana@example.com");
    expect(m.enviar).not.toHaveBeenCalled();
    expect(m.conversa).not.toHaveBeenCalled();
    expect(reserva().reminder_sent_offsets_minutes).toEqual([60]);
  };
  const soPeloCanal = (canal: string) => {
    expect(m.enviar).toHaveBeenCalledTimes(1);
    expect(m.conversa.mock.calls[0]?.[3]).toBe(canal);
    expect(m.email).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    m.rows.channel_sessions = [sessao("chat", "webchat")];
  });

  it("chat como único canal: sai um e-mail, nada no chat, com carimbo antes e auditoria", async () => {
    await rodar();
    soPorEmail();
    expect(m.ordem.indexOf("update:calendar_appointments")).toBeLessThan(m.ordem.indexOf("email"));
    expect(linhas("agent_inbox_items")).toHaveLength(0);
    expect(m.audit).toHaveBeenCalledWith(
      expect.objectContaining({ resourceId: "reserva", metadata: expect.objectContaining({ por: "email" }) }),
    );
  });

  it("reserva feita numa conversa do chat: idem", async () => {
    reservaDaConversaDe("chat");
    await rodar();
    soPorEmail();
  });

  it("empresa com WhatsApp ativo e reserva feita pelo chat: por e-mail", async () => {
    m.rows.channel_sessions = [sessao("qr", "waha"), sessao("chat", "webchat")];
    reservaDaConversaDe("chat");
    await rodar();
    soPorEmail();
  });

  it("a segunda rodada não reenvia, por caminho nenhum", async () => {
    await rodar();
    await rodar();
    soPorEmail();
  });

  it("a janela de envio do canal não segura o e-mail", async () => {
    m.janela.mockResolvedValue(new Date(Date.now() + 60 * 60_000));
    await rodar();
    soPorEmail();
    expect(m.janela).not.toHaveBeenCalled();
  });

  it("teto por hora: não gasta o lembrete nem cai para o chat", async () => {
    m.teto.mockResolvedValue({ allowed: false });
    await rodar();
    expect(m.email).not.toHaveBeenCalled();
    expect(m.enviar).not.toHaveBeenCalled();
    expect(reserva().reminder_sent_offsets_minutes).toEqual([]);
  });

  it("provedor recusou: a equipe é avisada e o chat não vira segunda tentativa", async () => {
    m.email.mockResolvedValue({ ok: false, error: "send_failed" });
    await rodar();
    await rodar();
    expect(m.email).toHaveBeenCalledTimes(1);
    expect(m.enviar).not.toHaveBeenCalled();
    expect(linha("agent_inbox_items").title).toBe("O lembrete por e-mail não foi enviado");
  });

  it.each([
    ["opção desligada no tipo", () => void (tipo().reminder_email_enabled = false)],
    ["contato sem e-mail", () => void (contato().email = null)],
    ["e-mail inválido", () => void (contato().email = "ana@")],
    ["sem envio configurado", () => void m.temEmail.mockResolvedValue(false)],
    ["chat escolhido no tipo", () => void (tipo().reminder_channel_session_id = "chat")],
  ])("%s: sai pelo chat", async (_caso, preparar) => {
    preparar();
    await rodar();
    soPeloCanal("chat");
  });

  it("WhatsApp ativo e reserva que não veio do chat: só pelo WhatsApp", async () => {
    m.rows.channel_sessions = [sessao("qr", "waha"), sessao("chat", "webchat")];
    await rodar();
    soPeloCanal("qr");
  });

  it.each(["waha", "twilio", "telegram"])("reserva numa conversa de %s: não muda", async (provider) => {
    m.rows.channel_sessions = [sessao("canal", provider)];
    reservaDaConversaDe("canal");
    await rodar();
    soPeloCanal("canal");
  });
});
