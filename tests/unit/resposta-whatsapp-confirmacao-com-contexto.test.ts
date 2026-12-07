import { beforeEach, describe, expect, it, vi } from "vitest";

import { consumirComResultado } from "@/lib/escalacao/resposta-whatsapp-ao-caso";
import { limparCacheDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";

const ORG = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const PHONE = "+5511987654321";
const CASE = "02920000-5555-4000-8000-000000000001";
const CONTATO = "44444444-4444-4444-8444-444444444444";

const mocks = vi.hoisted(() => ({
  send: vi.fn(async (_org: string, _canal: unknown, _destino: unknown, _body: string) => ({
    externalId: "sent-ack",
  })),
  decide: vi.fn(async () => ({ liberado: true as const })),
  register: vi.fn(async () => undefined),
  config: vi.fn(async () => true),
  resolve: vi.fn(async () => ({ to: "+5511987654321" })),
  audit: vi.fn(async () => undefined),
}));

vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));

vi.mock("@/lib/escalacao/aviso-ao-suporte.handler", () => ({
  criarTransporteDoAviso: async () => ({
    configurado: mocks.config,
    resolveDestino: mocks.resolve,
    envia: mocks.send,
  }),
}));
vi.mock("@/lib/agent-engine/pacing/ledger-supabase", () => ({
  criarPacingDoCanal: async () => ({ decide: mocks.decide, registraEnvio: mocks.register }),
}));

type Cenario = {
  /** Resultado devolvido pela RPC do caso. */
  result?: string;
  /** Linha de `agent_cases` (assunto = título do negócio, senão o título do caso). */
  caso?: { title?: string | null; source?: string | null; lead?: { title?: string | null; contact_id?: string | null } | null } | null;
  /** Linha de `contacts`. */
  contato?: { name?: string | null; display_name?: string | null } | null;
  /** Faz a leitura do caso explodir, como um PostgREST fora do ar. */
  erroNoCaso?: boolean;
  /** `organizations.locale`. */
  locale?: string;
};

function db(cenario: Cenario = {}) {
  const cfg = {
    telefone_destino: PHONE,
    destino_jid: null,
    resposta_whatsapp_habilitada: true,
    channel_session_id: SESSION,
  };
  const rpc = vi.fn(async (..._args: unknown[]) => ({
    data: cenario.result ?? "accepted",
    error: null,
  }));
  const from = vi.fn((table: string) => {
    const builder: Record<string, unknown> = {};
    builder.select = () => builder;
    builder.eq = () => builder;
    builder.update = () => builder;
    builder.maybeSingle = async () => {
      if (table === "config_aviso_de_caso") return { data: cfg, error: null };
      if (table === "agent_cases") {
        if (cenario.erroNoCaso) return { data: null, error: { message: "postgrest fora do ar" } };
        return { data: cenario.caso ?? null, error: null };
      }
      if (table === "contacts") return { data: cenario.contato ?? null, error: null };
      if (table === "organizations") return { data: { locale: cenario.locale ?? null }, error: null };
      return { data: null, error: null };
    };
    builder.then = (resolve: (x: unknown) => unknown) => resolve({ error: null });
    return builder;
  });
  return { rpc, from, db: { rpc, from } as never };
}

function entry(text: string) {
  return {
    organizationId: ORG,
    channelSessionId: SESSION,
    identidade: { kind: "phone" as const, phone: PHONE, lid: null },
    direction: "inbound" as const,
    texto: text,
    externalId: "msg-1",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  limparCacheDoNumeroInterno();
  mocks.decide.mockResolvedValue({ liberado: true });
  mocks.send.mockResolvedValue({ externalId: "sent-ack" });
});

