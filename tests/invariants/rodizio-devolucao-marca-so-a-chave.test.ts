/**
 * O cron `rodizio-devolucao` só mexe na chave DELE em `conversations.metadata`.
 *
 * A coluna é compartilhada (menu, setor, ouvidoria, "IA com dono", handoff
 * técnico). O cron gravava a marca regravando o objeto INTEIRO a partir da cópia
 * lida no começo da varredura, e desfazia a marca do mesmo jeito: o que outro
 * processo gravou ou apagou depois daquela leitura era desfeito.
 *
 * A intercalação é forçada: o adaptador segura a primeira escrita do cron na
 * conversa (seja o UPDATE da marca, seja a RPC) e, antes dela, grava o fato que
 * acontece "no meio" pelo Postgres real. Funções e gatilhos são os da baseline.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";

import { devolverConversasAoRodizio } from "@/app/api/v1/cron/rodizio-devolucao/route";
import { CHAVE_DA_IA_COM_DONO } from "@/lib/ai/elegibilidade/ia-com-dono";
import { CHAVE_DA_DEVOLUCAO_AO_RODIZIO } from "@/lib/escalacao/devolucao-ao-rodizio";

import { routingPgSupabase } from "../support/routing-pg-supabase";
import { GOV_AGENT_A as ana, GOV_ORG as org, GOV_SESSION as canal, seedGov } from "./gov-helpers";

vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

const pool = new Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 5,
});
const query = (text: string, args: unknown[] = []) => pool.query(text, args);

let contato = "";
let conversa = "";

const ler = async () =>
  (await query("select assigned_to_user_id, metadata from conversations where id=$1", [conversa])).rows[0] as {
    assigned_to_user_id: string | null;
    metadata: Record<string, unknown>;
  };

/** Grava UMA chave, sem tocar nas outras: o escritor bem-comportado. */
const gravarChave = (chave: string, valor: unknown) =>
  query("update conversations set metadata = metadata || jsonb_build_object($2::text, $3::jsonb) where id=$1", [
    conversa,
    chave,
    JSON.stringify(valor),
  ]);

const responderPelaTela = () =>
  query(
    `insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, sent_via, body)
     values ($1,$2,$3,$4,'text','outbound','sent','user','oi, já vou te atender')`,
    [org, conversa, canal, contato],
  );

interface Opcoes {
  /** Depois da varredura e da leitura das mensagens, antes da primeira escrita do cron. */
  noMeio?: () => Promise<unknown>;
  /** O processo cai na hora de soltar: a RPC nunca chega ao banco. */
  caiAoSoltar?: boolean;
}

async function rodarCron({ noMeio, caiAoSoltar }: Opcoes = {}) {
  const adapter = routingPgSupabase(pool);
  const cliente = adapter.client as unknown as {
    from: (tabela: string) => { mode: string; execute: () => Promise<unknown> };
    rpc: (nome: string, args: Record<string, unknown>) => Promise<unknown>;
  };
  const from = cliente.from;
  const rpc = cliente.rpc;
  let pendente = noMeio;
  const disparar = async () => {
    const fato = pendente;
    pendente = undefined;
    await fato?.();
  };
  cliente.from = (tabela) => {
    const consulta = from(tabela);
    const executar = consulta.execute.bind(consulta);
    consulta.execute = async () => {
      if (tabela === "conversations" && consulta.mode === "update") await disparar();
      return executar();
    };
    return consulta;
  };
  cliente.rpc = async (nome, args) => {
    await disparar();
    if (caiAoSoltar && args.p_conversation_id === conversa) throw new Error("processo caiu");
    return rpc(nome, args);
  };
  const resultado = await devolverConversasAoRodizio(
    adapter.client,
    "teste-marca",
    // 10 min depois da entrega (prazo 5): o relógio anda pelo `agora`.
    new Date(Date.now() + 10 * 60_000),
  );
  expect(adapter.errors).toEqual([]);
  // O gancho rodou: sem isto, um verde poderia ser o "meio" nunca acontecendo.
  expect(pendente).toBeUndefined();
  return resultado;
}

beforeAll(() => seedGov());
afterAll(() => pool.end());

