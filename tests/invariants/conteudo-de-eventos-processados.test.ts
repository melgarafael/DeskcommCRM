import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

/**
 * O conteúdo de evento processado sai aos 14 dias; a linha fica (migration 9761).
 *
 * `fn_esvaziar_conteudo_de_eventos_processados` é a única escrita de retenção
 * no `event_log`, e o `event_log` é o livro-razão de idempotência dos gatilhos
 * de tempo (`app/api/v1/cron/data-retention/route.ts`). Então este arquivo
 * prende as duas direções no banco instalado pelo baseline:
 *   - o que SAI: as chaves de conteúdo do evento processado e vencido, e o
 *     corpo do evento antigo de pedido da Loja Integrada;
 *   - o que FICA: a linha, as chaves que os crons conferem, o evento pendente,
 *     o recente, o abaixo do piso mesmo pedindo 1 dia, e o histórico do canal.
 *
 * SABOTAGEM: trocar o piso do corpo por `greatest(..., 1)` reprova "o piso de
 * 14 dias mora no corpo"; tirar `status in ('done','dead')` reprova "pendente";
 * tirar o `create index` reprova "a varredura anda pelo índice parcial".
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 2,
});

const ORG = "a9761000-0000-4000-8000-000000000001";
const PESSOAIS = ["Maria Prova", "maria.prova@exemplo.com.br", "11987654321", "Rua da Prova"];

const PEDIDO_ANTIGO = {
  id: 9001,
  valor_total: 259.9,
  cliente: { id: 412, nome: "Maria Prova", email: "maria.prova@exemplo.com.br", telefone_celular: "11987654321" },
  endereco_entrega: { logradouro: "Rua da Prova", numero: "42" },
};

type Linha = { status: string; dias: number; event_type: string; entity_kind: string; payload: Record<string, unknown> };

const LINHAS: Record<string, Linha> = {
  mensagem: {
    status: "done", dias: 20, event_type: "message.received", entity_kind: "message",
    payload: { message_id: "m-1", conversation_id: "c-1", body_preview: "Oi, aqui é a Maria Prova" },
  },
  telefone: {
    status: "dead", dias: 20, event_type: "contact.phone_added", entity_kind: "contact",
    payload: { phone_number: "+5511987654321" },
  },
  gatilhoDeTempo: {
    status: "done", dias: 20, event_type: "lead.time_elapsed", entity_kind: "lead",
    payload: { rule_id: "r-1", ancora: "2026-11-01", title: "Maria Prova" },
  },
  recente: {
    status: "done", dias: 3, event_type: "message.received", entity_kind: "message",
    payload: { message_id: "m-2", body_preview: "Maria Prova" },
  },
  abaixoDoPiso: {
    status: "done", dias: 10, event_type: "message.received", entity_kind: "message",
    payload: { message_id: "m-3", body_preview: "Maria Prova" },
  },
  pendente: {
    status: "pending", dias: 20, event_type: "message.received", entity_kind: "message",
    payload: { message_id: "m-4", body_preview: "Maria Prova" },
  },
  canal: {
    status: "done", dias: 20, event_type: "channel_session.status_changed", entity_kind: "channel_session",
    payload: { from_status: "WORKING", to_status: "FAILED", phone_number: "+5511900000000" },
  },
  pedidoAntigo: {
    status: "done", dias: 20, event_type: "loja_integrada.order_created", entity_kind: "loja_integrada_webhook",
    payload: PEDIDO_ANTIGO,
  },
  pedidoNovo: {
    status: "done", dias: 20, event_type: "loja_integrada.order_updated", entity_kind: "loja_integrada_webhook",
    payload: { webhook_event_log_id: "a9761000-0000-4000-8000-0000000000aa", pedido_id: "9001" },
  },
};

const ids: Record<string, string> = {};
let esvaziadas = 0;

async function payload(nome: string): Promise<Record<string, unknown>> {
  const { rows } = await pool.query<{ payload: Record<string, unknown> }>(
    `select payload from event_log where id = $1`,
    [ids[nome]],
  );
  const linha = rows[0];
  if (!linha) throw new Error(`a linha ${nome} sumiu — a função não pode apagar linha`);
  return linha.payload;
}

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
     values ($1, 'conteudo-de-eventos', 'Org de Prova', 'Org de Prova') on conflict (id) do nothing`,
    [ORG],
  );
  for (const [nome, l] of Object.entries(LINHAS)) {
    const { rows } = await pool.query<{ id: string }>(
      `insert into event_log (organization_id, event_type, entity_kind, payload, status, created_at)
       values ($1, $2, $3, $4::jsonb, $5, now() - make_interval(days => $6))
       returning id`,
      [ORG, l.event_type, l.entity_kind, JSON.stringify(l.payload), l.status, l.dias],
    );
    ids[nome] = rows[0]!.id;
  }
  // Controle: o teste tem conteúdo para a função tirar.
  expect(JSON.stringify(await payload("pedidoAntigo"))).toContain("Maria Prova");
  // `p_retencao_dias = 1` de propósito: o piso de 14 tem de valer mesmo assim.
  const { rows } = await pool.query<{ n: number }>(
    `select public.fn_esvaziar_conteudo_de_eventos_processados(1, 10000) as n`,
  );
  esvaziadas = rows[0]!.n;
});

afterAll(async () => {
  await pool.query(`delete from event_log where organization_id = $1`, [ORG]);
  await pool.end();
});

describe("conteúdo de evento processado sai aos 14 dias; a linha fica", () => {
  it("a mensagem processada perde a prévia e mantém os identificadores", async () => {
    expect(await payload("mensagem")).toEqual({ message_id: "m-1", conversation_id: "c-1" });
  });

  it("o evento morto também é esvaziado", async () => {
    expect(await payload("telefone")).toEqual({});
  });

  it("as chaves que o cron de tempo confere ficam", async () => {
    expect(await payload("gatilhoDeTempo")).toEqual({ rule_id: "r-1", ancora: "2026-11-01" });
  });

  it("o pedido antigo da Loja Integrada vira só identificadores", async () => {
    const p = await payload("pedidoAntigo");
    expect(p).toEqual({ pedido_id: "9001" });
    for (const valor of PESSOAIS) expect(JSON.stringify(p)).not.toContain(valor);
  });

  it("o pedido no formato novo não é tocado", async () => {
    expect(await payload("pedidoNovo")).toEqual(LINHAS.pedidoNovo!.payload);
  });

  it("recente, pendente e histórico do canal ficam inteiros", async () => {
    expect(await payload("recente")).toEqual(LINHAS.recente!.payload);
    expect(await payload("pendente")).toEqual(LINHAS.pendente!.payload);
    expect(await payload("canal")).toEqual(LINHAS.canal!.payload);
  });

  it("o piso de 14 dias mora no corpo: pedir 1 dia não alcança o de 10", async () => {
    expect(await payload("abaixoDoPiso")).toEqual(LINHAS.abaixoDoPiso!.payload);
  });

  it("conta o que esvaziou, e a segunda rodada não reescreve o que já saiu", async () => {
    expect(esvaziadas).toBeGreaterThanOrEqual(4);
    const antes = await pool.query(`select id, updated_at from event_log where organization_id = $1 order by id`, [ORG]);
    await pool.query(`select public.fn_esvaziar_conteudo_de_eventos_processados(1, 10000)`);
    const depois = await pool.query(`select id, updated_at from event_log where organization_id = $1 order by id`, [ORG]);
    expect(depois.rows).toEqual(antes.rows);
  });

  it("o esvaziado leva a marca que o Reenviar e o Disparar leem; o intocado não", async () => {
    const marca = async (nome: string) => {
      const { rows } = await pool.query<{ m: string | null }>(
        `select metadata->>'conteudo_esvaziado_em' as m from event_log where id = $1`,
        [ids[nome]],
      );
      return rows[0]?.m ?? null;
    };
    expect(await marca("mensagem")).not.toBeNull();
    expect(await marca("pedidoAntigo")).not.toBeNull();
    expect(await marca("recente")).toBeNull();
    expect(await marca("pedidoNovo")).toBeNull();
  });

  it("a varredura anda pelo índice parcial, não pela tabela inteira", async () => {
    // O índice guarda só o que ainda tem conteúdo: a rodada não relê o que já
    // esvaziou. Sem ele, cada lote faz seq scan no `event_log` inteiro.
    const cliente = await pool.connect();
    try {
      await cliente.query("begin");
      await cliente.query("set local enable_seqscan = off");
      // A consulta vem do CORPO instalado da função, não de uma cópia: se o
      // predicado da função se afastar do índice, o plano deixa de usá-lo.
      const def = await cliente.query<{ d: string }>(
        `select pg_get_functiondef('public.fn_esvaziar_conteudo_de_eventos_processados(int,int)'::regprocedure) as d`,
      );
      const selecao = /with vencidos as \(\s*([\s\S]*?)\)\s*update public\.event_log/.exec(def.rows[0]!.d)?.[1];
      expect(selecao, "não achei a seleção da função").toBeTruthy();
      const consulta = selecao!.replaceAll("v_dias", "14").replaceAll("v_limite", "1000");
      const { rows } = await cliente.query<{ "QUERY PLAN": unknown }>(`explain (format json) ${consulta}`);
      await cliente.query("rollback");
      expect(JSON.stringify(rows[0]?.["QUERY PLAN"])).toContain("event_log_conteudo_a_esvaziar_idx");
    } finally {
      cliente.release();
    }
  });

  it("anon e authenticated não executam a função", async () => {
    const { rows } = await pool.query<{ anon: boolean; autenticado: boolean }>(
      `select has_function_privilege('anon', 'public.fn_esvaziar_conteudo_de_eventos_processados(int,int)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.fn_esvaziar_conteudo_de_eventos_processados(int,int)', 'execute') as autenticado`,
    );
    expect(rows[0]).toEqual({ anon: false, autenticado: false });
  });
});
