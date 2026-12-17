/**
 * `conversations.metadata` é escrita por CHAVE, não por objeto (#6122).
 *
 * A coluna é compartilhada: menu, setor, ouvidoria, "IA com o dono", handoff
 * técnico, retomada. Cada módulo lia o objeto, mudava a sua chave e gravava o
 * objeto INTEIRO — então dois módulos que se cruzassem entre a leitura e a
 * escrita desfaziam um ao outro. O caso medido na issue: a rota `ia-com-dono`
 * confirmava o modo ligado e a troca de setor, logo depois, apagava a chave; a
 * conversa seguia com dono e o modo ficava desligado sem ninguém desligar.
 *
 * Aqui a intercalação é FORÇADA contra o Postgres real: o adaptador segura a
 * escrita do módulo antes de ela chegar ao banco (o UPDATE de antes ou a RPC de
 * agora) e, nesse meio, o outro módulo grava com um cliente próprio. Funções e
 * gatilhos são os da baseline — não há dublê no meio do caminho.
 *
 * ─── SABOTAGEM ─────────────────────────────────────────────────────────────
 * - Voltar `definirSetorDaConversa` a montar `{ ...metadata, setor_origem }`:
 *   "IA com o dono continua ligada" acusa.
 * - Voltar a rota/lib do modo a regravar o objeto lido: "a troca de setor não é
 *   desfeita" acusa.
 * - Gravar `p_metadata_set` sem o merge no banco (`metadata = p_metadata_set`):
 *   o controle e os dois casos acima acusam.
 * - Remover o `p_expect` da limpeza: "setor trocado no meio ganha" acusa.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";

import { CHAVE_DA_IA_COM_DONO, chavesDoModoIaComDono } from "@/lib/ai/elegibilidade/ia-com-dono";
import {
  CHAVE_DA_ORIGEM_DO_SETOR,
  definirSetorDaConversa,
  limparSetorDaIaNaDevolucao,
} from "@/lib/atendimento/setor-da-conversa";
import { patchDaConversa } from "@/lib/conversations/patch-da-conversa";

import { routingPgSupabase } from "../support/routing-pg-supabase";
import { GOV_AGENT_A as ana, GOV_ORG as org, GOV_SESSION as canal, seedGov } from "./gov-helpers";

vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => true) }));

const pool = new Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 5,
});
const query = (text: string, args: unknown[] = []) => pool.query(text, args);

const SETOR = "6f1c2f34-1f0f-4a49-9a3e-0f0b0b7c0a01";
const SETOR_B = "6f1c2f34-1f0f-4a49-9a3e-0f0b0b7c0a02";

let contato = "";
let conversa = "";

const ler = async () =>
  (await query("select sector_id, metadata from conversations where id=$1", [conversa])).rows[0] as {
    sector_id: string | null;
    metadata: Record<string, unknown>;
  };

const gravarChave = (chave: string, valor: unknown) =>
  query("update conversations set metadata = metadata || jsonb_build_object($2::text, $3::jsonb) where id=$1", [
    conversa,
    chave,
    JSON.stringify(valor),
  ]);

/**
 * Segura a PRIMEIRA escrita do módulo na conversa e roda `antes` no lugar dela.
 *
 * Pega as duas formas de propósito: o `update()` do objeto inteiro (o formato de
 * antes, para este arquivo poder ser o RED da issue) e a RPC `fn_conversation_patch`
 * (o de agora). `disparou()` prova que o meio aconteceu — sem isso, um verde
 * poderia ser o gancho nunca tendo rodado.
 */
function comGancho(
  adapter: ReturnType<typeof routingPgSupabase>,
  antes: () => Promise<unknown>,
) {
  const cliente = adapter.client as unknown as {
    from: (tabela: string) => { mode: string; execute: () => Promise<unknown> };
    rpc: (nome: string, args: Record<string, unknown>) => Promise<unknown>;
  };
  const from = cliente.from.bind(cliente);
  const rpc = cliente.rpc.bind(cliente);
  let pendente: (() => Promise<unknown>) | undefined = antes;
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
    if (nome === "fn_conversation_patch") await disparar();
    return rpc(nome, args);
  };
  // `cliente` é o próprio `adapter.client`, com `from`/`rpc` trocados no lugar.
  return { cliente: adapter.client, disparou: () => pendente === undefined };
}