beforeEach(async () => {
  // A conversa do caso anterior sai da varredura; cada caso usa contato e conversa próprios.
  if (conversa) await query("update conversations set status='closed' where id=$1", [conversa]);
  contato = randomUUID();
  conversa = randomUUID();
  await query(
    `update organizations
        set settings = jsonb_set(coalesce(settings,'{}'::jsonb), '{routing}', '{"mode":"round_robin","unanswered_return_minutes":5}')
      where id=$1`,
    [org],
  );
  await query(
    "insert into public.contacts (id, organization_id, display_name, contact_type) values ($1,$2,'Marca Cliente','cliente')",
    [contato, org],
  );
  await query(
    `insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, metadata)
     values ($1,$2,$3,$4,'open','{"setor_origem":"manual"}'::jsonb)`,
    [conversa, org, contato, canal],
  );
  await query("select * from public.fn_conversation_assign($1,$2,$3,'routing')", [org, conversa, ana]);
});

describe("rodizio-devolucao só mexe na chave dele em conversations.metadata", () => {
  it("controle: sem nada no meio, devolve, marca e mantém a chave que já existia", async () => {
    expect((await rodarCron()).devolvidas).toBe(1);
    const c = await ler();
    expect(c.assigned_to_user_id).toBeNull();
    expect(c.metadata).toEqual({
      setor_origem: "manual",
      [CHAVE_DA_DEVOLUCAO_AO_RODIZIO]: {
        devolucoes: 1,
        exclusoes: [{ user_id: ana, ate: expect.any(String) }],
        ultima_devolucao_em: expect.any(String),
      },
    });
  });

  it("chave gravada por outro processo depois da varredura continua lá", async () => {
    const r = await rodarCron({ noMeio: () => gravarChave("menu_de_atendimento", { estado: "aguardando" }) });
    expect(r.devolvidas).toBe(1);
    const c = await ler();
    expect(c.metadata.menu_de_atendimento).toEqual({ estado: "aguardando" });
    expect(c.metadata[CHAVE_DA_DEVOLUCAO_AO_RODIZIO]).toBeDefined();
  });

  it("devolução recusada: não deixa marca nem apaga a chave gravada no meio", async () => {
    const r = await rodarCron({
      noMeio: async () => {
        await gravarChave("menu_de_atendimento", { estado: "aguardando" });
        await responderPelaTela();
      },
    });
    expect(r).toMatchObject({ devolvidas: 0, falhas: 0 });
    const c = await ler();
    expect(c.assigned_to_user_id).toBe(ana);
    expect(c.metadata).toEqual({ setor_origem: "manual", menu_de_atendimento: { estado: "aguardando" } });
  });

  it("o que a anonimização apagou depois da varredura não volta", async () => {
    await gravarChave("ouvidoria", { estado: "coletando", partes: ["relato do cliente"] });
    await rodarCron({
      noMeio: async () => {
        await query("update contacts set is_anonymized=true, anonymized_at=now() where id=$1", [contato]);
        // A anonimização real apagou: sem isto, o caso não provaria nada.
        expect((await ler()).metadata).toEqual({});
      },
    });
    const c = await ler();
    expect(JSON.stringify(c.metadata)).not.toContain("relato do cliente");
    expect(Object.keys(c.metadata)).toEqual([CHAVE_DA_DEVOLUCAO_AO_RODIZIO]);
  });

  it("processo que cai na hora de soltar não deixa marca sem devolução", async () => {
    await expect(rodarCron({ caiAoSoltar: true })).rejects.toThrow("processo caiu");
    const c = await ler();
    expect(c.assigned_to_user_id).toBe(ana);
    expect(c.metadata).toEqual({ setor_origem: "manual" });
  });

  it("'IA com dono' ligada depois da varredura: a conversa fica com o dono e o modo continua ligado", async () => {
    const r = await rodarCron({ noMeio: () => gravarChave(CHAVE_DA_IA_COM_DONO, true) });
    expect(r).toMatchObject({ devolvidas: 0, falhas: 0 });
    const c = await ler();
    expect(c.assigned_to_user_id).toBe(ana);
    expect(c.metadata).toEqual({ setor_origem: "manual", [CHAVE_DA_IA_COM_DONO]: true });
  });
});
