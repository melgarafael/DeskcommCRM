/**
 * A opção `agente` do menu de atendimento (#4594) contra o schema real.
 *
 * O unit dubla a passagem entre agentes e o gate; aqui os dois rodam de verdade,
 * com o handoff e o roteador, porque é no banco que moram as garantias: a marca da
 * passagem que o classificador não desfaz e a escrita condicional que não apaga a
 * pausa de uma pessoa. Só o envio e o classificador são dublados.
 *
 * Cada caso cria os próprios dados numa transação e termina em ROLLBACK.
 */
import { randomUUID } from "node:crypto";
import { Pool, types, type PoolClient } from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { passagemExplicitaPendente, resolveTurnAgent } from "@/lib/agent-engine/agent/resolve-turn-agent";
import { atenderMenuSemIa } from "@/lib/atendimento/menu/atender";
import { portasDoMenu } from "@/lib/atendimento/menu/portas";
import { logger } from "@/lib/logger";
import { pgComoSupabase } from "../pg-como-supabase";

const pool = new Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT),
  user: "postgres",
  password: "postgres",
  database: "postgres",
});

/**
 * `timestamptz` como TEXTO, na forma do PostgREST: é o que o menu recebe em
 * produção. Com o `Date`/`Infinity` do driver, o cliente que volta não seria
 * reconhecido e o caso mediria o transporte.
 */
const TIMESTAMPTZ = 1184;
const comoPostgrest = {
  getTypeParser: ((oid: number, formato?: "text" | "binary") =>
    oid === TIMESTAMPTZ
      ? (valor: string) => valor.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00")
      : types.getTypeParser(oid, formato as "text")) as typeof types.getTypeParser,
};

let cliente: PoolClient;
/** Roda logo depois da passagem para o agente — o instante em que alguém pode pausar. */
let depoisDaPassagem: (() => Promise<unknown>) | null = null;
const db = {
  async query(sql: string, params?: unknown[]) {
    const r = await cliente.query({ text: sql, values: params, types: comoPostgrest });
    if (depoisDaPassagem && /insert into ai_router_decisions/i.test(sql)) {
      const gancho = depoisDaPassagem;
      depoisDaPassagem = null;
      await gancho();
    }
    return r;
  },
} as unknown as Pool;
const banco = pgComoSupabase(db);

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => db }));
vi.mock("@/app/api/v1/messages/_handler", () => ({
  sendMessageHandler: async () => ({ status: "sent" }),
}));

const HORA = 3_600_000;
const ha = (horas: number) => new Date(Date.now() - horas * HORA).toISOString();

let org: string;
let canal: string;
let contato: string;
let conversa: string;
let vendas: string;
let suporte: string;
let foraDoRoteador: string;

async function criarAgente(nome: string): Promise<string> {
  const id = randomUUID();
  const versao = randomUUID();
  await db.query(
    "insert into ai_agents (id, organization_id, name, system_prompt, kind) values ($1,$2,$3,'teste','mcp_agent')",
    [id, org, nome],
  );
  await db.query(
    `insert into ai_agent_versions
       (id, organization_id, agent_id, version_number, system_prompt, provider, model, status, published_at, channel_session_id)
     values ($1,$2,$3,1,'teste','anthropic','modelo-de-teste','published',now(),$4)`,
    [versao, org, id, canal],
  );
  await db.query("update ai_agents set published_version_id=$2 where id=$1", [id, versao]);
  return id;
}

beforeEach(async () => {
  cliente = await pool.connect();
  await cliente.query("begin");
  depoisDaPassagem = null;
  org = randomUUID();
  canal = randomUUID();
  contato = randomUUID();
  conversa = randomUUID();
  await db.query("insert into organizations (id, legal_name, display_name, slug) values ($1,'Menu','Menu',$2)", [
    org,
    `menu-${org}`,
  ]);
  await db.query(
    `insert into platform_config (chave, valor) values ('MODULO_MENU_DE_ATENDIMENTO','ligado')
     on conflict (chave) do update set valor=excluded.valor`,
  );
  await db.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, status, metadata)
     values ($1,$2,$3,'\\x00','WORKING','{}')`,
    [canal, org, `menu-${canal}`],
  );
  vendas = await criarAgente("Vendas");
  suporte = await criarAgente("Suporte");
  foraDoRoteador = await criarAgente("Fora");
  const roteador = randomUUID();
  await db.query(
    `insert into ai_routers (id, organization_id, name, channel_session_id, is_active, config)
     values ($1,$2,'Entrada',$3,true,'{"sticky":true,"min_confidence":0.6}')`,
    [roteador, org, canal],
  );
  for (const [agente, intencao] of [
    [vendas, "vendas"],
    [suporte, "suporte"],
  ]) {
    await db.query(
      `insert into ai_router_members (organization_id, router_id, agent_id, intent_name, intent_description)
       values ($1,$2,$3,$4,'teste')`,
      [org, roteador, agente, intencao],
    );
  }
  await db.query(
    "insert into contacts (id, organization_id, display_name, contact_type) values ($1,$2,'Cliente','cliente')",
    [contato, org],
  );
  await db.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status)
     values ($1,$2,$3,$4,'open')`,
    [conversa, org, contato, canal],
  );
  await ligarMenu(vendas);
});

