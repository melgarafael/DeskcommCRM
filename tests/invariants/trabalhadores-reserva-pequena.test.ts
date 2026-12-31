import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type * as Deps from "@/lib/agent-engine/agent/request-deps";
import { comTravaDaMelhoria } from "@/lib/ai/apply-proposal";
import { createAdminClient } from "@/lib/supabase/admin";
import { avancarEnsaios, criarEnsaio, TETOS_DO_ENSAIO } from "@/lib/trabalhadores/ensaio/ensaio";
import { agenteAlterar } from "@/lib/trabalhadores/operacoes/agente";
import { andarPropostas, aplicarProposta } from "@/lib/trabalhadores/propostas/aplicar";
import { RecusaDeProposta } from "@/lib/trabalhadores/propostas/comum";

import { bancoDasOperacoes } from "../support/operacoes-pg";
import { agenteNoAr, decidir, pedir, pessoaDe, propondo } from "../support/propostas-pg";
import { abrirEmpresa, instalar, linhas, pool, valor, varrer, type Empresa } from "./trabalhadores-apoio";

/**
 * Reserva de duas conexões, como numa instalação pequena, e muita gente trabalhando ao mesmo tempo. Quem segura uma
 * conexão enquanto pede outra trava aqui: a espera por uma livre acaba em cinco segundos. Só dados fictícios.
 */

const fornecedor = vi.hoisted(() => ({ demora: 0, saidas: [] as Array<number | undefined> }));
const reserva = vi.hoisted(() => ({ pool: null as unknown }));

vi.mock("@/lib/audit", async (original) => ({ ...(await original<object>()), audit: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => reserva.pool }));
// O turno de verdade, com o fornecedor dublado e lento.
vi.mock("@/lib/agent-engine/agent/request-deps", async (original) => {
  const { requestTurnDeps } = await original<typeof Deps>();
  const { wrapLanguageModel } = await import("ai");
  return {
    requestTurnDeps: () => {
      process.env.INTERNAL_AGENT_RUN_STUB = "true";
      const deps = requestTurnDeps();
      delete process.env.INTERNAL_AGENT_RUN_STUB;
      const { anthropic } = deps.registry!;
      const lento: typeof anthropic = (...args) =>
        wrapLanguageModel({
          model: anthropic!(...args) as Parameters<typeof wrapLanguageModel>[0]["model"],
          middleware: {
            wrapGenerate: async ({ doGenerate, params }) => {
              fornecedor.saidas.push(params.maxOutputTokens);
              await new Promise((ok) => setTimeout(ok, fornecedor.demora));
              return doGenerate();
            },
          },
        });
      return { ...deps, registry: { ...deps.registry, anthropic: lento } };
    },
  };
});

if (!process.env.TEST_DB_CONTAINER) throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
const URL_DO_BANCO = `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`;
process.env.SUPABASE_DB_URL = URL_DO_BANCO;
process.env.ANTHROPIC_API_KEY = "chave-ficticia";
pg.types.setTypeParser(1184, (v) => v);
pg.types.setTypeParser(1700, Number);
pg.types.setTypeParser(20, Number);

const pequena = new pg.Pool({ connectionString: URL_DO_BANCO, max: 2, connectionTimeoutMillis: 5_000 });
reserva.pool = pequena;
// O acesso pela API não usa a reserva: tem as conexões dele.
const admin = bancoDasOperacoes(pool);
let e: Empresa;
let dono: { userId: string; role: "admin" };

beforeAll(async () => {
  await instalar();
  await pool.query(
    `with v as (insert into public.playbook_versions (organization_id, layer, content) values (null, 'platform', 'Regras fictícias.') returning id)
     insert into public.playbook_pointers (organization_id, layer, version_id) select null, 'platform', id from v`,
  );
});
beforeEach(async () => {
  vi.mocked(createAdminClient).mockReturnValue(admin as never);
  await pool.query("update public.trabalhadores_ensaios set situacao = 'falhou' where situacao in ('na_fila', 'rodando')");
  fornecedor.demora = 0;
  fornecedor.saidas = [];
  e = await abrirEmpresa();
  dono = (await pessoaDe(e.org, "admin")) as typeof dono;
});
afterAll(() => Promise.all([pool.end(), pequena.end()]));

const alvo = (id: string) => ({ orgId: e.org, propostaId: id, requestId: "r" });
const esperar = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

