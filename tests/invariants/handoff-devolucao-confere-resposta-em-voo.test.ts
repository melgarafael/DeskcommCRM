/**
 * O cron `handoff-devolucao` não devolve à IA a conversa de quem está respondendo.
 *
 * O prazo conta de `last_handoff_at`, `assigned_at` e `last_outbound_at`. O envio
 * pela tela grava a linha em `messages` ANTES de chamar o provedor e só carimba
 * `conversations.last_outbound_at` DEPOIS dele: durante a chamada ao provedor a
 * resposta existe e a conversa ainda parece parada. O eco do celular faz o mesmo
 * (linha primeiro, pausa e carimbo depois).
 *
 * O primeiro bloco segura o `sendMessageHandler` de verdade na chamada ao
 * provedor e roda o cron inteiro enquanto ele espera. Os demais gravam a linha
 * como cada caminho a grava. Postgres real, com as funções e os gatilhos da
 * baseline; só o transporte do canal é dublê.
 *
 * Controles positivos: conversa parada É devolvida, com e sem dono. Cliente, IA em
 * voo, reação, histórico importado e resposta anterior ao prazo não a seguram.
 */
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { devolverHandoffsVencidos } from "@/app/api/v1/cron/handoff-devolucao/route";
import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import type * as Canais from "@/lib/channels";
import type { SendMessageInput } from "@/lib/schemas";

import { pgComoSupabase } from "../pg-como-supabase";
import { GOV_AGENT_A as ana, GOV_AGENT_B as bia, GOV_ORG as org, GOV_SESSION as canal, seedGov } from "./gov-helpers";

const provedor = vi.hoisted(() => ({ enviar: async (): Promise<{ externalId: string }> => ({ externalId: "x" }) }));

vi.mock("@/lib/audit", async (original) => ({ ...(await original<object>()), audit: vi.fn() }));
vi.mock("@/lib/channels", async (original) => {
  const real = await original<typeof Canais>();
  return {
    ...real,
    getAdapter: (provider: Parameters<typeof real.getAdapter>[0]) => ({
      ...real.getAdapter(provider),
      isConfigured: () => true,
      resolveRecipient: () => "5511900000000@c.us",
      send: () => provedor.enviar(),
    }),
  };
});

const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 5,
  // `timestamptz` chega como texto, como no PostgREST: o driver transformaria
  // `infinity` em número, e a régua do cron compara com a palavra.
  types: {
    getTypeParser: ((oid: number, formato?: "text" | "binary") =>
      oid === 1184
        ? (v: string) => (v.endsWith("infinity") ? v : v.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00"))
        : pg.types.getTypeParser(oid, formato as "text")) as typeof pg.types.getTypeParser,
  },
});
const banco = pgComoSupabase(pool);

/**
 * O mesmo Postgres, menos duas leituras que não são o assunto: o agente publicado
 * (o canal tem um roteador ativo de verdade) e o cursor da fila. O `or` da página é
 * pré-filtro: `estaComHumanoDuravel` confere o mesmo critério em memória.
 */
let noMeio: (() => Promise<unknown>) | undefined;
/**
 * O fato que tem de acontecer DEPOIS da leitura da varredura e ANTES da RPC de
 * UMA conversa. É onde cabe o modo "IA com o dono" ligado no meio do lote.
 */
let antesDaRpc: ((nome: string, args: Record<string, unknown>) => Promise<void>) | undefined;
const doCron = {
  async rpc(nome: string, args: Record<string, unknown>) {
    if (antesDaRpc) await antesDaRpc(nome, args);
    // A escrita por chave em `conversations.metadata` também é escrita da devolução.
    if (nome === "fn_conversation_patch" && noMeio) {
      const fato = noMeio;
      noMeio = undefined;
      await fato();
    }
    return banco.rpc(nome, args);
  },
  from(tabela: string) {
    const vazio = { data: [], error: null };
    if (tabela === "ai_agents") {
      const q = { select: () => q, in: () => q, is: () => q, not: async () => vazio };
      return q;
    }
    if (tabela === "watchdog_cursors") {
      const q = { select: () => q, like: async () => vazio, upsert: async () => vazio };
      return q;
    }
    const real = banco.from(tabela);
    return {
      insert: real.insert.bind(real),
      // O fato "do meio" cai na PRIMEIRA escrita da devolução, seja ela qual for:
      // em `contacts` (`force_human`), em `conversations` ou pela RPC acima (a
      // marca da retomada, #6117). Preso a uma tabela só, o gancho fica cego
      // quando a ordem das escritas muda — e não avisa.
      update(valores: never) {
        const escrita = real.update(valores);
        if ((tabela !== "contacts" && tabela !== "conversations") || !noMeio) return escrita;
        const fato = noMeio;
        noMeio = undefined;
        const maybeSingle = escrita.maybeSingle.bind(escrita);
        (escrita as { maybeSingle: unknown }).maybeSingle = async () => {
          await fato();
          return maybeSingle();
        };
        return escrita;
      },
      select(colunas: string) {
        const consulta = real.select(colunas) as unknown as { or: (e: string) => unknown };
        const or = consulta.or.bind(consulta);
        consulta.or = (e) => (e.startsWith("bot_silenced_until.eq.infinity,") ? consulta : or(e));
        return consulta;
      },
    };
  },
} as unknown as SupabaseClient;