/** O que a rota `ia-com-dono` grava: a chave do modo e mais nada. */
function escreverModoIaComDono(client: ReturnType<typeof routingPgSupabase>["client"], ligado: boolean) {
  const chaves = chavesDoModoIaComDono(ligado);
  return patchDaConversa(client, {
    organizationId: org,
    conversationId: conversa,
    gravar: chaves.gravar,
    remover: chaves.remover,
    colunas: { bot_silenced_until: ligado ? null : "infinity" },
  });
}

async function trocarSetor(
  adapter: ReturnType<typeof routingPgSupabase>,
  antes?: () => Promise<unknown>,
) {
  const { cliente, disparou } = antes ? comGancho(adapter, antes) : { cliente: adapter.client, disparou: () => true };
  const r = await definirSetorDaConversa({
    db: cliente,
    organizationId: org,
    conversationId: conversa,
    sectorId: SETOR,
    origem: "ia",
    ator: { tipo: "ai_agent", id: "run-1", userId: null },
    requestId: "req-6122",
  });
  expect(adapter.errors).toEqual([]);
  // O gancho rodou: sem isto, um verde poderia ser o "meio" nunca acontecendo.
  expect(disparou()).toBe(true);
  return r;
}

beforeAll(() => seedGov());
afterAll(() => pool.end());

beforeEach(async () => {
  contato = randomUUID();
  conversa = randomUUID();
  await query(
    `insert into public.attendant_sectors (id, organization_id, name) values ($1,$2,'Técnico'), ($3,$2,'Comercial')
     on conflict (id) do nothing`,
    [SETOR, org, SETOR_B],
  );
  await query(
    "insert into public.contacts (id, organization_id, display_name, contact_type) values ($1,$2,'Chave Cliente','cliente')",
    [contato, org],
  );
  await query(
    `insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, metadata)
     values ($1,$2,$3,$4,'open','{}'::jsonb)`,
    [conversa, org, contato, canal],
  );
  // Com dono, a troca de setor não pede redistribuição: o caso mede a ESCRITA.
  await query("select * from public.fn_conversation_assign($1,$2,$3,'routing')", [org, conversa, ana]);
});