afterEach(async () => {
  await cliente.query("rollback");
  cliente.release();
});
afterAll(() => pool.end());

async function ligarMenu(agente: string, voltar = false) {
  await db.query("update organizations set settings=$2 where id=$1", [
    org,
    JSON.stringify({
      menu_de_atendimento: {
        ativa: true,
        voltar_apos_fechamento: voltar,
        boas_vindas: "Escolha",
        opcoes: [
          { tipo: "fila", rotulo: "Financeiro" },
          { tipo: "agente", rotulo: "Vendas", agent_id: agente },
        ],
      },
    }),
  ]);
}

async function escrever(texto: string) {
  const entrada = {
    organizationId: org,
    conversationId: conversa,
    contactId: contato,
    channelSessionId: canal,
    messageId: randomUUID(),
    texto,
  };
  return atenderMenuSemIa(banco, entrada, portasDoMenu(banco, entrada));
}

async function ler() {
  const { rows } = await db.query("select * from conversations where id=$1 and organization_id=$2", [
    conversa,
    org,
  ]);
  return rows[0] as Record<string, unknown>;
}

/** O atendimento anterior foi passado a uma pessoa e fechado; o cliente voltou agora. */
async function clienteQueVolta() {
  await ligarMenu(vendas, true);
  await db.query(
    `update conversations
        set bot_silenced_until='infinity', last_handoff_at=$2, last_handoff_reason='requested_human',
            last_outbound_at=$3, service_closed_at=$4, service_started_at=$5
      where id=$1`,
    [conversa, ha(5), ha(3), ha(2), ha(0.01)],
  );
}

describe("a opção `agente` do menu", () => {
  it("entrega a conversa ao agente, e o classificador não a desfaz no turno", async () => {
    expect(await escrever("oi")).toEqual({ tratado: true, motivo: "menu_enviado" });
    expect((await ler()).active_ai_agent_id).toBeNull();

    // `tratado: false` é o que faz a ingestão acordar a IA.
    expect(await escrever("2")).toEqual({ tratado: false, motivo: "agente" });

    const c = await ler();
    expect(c).toMatchObject({ active_ai_agent_id: vendas, active_intent: "vendas" });
    const { rows } = await db.query(
      "select outcome, origem, motivo, agent_id from ai_router_decisions where conversation_id=$1",
      [conversa],
    );
    expect(rows).toEqual([
      { outcome: "transferred", origem: "acao", motivo: "regra_de_automacao", agent_id: vendas },
    ]);

    // O classificador discorda com confiança alta: só a marca da passagem segura.
    const quemAtende = async (passagemExplicita: boolean) => {
      const turno = await resolveTurnAgent(
        db,
        {} as never,
        {
          tenantId: org,
          leadId: contato,
          jobId: randomUUID(),
          channelSessionId: canal,
          conversationId: conversa,
          signal: "2",
          stickyAgentId: c.active_ai_agent_id as string,
          stickyIntent: c.active_intent as string,
          passagemExplicita,
        },
        {
          log: logger as never,
          classifyIntent: async () => ({ intentName: "suporte", confidence: 0.99 }) as never,
          temIaDeSempre: async () => true,
        },
      );
      return turno.config?.agentId;
    };
    const pendente = passagemExplicitaPendente(
      c.active_agent_set_at as string,
      c.active_agent_transfer_at as string,
    );
    expect(await quemAtende(pendente)).toBe(vendas);
    expect(await quemAtende(false)).toBe(suporte);
  });

  it("agente pausado: a conversa vai para a fila humana", async () => {
    await db.query("update ai_agents set paused_at=now() where id=$1", [vendas]);
    await escrever("oi");
    expect(await escrever("2")).toEqual({ tratado: true, motivo: "agente_indisponivel" });
    expect(await ler()).toMatchObject({ status: "pending", active_ai_agent_id: null });
    expect((await ler()).bot_silenced_until).toBe("infinity");
  });

  it("agente que não é membro do roteador do número: fila, sem gravar o agente", async () => {
    await ligarMenu(foraDoRoteador);
    await escrever("oi");
    expect(await escrever("2")).toEqual({ tratado: true, motivo: "agente_indisponivel" });
    expect(await ler()).toMatchObject({ status: "pending", active_ai_agent_id: null });
  });

  it("na volta, a escolha tira o silêncio do atendimento anterior", async () => {
    await clienteQueVolta();
    expect(await escrever("oi, voltei")).toEqual({ tratado: true, motivo: "menu_enviado" });
    expect((await ler()).bot_silenced_until).toBe("infinity");

    expect(await escrever("2")).toEqual({ tratado: false, motivo: "agente" });
    expect(await ler()).toMatchObject({ bot_silenced_until: null, active_ai_agent_id: vendas });
  });

  it("uma pausa posta no meio da escolha fica de pé", async () => {
    await clienteQueVolta();
    await escrever("oi, voltei");
    // O mesmo `infinity` do silêncio herdado: só o motivo distingue a pausa.
    depoisDaPassagem = () =>
      cliente.query(
        "update conversations set bot_silenced_until='infinity', last_handoff_reason='pausa de teste' where id=$1",
        [conversa],
      );
    expect(await escrever("2")).toEqual({ tratado: true, motivo: "conversa_mudou" });
    expect((await ler()).bot_silenced_until).toBe("infinity");
  });
});