let contato: string;
let conversaId: string;

type Conversa = {
  dono: string | null;
  kind: string | null;
  status: string;
  silencio: string | null;
  metadata: Record<string, unknown>;
  force_human: boolean;
};
const conversa = async (): Promise<Conversa> => conversaDe(conversaId);

/** A mesma leitura, para quando o caso tem mais de uma conversa no lote. */
const conversaDe = async (id: string): Promise<Conversa> =>
  (
    await pool.query(
      `select c.assigned_to_user_id dono, c.assignee_kind kind, c.status, c.bot_silenced_until::text silencio,
              c.metadata, k.force_human
         from conversations c join contacts k on k.id = c.contact_id
        where c.organization_id = $1 and c.id = $2`,
      [org, id],
    )
  ).rows[0];

/** Conversa com humano há 3 h, sem sinal nenhum desde então. O prazo é de 60 min. */
async function emAtendimento(dono: string | null) {
  contato = randomUUID();
  conversaId = randomUUID();
  await pool.query(
    `insert into contacts (id, organization_id, display_name, phone_number, force_human)
     values ($1, $2, 'Cliente Sintético', '+5511' || (900000000 + floor(random() * 99999999))::bigint, true)`,
    [contato, org],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, assigned_to_user_id,
                                assignee_kind, assigned_at, last_handoff_at, last_outbound_at, bot_silenced_until, metadata)
     values ($1, $2, $3, $4, $5, $6, $7, case when $6::uuid is null then null else now() - interval '3 hours' end,
             now() - interval '3 hours', now() - interval '3 hours', 'infinity', '{"outra_chave":"fica"}')`,
    [conversaId, org, contato, canal, dono ? "claimed" : "pending", dono, dono ? "user" : null],
  );
}

/** A linha como cada caminho a grava, SEM carimbar a conversa. */
const gravar = (linha: Record<string, unknown>) =>
  banco.from("messages").insert({
    organization_id: org,
    conversation_id: conversaId,
    channel_session_id: canal,
    contact_id: contato,
    type: "text",
    direction: "outbound",
    status: "sent",
    body: "oi",
    ...linha,
  } as never);

async function gravou(linha: Record<string, unknown>) {
  const { error } = await gravar(linha);
  expect(error).toBeNull();
}

async function rodarCron(fato?: () => Promise<unknown>) {
  noMeio = fato;
  const r = await devolverHandoffsVencidos(doCron, "teste-handoff");
  // O fato "do meio" aconteceu: sem isto um verde poderia ser ele nunca rodando.
  expect(noMeio).toBeUndefined();
  return r;
}

async function esperaComAPessoa(dono: string | null) {
  expect(await conversa()).toMatchObject({ dono, kind: dono ? "user" : null, silencio: "infinity", force_human: true });
  expect((await conversa()).metadata).toEqual({ outra_chave: "fica" });
}

async function esperaComAIa() {
  const c = await conversa();
  expect(c).toMatchObject({ dono: null, kind: "ai", status: "ai_handling", silencio: null, force_human: false });
  expect(c.metadata).toMatchObject({ outra_chave: "fica", ia_retomada: { por: "automatica" } });
}

/**
 * O que a RPC direta deixa: o comando volta ao agente, mas `force_human` é do
 * `retomada.ts` (o cron passa por lá; o `select fn_conversation_return_to_ai`
 * não) — por isso esta expectativa não olha o contato.
 */
async function esperaComandoDeVolta() {
  expect(await conversa()).toMatchObject({ dono: null, kind: "ai", status: "ai_handling", silencio: null });
}

beforeAll(async () => {
  seedGov();
  await pool.query(
    `update organizations
        set settings = jsonb_set(coalesce(settings, '{}'), '{routing}', '{"handoff_return_after_minutes":60}')
      where id = $1`,
    [org],
  );
  await pool.query("update channel_sessions set status = 'WORKING' where id = $1", [canal]);
  await pool.query("insert into ai_routers (organization_id, name, channel_session_id) values ($1, 'Roteador', $2)", [
    org,
    canal,
  ]);
});
afterAll(() => pool.end());

beforeEach(async () => {
  // Só a conversa do caso entra na varredura.
  await pool.query("update conversations set status = 'closed' where organization_id = $1", [org]);
});

/** Segura o envio de verdade na chamada ao provedor, roda `durante` e solta. */
async function enviarPelaTela(autor: string, durante: () => Promise<void>) {
  let chegou!: () => void;
  let soltar!: () => void;
  const noProvedor = new Promise<void>((r) => (chegou = r));
  const liberado = new Promise<void>((r) => (soltar = r));
  provedor.enviar = async () => {
    chegou();
    await liberado;
    return { externalId: `ext-${randomUUID()}` };
  };
  const envio = sendMessageHandler(
    banco,
    { organization_id: org, actor: { type: "user", id: autor, role: "agent" }, requestId: "req-tela" },
    { conversation_id: conversaId, type: "text", body: "já estou vendo isso para você" } as SendMessageInput,
  );
  // Envio que falha antes do provedor tem de aparecer, não virar espera eterna.
  await Promise.race([noProvedor, envio.then(() => Promise.reject(new Error("o envio não chegou ao provedor")))]);
  try {
    await durante();
  } finally {
    soltar();
  }
  expect((await envio).status).toBe("sent");
}

describe("handoff-devolucao durante o envio pela tela", () => {
  it("com dono: a conversa fica com quem está respondendo, antes e depois do carimbo", async () => {
    await emAtendimento(ana);
    await enviarPelaTela(ana, async () => {
      expect(await rodarCron()).toMatchObject({ devolvidas: 0, falhas: 0 });
      await esperaComAPessoa(ana);
    });
    await esperaComAPessoa(ana);
  });

  it("sem dono (passagem formal): a conversa continua com a equipe", async () => {
    await emAtendimento(null);
    await enviarPelaTela(bia, async () => {
      expect(await rodarCron()).toMatchObject({ devolvidas: 0, falhas: 0 });
      await esperaComAPessoa(null);
    });
    expect(await conversa()).toMatchObject({ silencio: "infinity" });
  });
});

describe.each([
  ["com dono", ana],
  ["sem dono", null],
])("handoff-devolucao, conversa %s", (_nome, dono) => {
  beforeEach(() => emAtendimento(dono));

  it("controle: parada além do prazo, volta à IA", async () => {
    expect(await rodarCron()).toMatchObject({ examinadas: 1, devolvidas: 1, falhas: 0 });
    await esperaComAIa();
  });

  it("controle: resposta já carimbada fica com a pessoa", async () => {
    await gravou({ sent_via: "user" });
    await pool.query("update conversations set last_outbound_at = now() where id = $1", [conversaId]);
    expect((await rodarCron()).devolvidas).toBe(0);
    await esperaComAPessoa(dono);
  });

  it("resposta pelo celular ainda sem carimbo: fica com a pessoa", async () => {
    await gravou({ sent_via: "external_device" });
    expect(await rodarCron()).toMatchObject({ devolvidas: 0, falhas: 0 });
    await esperaComAPessoa(dono);
  });

  it("resposta que entra depois da varredura: fica com a pessoa", async () => {
    const r = await rodarCron(() => gravou({ sent_via: "user" }));
    expect(r).toMatchObject({ devolvidas: 0, falhas: 0 });
    await esperaComAPessoa(dono);
  });

  it("encerrada depois da varredura: não é reaberta para a IA", async () => {
    const encerrar = () => pool.query("update conversations set status = 'closed' where id = $1", [conversaId]);
    expect(await rodarCron(encerrar)).toMatchObject({ devolvidas: 0, falhas: 0 });
    expect(await conversa()).toMatchObject({ dono, status: "closed" });
  });

  it("outra pessoa assumiu depois da varredura: fica com ela", async () => {
    const assumir = () =>
      pool.query("select * from fn_conversation_assign($1, $2, $3, 'transfer')", [org, conversaId, bia]);
    expect(await rodarCron(assumir)).toMatchObject({ devolvidas: 0, falhas: 0 });
    expect(await conversa()).toMatchObject({ dono: bia, kind: "user", silencio: "infinity" });
  });

  it("o que outro módulo gravou em metadata depois da varredura continua lá", async () => {
    const r = await rodarCron(() =>
      pool.query(`update conversations set metadata = metadata || '{"no_meio":1}' where id = $1`, [conversaId]),
    );
    expect(r.devolvidas).toBe(1);
    expect((await conversa()).metadata).toMatchObject({ outra_chave: "fica", no_meio: 1 });
  });

  it("envio por integração em nome de uma pessoa, ainda sem carimbo: fica com a pessoa", async () => {
    await gravou({ sent_via: "system", sent_on_behalf_of_user_id: ana });
    expect(await rodarCron()).toMatchObject({ devolvidas: 0, falhas: 0 });
    await esperaComAPessoa(dono);
  });

  it.each<[string, Record<string, unknown>]>([
    ["o cliente escreveu", { direction: "inbound", status: "received", sent_via: "external_device" }],
    ["mensagem da IA sem carimbo", { sent_via: "ai" }],
    ["aviso de sistema do canal", { sent_via: "external_device", type: "system" }],
    ["reação de emoji", { sent_via: "user", type: "reaction", body: null }],
    ["histórico importado agora", { sent_via: "external_device", metadata: { historico_importado: "true" } }],
    [
      "resposta de antes do prazo",
      { sent_via: "user", created_at: new Date(Date.now() - 2 * 3_600_000).toISOString() },
    ],
  ])("controle: %s não segura a devolução", async (_caso, linha) => {
    await gravou(linha);
    expect(await rodarCron()).toMatchObject({ devolvidas: 1, falhas: 0 });
    await esperaComAIa();
  });
});

/**
 * #6120 — o modo "IA com o dono" ligado ENTRE a leitura do lote e a devolução.
 *
 * A varredura decide sobre a página lida no começo (`avaliarDevolucao`), e ligar
 * o modo pela rota `conversations/[id]/ia-com-dono` grava só `metadata` e
 * `bot_silenced_until`: dono, status e os três relógios seguem iguais, então a
 * precondição da 9698 passava. Quem fecha a janela é a conferência de dentro da
 * `fn_conversation_return_to_ai`, sob o lock da linha — e ela é por conversa:
 * o item seguinte do MESMO lote também é conferido.
 *
 * Controle: sem dono o modo é inerte (`modoProtegeODono`), e a conversa é
 * devolvida como sempre.
 */
describe("handoff-devolucao e o modo \"IA com o dono\" ligado no meio da varredura", () => {
  /** O que a rota `ia-com-dono` grava ao ligar: só a chave, sem mexer em relógio. */
  const ligarModo = (id: string) =>
    pool.query(`update conversations set metadata = metadata || '{"ai_com_dono":true}' where id = $1`, [id]);

  it("com dono: a conversa fica com o dono", async () => {
    await emAtendimento(ana);
    expect(await rodarCron(() => ligarModo(conversaId))).toMatchObject({ devolvidas: 0, falhas: 0 });
    const c = await conversa();
    expect(c).toMatchObject({ dono: ana, kind: "user", silencio: "infinity", force_human: true });
    expect(c.metadata).toEqual({ outra_chave: "fica", ai_com_dono: true });
  });

  it("o item seguinte do mesmo lote também confere o modo", async () => {
    await emAtendimento(ana);
    const primeira = conversaId;
    await emAtendimento(ana);
    const segunda = conversaId;
    expect(new Set([primeira, segunda]).size).toBe(2);
    // Os helpers leem o global; a ordem do lote é por `id`, então quem é
    // devolvido primeiro é medido, não suposto.
    conversaId = primeira;

    const naOrdem: string[] = [];
    antesDaRpc = async (nome, args) => {
      if (nome !== "fn_conversation_return_to_ai") return;
      const id = args.p_conversation_id as string;
      naOrdem.push(id);
      // O lote já foi lido; no SEGUNDO item a pessoa liga o modo antes da RPC.
      if (naOrdem.length === 2) await ligarModo(id);
    };
    let resultado: Awaited<ReturnType<typeof devolverHandoffsVencidos>>;
    try {
      resultado = await devolverHandoffsVencidos(doCron, "teste-handoff");
    } finally {
      antesDaRpc = undefined;
    }

    expect(naOrdem).toHaveLength(2);
    expect(resultado).toMatchObject({ examinadas: 2, devolvidas: 1, falhas: 0 });
    expect(await conversaDe(naOrdem[0]!)).toMatchObject({ dono: null, kind: "ai", status: "ai_handling" });
    const barrada = await conversaDe(naOrdem[1]!);
    expect(barrada).toMatchObject({ dono: ana, kind: "user", silencio: "infinity", force_human: true });
    expect(barrada.metadata).toEqual({ outra_chave: "fica", ai_com_dono: true });
  });

  it("sem dono o modo é inerte: a conversa volta à IA", async () => {
    await emAtendimento(null);
    expect(await rodarCron(() => ligarModo(conversaId))).toMatchObject({ devolvidas: 1, falhas: 0 });
    await esperaComAIa();
  });
});

describe("fn_conversation_return_to_ai", () => {
  const devolver = async (esperado: string | null): Promise<boolean> =>
    (
      await pool.query("select fn_conversation_return_to_ai($1, $2, $3, now() - interval '1 hour', '{}') ok", [
        org,
        conversaId,
        esperado,
      ])
    ).rows[0].ok;

  it.each(["last_handoff_at", "assigned_at", "last_outbound_at"])("%s depois do corte: recusa", async (coluna) => {
    await emAtendimento(null);
    await pool.query(`update conversations set ${coluna} = now() where id = $1`, [conversaId]);
    expect(await devolver(null)).toBe(false);
    await esperaComAPessoa(null);
  });

  it("o dono não é o que a varredura leu: recusa, sem erro", async () => {
    await emAtendimento(ana);
    expect(await devolver(null)).toBe(false);
    expect(await devolver(bia)).toBe(false);
    await esperaComAPessoa(ana);
  });

  it("com a organização errada: recusa", async () => {
    await emAtendimento(null);
    const { rows } = await pool.query(
      "select fn_conversation_return_to_ai($1, $2, null, now() - interval '1 hour', '{}') ok",
      [randomUUID(), conversaId],
    );
    expect(rows[0].ok).toBe(false);
    await esperaComAPessoa(null);
  });

  it("modo \"IA com o dono\" ligado com dono: recusa", async () => {
    await emAtendimento(ana);
    await pool.query(`update conversations set metadata = metadata || '{"ai_com_dono":true}' where id = $1`, [
      conversaId,
    ]);
    expect(await devolver(ana)).toBe(false);
    const c = await conversa();
    expect(c).toMatchObject({ dono: ana, kind: "user", silencio: "infinity" });
    expect(c.metadata).toEqual({ outra_chave: "fica", ai_com_dono: true });
  });

  it("modo ligado SEM dono é inerte: devolve, a chave esquecida não prende a conversa", async () => {
    await emAtendimento(null);
    await pool.query(`update conversations set metadata = metadata || '{"ai_com_dono":true}' where id = $1`, [
      conversaId,
    ]);
    expect(await devolver(null)).toBe(true);
    await esperaComandoDeVolta();
  });

  it("só o booleano `true` liga: a string \"true\" não segura a devolução", async () => {
    await emAtendimento(ana);
    await pool.query(`update conversations set metadata = metadata || '{"ai_com_dono":"true"}' where id = $1`, [
      conversaId,
    ]);
    expect(await devolver(ana)).toBe(true);
    await esperaComandoDeVolta();
  });

  it.each([
    ["com dono registra a liberação", ana, [{ from_user_id: ana, to_user_id: null, reason: "release" }]],
    ["sem dono não inventa uma liberação", null, []],
  ])("%s no histórico de atribuição", async (_caso, dono, eventos) => {
    await emAtendimento(dono);
    expect(await devolver(dono)).toBe(true);
    const { rows } = await pool.query(
      "select from_user_id, to_user_id, reason from conversation_assignment_events where conversation_id = $1",
      [conversaId],
    );
    expect(rows).toEqual(eventos);
  });

  it("a resposta em outra conversa não segura esta, e a passagem se fecha", async () => {
    await emAtendimento(ana);
    await gravou({ sent_via: "user" });
    await emAtendimento(ana);
    await pool.query("update conversations set last_handoff_reason = 'pediu_humano' where id = $1", [conversaId]);
    expect(await devolver(ana)).toBe(true);
    const { rows } = await pool.query("select last_handoff_at, last_handoff_reason from conversations where id = $1", [
      conversaId,
    ]);
    expect(rows[0]).toEqual({ last_handoff_at: null, last_handoff_reason: null });
  });

  it("linha com a origem `crm` também é fala da equipe", async () => {
    await emAtendimento(ana);
    await gravou({ sent_via: "crm" });
    expect(await devolver(ana)).toBe(false);
  });

  it("só o service_role executa", async () => {
    const sig = "public.fn_conversation_return_to_ai(uuid, uuid, uuid, timestamptz, jsonb)";
    const { rows } = await pool.query(
      `select has_function_privilege('anon', $1, 'execute') anon,
              has_function_privilege('authenticated', $1, 'execute') authenticated,
              has_function_privilege('service_role', $1, 'execute') service_role`,
      [sig],
    );
    expect(rows[0]).toEqual({ anon: false, authenticated: false, service_role: true });
  });
});