describe("conversations.metadata escrito por chave (#6122)", () => {
  it("controle: a troca de setor grava a coluna e a marca, e mantém a chave que já existia", async () => {
    await gravarChave("menu_de_atendimento", { estado: "aguardando" });
    const r = await trocarSetor(routingPgSupabase(pool));

    expect(r).toMatchObject({ ok: true, para: SETOR });
    const c = await ler();
    expect(c.sector_id).toBe(SETOR);
    expect(c.metadata).toEqual({
      menu_de_atendimento: { estado: "aguardando" },
      [CHAVE_DA_ORIGEM_DO_SETOR]: "ia",
    });
  });

  it("⭐ 'IA com o dono' ligada ENTRE a leitura e a escrita do setor continua ligada", async () => {
    const outro = routingPgSupabase(pool);
    let doModo: Awaited<ReturnType<typeof escreverModoIaComDono>> | null = null;

    const r = await trocarSetor(routingPgSupabase(pool), async () => {
      doModo = await escreverModoIaComDono(outro.client, true);
    });

    expect(r).toMatchObject({ ok: true, para: SETOR });
    expect(doModo!.ok).toBe(true);
    const c = await ler();
    // O sintoma da issue era este: a rota confirmava, o setor apagava.
    expect(c.metadata[CHAVE_DA_IA_COM_DONO]).toBe(true);
    expect(c.metadata[CHAVE_DA_ORIGEM_DO_SETOR]).toBe("ia");
    expect(c.sector_id).toBe(SETOR);
  });

  it("⭐ a troca de setor ENTRE a leitura e a escrita do 'IA com o dono' não é desfeita", async () => {
    const adapter = routingPgSupabase(pool);
    const outro = routingPgSupabase(pool);
    const { cliente, disparou } = comGancho(adapter, async () => {
      // O outro módulo troca o setor depois de o modo já ter lido a conversa.
      await definirSetorDaConversa({
        db: outro.client,
        organizationId: org,
        conversationId: conversa,
        sectorId: SETOR,
        origem: "ia",
        ator: { tipo: "ai_agent", id: "run-2", userId: null },
      });
    });

    const doModo = await escreverModoIaComDono(cliente, true);

    expect(doModo.ok).toBe(true);
    expect(disparou()).toBe(true);
    const c = await ler();
    expect(c.sector_id).toBe(SETOR);
    expect(c.metadata[CHAVE_DA_ORIGEM_DO_SETOR]).toBe("ia");
    expect(c.metadata[CHAVE_DA_IA_COM_DONO]).toBe(true);
  });

  it("o que a anonimização apagou depois da leitura não volta", async () => {
    await gravarChave("ouvidoria", { estado: "coletando", partes: ["relato do cliente"] });
    const adapter = routingPgSupabase(pool);
    const { cliente } = comGancho(adapter, async () => {
      // A anonimização real zera o metadata; sem isto o caso não provaria nada.
      await query("update conversations set metadata='{}'::jsonb where id=$1", [conversa]);
      expect((await ler()).metadata).toEqual({});
    });

    const doModo = await escreverModoIaComDono(cliente, true);

    expect(doModo.ok).toBe(true);
    const c = await ler();
    expect(JSON.stringify(c.metadata)).not.toContain("relato do cliente");
    expect(c.metadata).toEqual({ [CHAVE_DA_IA_COM_DONO]: true });
  });

  it("desligar REMOVE só a chave do modo: as outras continuam", async () => {
    await gravarChave(CHAVE_DA_IA_COM_DONO, true);
    await gravarChave("handoff_tecnico", { chamado: "T-1" });
    const adapter = routingPgSupabase(pool);

    const r = await escreverModoIaComDono(adapter.client, false);

    expect(r.ok).toBe(true);
    const c = await ler();
    expect(c.metadata).toEqual({ handoff_tecnico: { chamado: "T-1" } });
  });

  it("o modo gravado pela porta é o que a devolução por prazo (9715, #6120) lê sob o lock", async () => {
    // A 9715 recusa a devolução com dono quando `metadata.ai_com_dono` é o
    // BOOLEANO `true`. A rota agora grava pela porta: se a porta gravasse outro
    // formato (string, objeto aninhado), a devolução seguiria tirando a conversa
    // do dono com o modo ligado. O desligado é o controle: sem ele, o `false`
    // de cima podia vir de qualquer outra conferência da função.
    const adapter = routingPgSupabase(pool);
    const devolver = async () =>
      (
        await query("select public.fn_conversation_return_to_ai($1,$2,$3, now() + interval '1 minute', '{}') ok", [
          org,
          conversa,
          ana,
        ])
      ).rows[0].ok as boolean;

    expect((await escreverModoIaComDono(adapter.client, true)).ok).toBe(true);
    expect(await devolver()).toBe(false);

    expect((await escreverModoIaComDono(adapter.client, false)).ok).toBe(true);
    expect(await devolver()).toBe(true);
  });

  it("limpeza da devolução: a marca sai, as outras chaves ficam", async () => {
    await query("update conversations set sector_id=$2, metadata=$3::jsonb where id=$1", [
      conversa,
      SETOR,
      JSON.stringify({ [CHAVE_DA_ORIGEM_DO_SETOR]: "ia", ia_retomada: { por: "pessoa" } }),
    ]);
    const adapter = routingPgSupabase(pool);

    const r = await limparSetorDaIaNaDevolucao({
      db: adapter.client,
      organizationId: org,
      conversationId: conversa,
      ator: { tipo: "user", userId: ana },
    });

    expect(r).toEqual({ limpou: true, de: SETOR });
    const c = await ler();
    expect(c.sector_id).toBeNull();
    expect(c.metadata).toEqual({ ia_retomada: { por: "pessoa" } });
  });

  it("limpeza condicionada: setor trocado no meio ganha, e a marca do setor novo fica", async () => {
    await query("update conversations set sector_id=$2, metadata=$3::jsonb where id=$1", [
      conversa,
      SETOR,
      JSON.stringify({ [CHAVE_DA_ORIGEM_DO_SETOR]: "ia" }),
    ]);
    const adapter = routingPgSupabase(pool);
    const { cliente, disparou } = comGancho(adapter, async () => {
      // Reclassificação concorrente: o setor deixou de ser o que a limpeza leu.
      await query("update conversations set sector_id=$2 where id=$1", [conversa, SETOR_B]);
    });

    const r = await limparSetorDaIaNaDevolucao({
      db: cliente,
      organizationId: org,
      conversationId: conversa,
      ator: { tipo: "user", userId: ana },
    });

    expect(disparou()).toBe(true);
    expect(r).toEqual({ limpou: false, motivo: "corrida" });
    const c = await ler();
    expect(c.sector_id).toBe(SETOR_B);
    expect(c.metadata).toEqual({ [CHAVE_DA_ORIGEM_DO_SETOR]: "ia" });
  });
});