async function alterar(nome: string) {
  const a = await agenteNoAr(e.org, dono.userId, undefined, nome);
  const { id } = await pedir(admin, await propondo(e), "agente.alterar", { agent_id: a.agente, instrucoes: { anexar_ao_final: "Avise que a entrega leva dois dias." } });
  return { ...a, id };
}
const ensaiar = (propostaId: string) =>
  criarEnsaio(admin, pequena, { orgId: e.org, autor: dono.userId, requestId: "r", por: "pessoa" }, { proposta_id: propostaId, casos: [{ pergunta: "Vocês entregam no bairro fictício?" }] });
/** Quem chega com outro pedido sendo criado é avisado na hora, e pede de novo. */
async function insistir(propostaId: string): Promise<string> {
  for (let n = 0; n < 200; n += 1) {
    try {
      return (await ensaiar(propostaId)).id;
    } catch (erro) {
      if (!(erro instanceof RecusaDeProposta) || erro.codigo !== "ensaio_em_andamento") throw erro;
      await esperar(20);
    }
  }
  throw new Error("nunca chegou a vez");
}
const situacoes = (tabela: string, ids: string[]) =>
  linhas<{ s: string }>(`select situacao as s from public.${tabela} where id = any($1)`, [ids]).then((l) => l.map((x) => x.s));
const versoesNovas = (agente: string) =>
  valor<number>("select count(*)::int from public.ai_agent_versions where agent_id = $1 and system_prompt like '%dois dias%' and published_at is not null", [agente]);