describe("confirmação do comando com contexto do caso", () => {
  it("cita o cliente e o assunto ao registrar a orientação", async () => {
    const { db: client } = db({
      caso: { title: "Caso do desconto", lead: { title: "Desconto na escola", contact_id: CONTATO } },
      contato: { name: "João", display_name: "João do Zap" },
    });
    const resultado = await consumirComResultado(client, entry(`RESPONDER ${CASE} Autorizado o desconto de 10%.`));
    expect(resultado).toEqual({ consumed: true, result: "accepted" });
    expect(mocks.send).toHaveBeenCalledWith(
      ORG,
      expect.objectContaining({ id: SESSION }),
      { to: PHONE },
      "Orientação registrada no caso de João — Desconto na escola. A IA continuará o atendimento.",
    );
  });

  it("usa a frase de pedido de informação quando a decisão é PERGUNTAR", async () => {
    const { db: client } = db({
      caso: { title: "Caso do desconto", lead: { title: "Desconto na escola", contact_id: CONTATO } },
      contato: { name: "João", display_name: null },
    });
    await consumirComResultado(client, entry(`PERGUNTAR ${CASE} Qual escola ele frequenta?`));
    expect(mocks.send).toHaveBeenCalledWith(
      ORG,
      expect.objectContaining({ id: SESSION }),
      { to: PHONE },
      "Pedido de informação registrado no caso de João — Desconto na escola. A IA vai perguntar ao cliente.",
    );
  });

  it("cai no título do caso quando o negócio não tem título", async () => {
    const { db: client } = db({
      caso: { title: "Cliente pediu desconto", lead: { title: null, contact_id: CONTATO } },
      contato: { name: "João", display_name: null },
    });
    await consumirComResultado(client, entry(`RESPONDER ${CASE} Autorizado.`));
    expect(mocks.send).toHaveBeenCalledWith(
      ORG,
      expect.objectContaining({ id: SESSION }),
      { to: PHONE },
      "Orientação registrada no caso de João — Cliente pediu desconto. A IA continuará o atendimento.",
    );
  });

  it("não inventa nome técnico nem assunto: sem contexto legível, mantém a frase genérica", async () => {
    const { db: client } = db({
      caso: { title: null, lead: { title: "   ", contact_id: CONTATO } },
      contato: { name: "Contato 5511999", display_name: "5511999888777@c.us" },
    });
    await consumirComResultado(client, entry(`RESPONDER ${CASE} Autorizado.`));
    expect(mocks.send).toHaveBeenCalledWith(
      ORG,
      expect.objectContaining({ id: SESSION }),
      { to: PHONE },
      "Recebido. A IA vai seguir com o cliente.",
    );
  });

  it("cita só o primeiro nome do cliente, como o aviso de caso", async () => {
    const { db: client } = db({
      caso: { title: null, lead: { title: "Desconto na escola", contact_id: CONTATO } },
      contato: { name: "João Pedro da Silva", display_name: null },
    });
    await consumirComResultado(client, entry(`RESPONDER ${CASE} Autorizado.`));
    expect(mocks.send.mock.calls.at(-1)?.[3]).toBe(
      "Orientação registrada no caso de João — Desconto na escola. A IA continuará o atendimento.",
    );
  });

  it("limpa o assunto pela mesma régua do aviso antes de citar", async () => {
    const { db: client } = db({
      caso: {
        title: null,
        lead: { title: "Desconto *urgente* banco.example/paga 529.982.247-25", contact_id: CONTATO },
      },
      contato: { name: "João", display_name: null },
    });
    await consumirComResultado(client, entry(`RESPONDER ${CASE} Autorizado.`));
    expect(mocks.send.mock.calls.at(-1)?.[3]).toBe(
      "Orientação registrada no caso de João — Desconto urgente. A IA continuará o atendimento.",
    );
  });

  it("não usa o título fixo do caso de fail-safe como assunto", async () => {
    const { db: client } = db({
      caso: { title: "IA prometeu e não cumpriu", source: "guardrail_autofallback", lead: { title: null, contact_id: CONTATO } },
      contato: { name: "João", display_name: null },
    });
    await consumirComResultado(client, entry(`RESPONDER ${CASE} Autorizado.`));
    expect(mocks.send.mock.calls.at(-1)?.[3]).toBe(
      "Orientação registrada no caso de João. A IA continuará o atendimento.",
    );
  });

  it("em espanhol, preenche cliente e assunto sem deixar placeholder", async () => {
    const { db: client } = db({
      locale: "es",
      caso: { title: null, lead: { title: "Desconto na escola", contact_id: CONTATO } },
      contato: { name: "João", display_name: null },
    });
    await consumirComResultado(client, entry(`PERGUNTAR ${CASE} Qual escola?`));
    const enviado = mocks.send.mock.calls.at(-1)?.[3] as string;
    expect(enviado).toBe(
      "Solicitud de información registrada en el caso de João — Desconto na escola. La IA preguntará al cliente.",
    );
    expect(enviado).not.toMatch(/[{}]/);
  });

  it("achata o rótulo em uma linha só antes de citar", async () => {
    const { db: client } = db({
      caso: { title: "Desconto\nna\tescola", lead: { title: null, contact_id: CONTATO } },
      contato: { name: "João\nSilva", display_name: null },
    });
    await consumirComResultado(client, entry(`RESPONDER ${CASE} Autorizado.`));
    const enviado = mocks.send.mock.calls.at(-1)?.[3] as string;
    expect(enviado).toBe(
      "Orientação registrada no caso de João — Desconto na escola. A IA continuará o atendimento.",
    );
    expect(enviado).not.toMatch(/[\r\n\t]/);
  });

  it("confirma mesmo quando a leitura do contexto falha", async () => {
    const { db: client } = db({ erroNoCaso: true });
    const resultado = await consumirComResultado(client, entry(`RESPONDER ${CASE} Autorizado.`));
    expect(resultado).toEqual({ consumed: true, result: "accepted" });
    expect(mocks.send).toHaveBeenCalledWith(
      ORG,
      expect.objectContaining({ id: SESSION }),
      { to: PHONE },
      "Recebido. A IA vai seguir com o cliente.",
    );
  });
});