describe("reserva de duas conexões", () => {
  it("cinco propostas e cinco testes juntos terminam, nada entra duas vezes, e quem caiu no meio é recuperado", async () => {
    const propostas = [];
    const testes = [];
    for (let n = 0; n < 5; n += 1) propostas.push(await alterar(`Aplica ${n}`));
    for (let n = 0; n < 5; n += 1) testes.push(await alterar(`Testa ${n}`));
    for (const p of propostas) await decidir(admin, e.org, p.id, dono);
    const real = agenteAlterar.aplicar;
    const aplicar = vi.spyOn(agenteAlterar, "aplicar").mockImplementation(async (...args) => {
      await esperar(200);
      return real(...args);
    });
    fornecedor.demora = 200;

    // Os cinco pedidos de teste chegam juntos.
    const ensaios = await Promise.all(testes.map((t) => insistir(t.id)));

    // Um processo pegou a primeira proposta, outro o primeiro teste, e os dois sumiram.
    await pool.query("select public.fn_trabalhadores_pegar_item($1, $2)", [e.org, propostas[0]!.id]);
    await pool.query("update public.trabalhadores_itens set aplicando_desde = now() - interval '6 minutes' where proposta_id = $1", [propostas[0]!.id]);
    await pool.query("update public.trabalhadores_ensaios set situacao = 'rodando' where id = $1", [ensaios[0]]);
    await pool.query(
      `update public.trabalhadores_ensaio_casos set atual = jsonb_build_object('situacao', 'rodando', 'desde', now() - interval '11 minutes', 'texto', null,
         'acoes', '[]'::jsonb, 'bloqueada', false, 'passou', false, 'codigo', null, 'custo_microdolares', null, 'tokens', 0) where ensaio_id = $1`,
      [ensaios[0]],
    );
    await varrer();
    await pool.query(
      "update public.trabalhadores_itens set aplicando_desde = null where proposta_id = $1 and situacao = 'incerto'", [propostas[0]!.id],
    );

    const relogio = async () => {
      for (let n = 0; n < 30 && (await avancarEnsaios(admin, pequena, "r")) > 0; n += 1);
    };
    const feitas = await Promise.allSettled([
      ...propostas.slice(1).flatMap((p) => [aplicarProposta(admin, pequena, alvo(p.id)), aplicarProposta(admin, pequena, alvo(p.id))]),
      relogio(), relogio(), relogio(),
      andarPropostas(admin, pequena, "r"),
    ]);
    expect(feitas.filter((f) => f.status === "rejected")).toEqual([]);
    for (let n = 0; n < 5; n += 1) await relogio();

    expect(await situacoes("trabalhadores_propostas", propostas.slice(1).map((p) => p.id))).toEqual(Array(4).fill("aplicada"));
    expect(await Promise.all(propostas.map((p) => versoesNovas(p.agente)))).toEqual([0, 1, 1, 1, 1]);
    expect(aplicar).toHaveBeenCalledTimes(4);
    // Quem caiu não repete: o efeito foi procurado, e passados dez minutos fica dito que não aconteceu.
    const db = await pool.connect();
    await db.query("set session_replication_role = replica");
    await db.query("update public.trabalhadores_eventos set created_at = now() - interval '11 minutes' where tipo = 'item_incerto' and dados ->> 'proposta_id' = $1", [propostas[0]!.id]);
    await db.query("set session_replication_role = origin");
    db.release();
    await andarPropostas(admin, pequena, "r");
    expect(await situacoes("trabalhadores_itens", [await valor("select id from public.trabalhadores_itens where proposta_id = $1", [propostas[0]!.id])])).toEqual(["recusado"]);

    // Todo teste terminou, com uma execução por versão; no que caiu, só a versão que faltava rodou.
    expect((await situacoes("trabalhadores_ensaios", ensaios)).filter((s) => !["concluido", "falhou"].includes(s))).toEqual([]);
    const rodadas = await linhas<{ n: number }>("select count(*)::int as n from public.ai_agent_runs where organization_id = $1 group by agent_version_id", [e.org]);
    expect(rodadas).toHaveLength(9);
    expect(rodadas.every((r) => r.n === 1)).toBe(true);

    // Toda chamada saiu com limite, e nenhum teste passou do teto.
    expect(fornecedor.saidas.length).toBeGreaterThanOrEqual(9);
    expect(fornecedor.saidas.every((s) => typeof s === "number" && s > 0)).toBe(true);
    const custos = await linhas<{ c: number }>("select custo_microdolares as c from public.trabalhadores_ensaios where id = any($1)", [ensaios]);
    expect(custos.every((x) => x.c > 0 && x.c <= TETOS_DO_ENSAIO.custo * 10_000)).toBe(true);
    aplicar.mockRestore();
  }, 120_000);

  it.each([
    ["um décimo de centavo a resposta sai menor", 9_000, null],
    ["quase nada a chamada nem sai", 9_999, "limite_de_custo"],
    ["nada a chamada nem sai", 10_000, "verba_esgotada"],
  ])("sobrando %s, e a verba não é ultrapassada", async (_nome, usado, codigo) => {
    const t = await alterar("Verba curta");
    const ensaio = (await ensaiar(t.id)).id;
    const tarefa = await valor<string>("select tarefa_id from public.trabalhadores_ensaios where id = $1", [ensaio]);
    await pool.query("update public.trabalhadores_execucoes set custo_microdolares = 0 where tarefa_id = $1", [tarefa]);
    await pool.query("update public.trabalhadores_tarefas set verba_centavos = 1, gasto_microdolares = $2 where id = $1", [tarefa, usado]);
    for (let n = 0; n < 4; n += 1) await avancarEnsaios(admin, pequena, "r");
    if (codigo) expect(fornecedor.saidas).toEqual([]);
    else {
      expect(fornecedor.saidas.length).toBeGreaterThan(0);
      expect(Math.max(...fornecedor.saidas.map(Number))).toBeLessThan(4096);
    }
    expect(await valor<number>("select public.fn_trabalhadores_comprometido($1, $2)", [e.org, tarefa])).toBeLessThanOrEqual(10_000);
    if (codigo) expect(await linhas("select atual ->> 'codigo' as a from public.trabalhadores_ensaio_casos where ensaio_id = $1", [ensaio])).toEqual([{ a: codigo }]);
  });

  it("cinco decisões de melhoria juntas terminam: quem está com a trava usa a mesma conexão", async () => {
    const ids: string[] = [];
    for (let n = 0; n < 5; n += 1) {
      ids.push(await valor<string>(
        `insert into public.flywheel_distiller_proposals (organization_id, run_id, dataset, type, target, content, evidence)
         values ($1, gen_random_uuid(), 'live', 'org_memory_entry', 'memory_hygiene', $2, '{}') returning id`,
        [e.org, `Regra fictícia ${n}.`],
      ));
    }
    const { detalharLinha, decidirLinha } = await import("@/lib/trabalhadores/propostas/fila");
    const telas = await Promise.all(ids.map((id) => detalharLinha(admin, pequena, e.org, id, dono)));
    await Promise.all(ids.map((id, n) =>
      decidirLinha(admin, pequena, { orgId: e.org, requestId: "r", quem: dono }, id, { decisao: "rejeitar", impressao: telas[n]!.impressao, excluidos: [] })));
    expect(await valor("select count(*)::int from public.flywheel_distiller_proposals where id = any($1) and evidence ? 'descartada_em'", [ids])).toBe(5);
    // Recusa no meio não deixa nada gravado nem a trava presa.
    await expect(comTravaDaMelhoria(pequena, ids[0]!, async (db) => {
      await db.query("update public.flywheel_distiller_proposals set evidence = '{}' where id = $1", [ids[0]]);
      throw new Error("recusada");
    })).rejects.toThrow("recusada");
    expect(await valor("select evidence ? 'descartada_em' from public.flywheel_distiller_proposals where id = $1", [ids[0]])).toBe(true);
  });
});
