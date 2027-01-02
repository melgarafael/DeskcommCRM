import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createAdminClient } from "@/lib/supabase/admin";
import { avancarEnsaios, criarEnsaio, liberarCaso, TETOS_DO_ENSAIO, verEnsaio, type MotorDoEnsaio } from "@/lib/trabalhadores/ensaio/ensaio";
import { exigirQueNadaSegureAMelhoria } from "@/lib/trabalhadores/ensaio/protegidas";
import { aplicarProposta } from "@/lib/trabalhadores/propostas/aplicar";
import type * as ModelosDoPlano from "@/lib/ai/modelos-do-plano/regra";
import { versaoForaDoPlano } from "@/lib/ai/modelos-do-plano/regra";
import { MODELO_FORA_DO_PLANO } from "@/lib/ai/modelos-do-plano/vocabulario";
import { SERVICOS } from "@/lib/trabalhadores/ferramentas/ligacao";
import type { CtxDoTrabalhador } from "@/lib/trabalhadores/ferramentas/servicos";
import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";
import { audit } from "@/lib/audit";
import { RecusaDeProposta } from "@/lib/trabalhadores/propostas/comum";
import { proporMudanca } from "@/lib/trabalhadores/propostas/criar";
import { registrarEvento } from "@/lib/trabalhadores/analise/banco";
import { detalharLinha } from "@/lib/trabalhadores/propostas/fila";
import type { CasoEscrito } from "@/lib/trabalhadores/respostas";

import { bancoDasOperacoes } from "../support/operacoes-pg";
import { agenteNoAr, agenteNuncaPublicado, decidir, pedir, pessoaDe, propondo, versaoDoAgente } from "../support/propostas-pg";
import { abrirEmpresa, criar, eventos, instalar, linhas, mudar, pool, valor, type Empresa } from "./trabalhadores-apoio";

/** O ensaio contra o Postgres real; quem responde pela IA é um dublê. Só dados fictícios. */

vi.mock("@/lib/audit", async (original) => ({ ...(await original<object>()), audit: vi.fn() }));
// A regra em si tem teste próprio; aqui se prova que o pedido de teste pergunta a ela, e com a versão certa.
vi.mock("@/lib/ai/modelos-do-plano/regra", async (original) => ({ ...(await original<typeof ModelosDoPlano>()), versaoForaDoPlano: vi.fn(async () => false) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

if (!process.env.TEST_DB_CONTAINER) throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
process.env.SUPABASE_DB_URL = `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`;
process.env.ANTHROPIC_API_KEY = "chave-ficticia";
pg.types.setTypeParser(1184, (v) => v);
pg.types.setTypeParser(1700, Number);
// `bigint` chega como número pelo PostgREST.
pg.types.setTypeParser(20, Number);

const admin = bancoDasOperacoes(pool);
let e: Empresa;
let dono: { userId: string; role: "admin" };
let a: Awaited<ReturnType<typeof agenteNoAr>>;

beforeAll(async () => {
  await instalar();
});
beforeEach(async () => {
  vi.mocked(createAdminClient).mockReturnValue(admin as never);
  // Cada caso começa sem ensaio de outro na vez.
  await pool.query("update public.trabalhadores_ensaios set situacao = 'falhou' where situacao in ('na_fila', 'rodando')");
  e = await abrirEmpresa();
  dono = (await pessoaDe(e.org, "admin")) as typeof dono;
  a = await agenteNoAr(e.org, dono.userId);
});
afterAll(() => pool.end());

/** Uma conversa que o agente atendeu: contexto, a pergunta e a resposta que ele deu depois dela. */
async function conversa(n: number, contato: Record<string, unknown> = {}, grupo = false) {
  const [pessoa, id] = [randomUUID(), randomUUID()];
  await pool.query(
    "insert into public.contacts (id, organization_id, display_name, is_personal, is_anonymized, anonymized_at) values ($1, $2, 'Contato fictício', $3, $4, case when $4 then now() end)",
    [pessoa, e.org, contato.is_personal ?? false, contato.is_anonymized ?? false],
  );
  await pool.query(
    "insert into public.conversations (id, organization_id, contact_id, channel_session_id, is_group) values ($1, $2, $3, $4, $5)",
    [id, e.org, pessoa, a.canal, grupo],
  );
  const falas: Array<[string, string, string | null, number]> = [
    ["inbound", `Oi ${n}`, null, 40], ["outbound", `Olá ${n}, como posso ajudar?`, "ai", 30],
    ["inbound", `Pergunta ${n}: vocês entregam?`, null, 20], ["outbound", `RESPOSTA POSTERIOR ${n}`, "ai", 10],
  ];
  for (const [direcao, texto, via, minutos] of falas) {
    await pool.query(
      `insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_via, sent_at, created_at)
       values ($1, $2, $3, $4, 'text', $5, 'delivered', $6, coalesce($7, 'external_device'), now() - make_interval(mins => $8), now() - make_interval(mins => $8))`,
      [e.org, id, a.canal, pessoa, direcao, texto, via, minutos + n * 60],
    );
  }
  return { id, pessoa };
}

type Pedido = Parameters<MotorDoEnsaio["responder"]>[1];
const pronta = (texto: string, extra: Record<string, unknown> = {}) => ({
  ok: true as const,
  data: { run_id: randomUUID(), status: "ok", final_text: texto, tool_calls: [], guardrails: { passou: true }, stub: false, cost_cents: 1, tokens_in: 100, tokens_out: 20, ...extra },
});
function motor(responder?: (p: Pedido) => ReturnType<typeof pronta>, melhor: "melhor" | "pior" | "igual" = "melhor") {
  const pedidos: Pedido[] = [];
  const julgados: string[] = [];
  return {
    pedidos, julgados,
    responder: async (_admin: unknown, p: Pedido) => {
      pedidos.push(p);
      return responder ? responder(p) : pronta(p.versionId === a.versao ? "Resposta antiga" : "Resposta nova");
    },
    julgar: async (caso: { id: string }) => {
      julgados.push(caso.id);
      return { resultado: melhor, motivo: "mais_clara", custo_microdolares: 500 };
    },
  } as unknown as MotorDoEnsaio & { pedidos: Pedido[]; julgados: string[] };
}
async function rodar(m: MotorDoEnsaio) {
  for (let i = 0; i < 12 && (await avancarEnsaios(admin, pool, "r", m)) > 0; i += 1);
}
const recusa = (p: Promise<unknown>): Promise<string> =>
  p.then(() => "passou", (erro: unknown) => {
    if (erro instanceof RecusaDeProposta) return erro.codigo;
    throw erro;
  });
const quem = (tarefaId: string | null = null) => ({ orgId: e.org, autor: dono.userId, requestId: "r", tarefaId, por: "pessoa" as const });
const alvo = (id: string) => ({ orgId: e.org, propostaId: id, requestId: "r" });
async function proposta(dados: Record<string, unknown> = {}) {
  const p = await propondo(e, dados);
  const { id } = await pedir(admin, p, "agente.alterar", { agent_id: a.agente, instrucoes: { anexar_ao_final: "Avise que a entrega leva dois dias." } });
  return { id, tarefa: p.tarefaId };
}
const ensaiar = async (casos: CasoEscrito[] = []) => {
  const p = await proposta();
  return { ...p, ensaio: (await criarEnsaio(admin, pool, quem(), { proposta_id: p.id, casos })).id };
};

describe("os casos", () => {
  it("param na pergunta: a resposta dada depois não chega a ninguém", async () => {
    for (let i = 1; i <= 4; i += 1) await conversa(i);
    const { ensaio, tarefa } = await ensaiar();
    const gravados = JSON.stringify(await linhas("select * from public.trabalhadores_ensaio_casos where ensaio_id = $1", [ensaio]));
    expect(gravados).toContain("Pergunta 1");
    expect(gravados).toContain("Olá 1, como posso ajudar?");
    expect(gravados).not.toContain("RESPOSTA POSTERIOR");
    const m = motor();
    await rodar(m);
    expect(m.pedidos).toHaveLength(8);
    expect(JSON.stringify(m.pedidos)).not.toContain("RESPOSTA POSTERIOR");
    expect(await verEnsaio(admin, pool, e.org, ensaio, "pessoa")).toMatchObject({
      situacao: "concluido", placar: { casos: 4, melhor: 4, igual: 0, pior: 0, sem_veredito: 0 }, custo_microdolares: 8 * 10_000 + 4 * 500,
    });
    expect(await eventos(tarefa)).toEqual(expect.arrayContaining(["ensaio_iniciado", "ensaio_concluido"]));
  });

  it("contato pessoal, excluído e grupo não viram caso", async () => {
    await conversa(1, { is_personal: true });
    await conversa(2, { is_anonymized: true });
    await conversa(3, {}, true);
    const p = await proposta();
    expect(await recusa(criarEnsaio(admin, pool, quem(), { proposta_id: p.id }))).toBe("ensaio_sem_casos");
    await conversa(4);
    const { id } = await criarEnsaio(admin, pool, quem(), { proposta_id: p.id });
    expect((await verEnsaio(admin, pool, e.org, id, "pessoa")).casos).toHaveLength(1);
  });

  it("os reservados saem do que ninguém leu, e o trabalhador só vê o veredito deles", async () => {
    const lidas = [];
    for (let i = 1; i <= 6; i += 1) lidas.push((await conversa(i)).id);
    const p = await proposta();
    const execucao = await valor("select execucao_id from public.trabalhadores_propostas where id = $1", [p.id]);
    for (const id of lidas.slice(0, 4)) {
      await pool.query("insert into public.trabalhadores_leituras (organization_id, execucao_id, conversation_id, inteira) values ($1, $2, $3, true)", [e.org, execucao, id]);
    }
    const { id } = await criarEnsaio(admin, pool, quem(), { proposta_id: p.id });
    const origem = await linhas<{ c: string }>("select origem_conversation_id as c from public.trabalhadores_ensaio_casos where ensaio_id = $1 and reservado", [id]);
    expect(new Set(origem.map((o) => o.c))).toEqual(new Set(lidas.slice(4)));
    await rodar(motor());
    const doTrabalhador = await verEnsaio(admin, pool, e.org, id, "trabalhador");
    for (const c of doTrabalhador.casos.filter((x) => x.reservado)) {
      expect(c).toMatchObject({ pergunta: null, atual: null, candidata: null, veredito: { resultado: "melhor" } });
    }
    expect(doTrabalhador.casos.filter((x) => !x.reservado).every((c) => c.pergunta !== null)).toBe(true);
    expect((await verEnsaio(admin, pool, e.org, id, "pessoa")).casos.every((c) => c.pergunta !== null)).toBe(true);
  });
});

describe("a isenção do teste", () => {
  it("quem leu a semana inteira ainda é avaliado pelo que não leu; período pedido por alguém vale", async () => {
    const lidas = [];
    for (let i = 1; i <= 41; i += 1) lidas.push((await conversa(i)).id);
    const antiga = (await conversa(20 * 24)).id;
    const p = await proposta();
    const execucao = await valor<string>("select execucao_id from public.trabalhadores_propostas where id = $1", [p.id]);
    await pool.query(
      "insert into public.trabalhadores_leituras (organization_id, execucao_id, conversation_id, inteira) select $1, $2, unnest($3::uuid[]), true", [e.org, execucao, lidas],
    );
    await pool.query("update public.trabalhadores_tarefas set periodo_inicio = now() - interval '7 days', periodo_fim = now() where id = $1", [p.tarefa]);
    const reservados = async () => {
      const { id } = await criarEnsaio(admin, pool, quem(), { proposta_id: p.id });
      await pool.query("update public.trabalhadores_ensaios set situacao = 'falhou' where id = $1", [id]);
      return (await linhas<{ c: string }>("select origem_conversation_id as c from public.trabalhadores_ensaio_casos where ensaio_id = $1 and reservado", [id])).map((l) => l.c);
    };
    expect(await reservados()).toEqual([]);
    // Quem leu foi a tarefa mãe, e só ela tem a marca de que ninguém pediu o período. A filha com datas próprias fica nelas.
    const mae = await criar(e);
    await pool.query("update public.trabalhadores_tarefas set tarefa_mae_id = $2 where id = $1", [p.tarefa, mae]);
    await registrarEvento(admin, e.org, mae, null, "ferramenta_chamada", { sem_data: true });
    expect(await reservados()).toEqual([]);
    await pool.query("update public.trabalhadores_tarefas m set periodo_inicio = f.periodo_inicio, periodo_fim = f.periodo_fim from public.trabalhadores_tarefas f where m.id = $1 and f.id = $2", [mae, p.tarefa]);
    expect(await reservados()).toEqual([antiga]);
  });

  it("conversa que o trabalhador já viu em outro teste não volta como reservada", async () => {
    for (let i = 1; i <= 8; i += 1) await conversa(i);
    const p = await proposta();
    const ensaio = async () => {
      const { id } = await criarEnsaio(admin, pool, quem(), { proposta_id: p.id });
      await pool.query("update public.trabalhadores_ensaios set situacao = 'falhou' where id = $1", [id]);
      return linhas<{ c: string; reservado: boolean }>("select origem_conversation_id as c, reservado from public.trabalhadores_ensaio_casos where ensaio_id = $1", [id]);
    };
    const primeiro = await ensaio();
    const reservadas = primeiro.filter((c) => c.reservado).map((c) => c.c);
    expect([primeiro.length, reservadas.length]).toEqual([8, TETOS_DO_ENSAIO.casosReservados]);
    const execucao = await valor("select execucao_id from public.trabalhadores_propostas where id = $1", [p.id]);
    await pool.query(
      "insert into public.trabalhadores_leituras (organization_id, execucao_id, conversation_id, inteira) select $1, $2, unnest($3::uuid[]), true", [e.org, execucao, reservadas],
    );
    expect((await ensaio()).filter((c) => c.reservado)).toEqual([]);
  });

  it("quem compara recebe o que os documentos do agente dizem, e só os dele", async () => {
    await conversa(1);
    const material = async (texto: string, tipo = "faq") => {
      const [fonte, versao] = [randomUUID(), randomUUID()];
      await pool.query("insert into public.ai_knowledge_versions (id, organization_id, agent_id, version_number, is_active) values ($1, $2, $3, (random() * 1e6)::int, false)", [versao, e.org, a.agente]);
      await pool.query(
        "insert into public.ai_knowledge_sources (id, organization_id, source_type, name, status, chunks_count, active_kb_version_id) values ($1::uuid, $2, $4, $1::uuid::text, 'ready', 1, $3)",
        [fonte, e.org, versao, tipo],
      );
      await pool.query(
        `insert into public.ai_chunks (organization_id, knowledge_source_id, kb_version_id, position, content, content_hash, token_count, embedding)
         values ($1, $2::uuid, $3, 0, $4, $2::uuid::text, 9, array_fill(0.1::real, array[1536])::vector)`,
        [e.org, fonte, versao, texto],
      );
      return fonte;
    };
    const preco = await material("O corte de cabelo custa R$ 80.");
    const longo = await material(`Corte de cabelo: ${"regra da casa ".repeat(600)}`);
    const arquivado = await material("O corte de cabelo custava R$ 50.");
    const conversas = await material("Cliente: o corte de cabelo custa R$ 30, me falaram.", "conversas");
    await material("O corte de cabelo custa R$ 999 na tabela que este agente não usa.");
    const p = await propondo(e);
    const { id } = await pedir(admin, p, "agente.alterar", { agent_id: a.agente, configuracoes: { materiais_adicionar: [preco, longo, arquivado, conversas] } });
    await pool.query("update public.ai_knowledge_sources set is_active = false where id = $1", [arquivado]);
    await criarEnsaio(admin, pool, quem(), { proposta_id: id });
    const m = motor((x) => pronta(x.versionId === a.versao ? "Não sei informar." : "O corte de cabelo custa R$ 80."));
    const recebidos: string[][] = [];
    const julgar = m.julgar;
    m.julgar = async (caso, envolver) => {
      recebidos.push(caso.materiais);
      return julgar(caso, envolver);
    };
    await rodar(m);
    expect(recebidos).toHaveLength(1);
    expect(recebidos[0]).toContain("O corte de cabelo custa R$ 80.");
    expect(recebidos[0]!.join("")).not.toMatch(/R\$ (999|50|30)/);
    // O pedido inteiro tem de caber na reserva da comparação.
    const letras = recebidos[0]!.join("");
    expect(letras.length).toBeLessThanOrEqual(TETOS_DO_ENSAIO.letrasDosDocumentos);
    expect(letras).toMatch(/(regra|da|casa) $/);
  });
});

describe("as versões", () => {
  it("ficam paradas: o teste usa a mesma versão que a aprovação publica", async () => {
    await conversa(1);
    const { id, ensaio } = await ensaiar();
    const m = motor();
    await rodar(m);
    const candidata = await valor<string>("select versao_candidata_id from public.trabalhadores_ensaios where id = $1", [ensaio]);
    expect(new Set(m.pedidos.map((p) => p.versionId))).toEqual(new Set([a.versao, candidata]));
    await decidir(admin, e.org, id, dono);
    await aplicarProposta(admin, pool, { orgId: e.org, propostaId: id, requestId: "r" });
    expect(await valor("select published_version_id from public.ai_agents where id = $1", [a.agente])).toBe(candidata);
  });

  it("rascunho escolhido é copiado: editar depois não muda o teste", async () => {
    await conversa(1);
    const rascunho = randomUUID();
    await versaoDoAgente({ org: e.org, agente: a.agente, id: rascunho, numero: 2, prompt: "Rascunho como estava no teste.", modelo: a.modelo, canal: a.canal, autor: dono.userId, status: "draft" });
    const { id } = await criarEnsaio(admin, pool, quem(), { agent_id: a.agente, versao_candidata_id: rascunho });
    await pool.query("update public.ai_agent_versions set system_prompt = 'Rascunho editado depois do pedido.' where id = $1", [rascunho]);
    expect(
      await valor("select v.system_prompt from public.trabalhadores_ensaios n join public.ai_agent_versions v on v.id = n.versao_candidata_id where n.id = $1", [id]),
    ).toBe("Rascunho como estava no teste.");
  });
});

describe("limites", () => {
  it("dois relógios juntos rodam e comparam cada caso uma vez", async () => {
    for (let i = 1; i <= 3; i += 1) await conversa(i);
    await ensaiar();
    const m = motor();
    for (let i = 0; i < 4; i += 1) await Promise.all([rodar(m), rodar(m), rodar(m)]);
    expect(m.pedidos).toHaveLength(6);
    expect(m.julgados).toHaveLength(3);
  });

  it("resposta de mentira derruba o teste em vez de virar placar", async () => {
    await conversa(1);
    const { ensaio } = await ensaiar();
    await rodar(motor(() => pronta("Resposta simulada", { stub: true })));
    expect(await verEnsaio(admin, pool, e.org, ensaio, "pessoa")).toMatchObject({ situacao: "falhou", placar: null });
  });

  it("no teto de custo os casos que faltam não rodam", async () => {
    for (let i = 1; i <= 3; i += 1) await conversa(i);
    const { ensaio } = await ensaiar();
    const m = motor((p) => pronta(p.versionId === a.versao ? "antiga" : "nova", { cost_cents: TETOS_DO_ENSAIO.custo * 0.45 }));
    await rodar(m);
    expect(m.pedidos).toHaveLength(2);
    expect((await verEnsaio(admin, pool, e.org, ensaio, "pessoa")).placar).toMatchObject({ casos: 3, melhor: 1, sem_veredito: 2 });
  });

  it("a pergunta que não foi comparada diz por quê; a que ainda não chegou lá não diz nada", async () => {
    await conversa(1);
    const { ensaio } = await ensaiar();
    const vereditos = async () => (await verEnsaio(admin, pool, e.org, ensaio, "pessoa")).casos.map((c) => c.veredito);
    expect(await vereditos()).toEqual([null]);
    await rodar(motor((p) => pronta(p.versionId === a.versao ? "antiga" : "nova", { cost_cents: TETOS_DO_ENSAIO.custo * 0.6 })));
    expect(await vereditos()).toEqual([{ resultado: null, motivo: "limite_de_custo" }]);
  });

  it("fechar o teste e responder outra pergunta dele ao mesmo tempo terminam os dois", async () => {
    await conversa(1);
    const { ensaio, tarefa } = await ensaiar();
    const outra = await pool.connect();
    try {
      let doOutro: Promise<unknown> | undefined;
      const respiro = () => new Promise((r) => setTimeout(r, 200));
      // Do outro lado, a tarefa e depois o teste, como em toda parte: a tarefa logo antes de o teste ser fechado,
      // e o teste logo depois. Quem fecha ainda tem o que escrever na tarefa.
      const lento = {
        query: pool.query.bind(pool),
        connect: async () => {
          const db = await pool.connect();
          return {
            query: async (texto: string, valores?: unknown[]) => {
              if (!/set situacao = \$3, placar = \$4/.test(texto)) return db.query(texto, valores);
              await outra.query("begin");
              const daTarefa = outra.query("select 1 from public.trabalhadores_tarefas where id = $1 for update", [tarefa]);
              await respiro();
              const r = await db.query(texto, valores);
              doOutro = daTarefa
                .then(() => outra.query("select 1 from public.trabalhadores_ensaios where id = $1 for update", [ensaio]))
                .then(() => outra.query("commit"));
              doOutro.catch(() => undefined);
              await respiro();
              return r;
            },
            release: () => db.release(),
          };
        },
      } as unknown as typeof pool;
      const m = motor();
      for (let i = 0; i < 12 && (await avancarEnsaios(admin, lento, "r", m)) > 0; i += 1);
      await expect(doOutro).resolves.toBeDefined();
      expect(await valor("select situacao from public.trabalhadores_ensaios where id = $1", [ensaio])).toBe("concluido");
    } finally {
      await outra.query("rollback").catch(() => undefined);
      outra.release();
    }
  });

  const gastoDa = (tarefa: string) => valor<number>("select gasto_microdolares from public.trabalhadores_tarefas where id = $1", [tarefa]);
  const custoDo = (ensaio: string) => valor<number>("select custo_microdolares from public.trabalhadores_ensaios where id = $1", [ensaio]);

  it("modelo sem preço conhecido não é testado", async () => {
    await conversa(1);
    const rascunho = randomUUID();
    await versaoDoAgente({ org: e.org, agente: a.agente, id: rascunho, numero: 2, prompt: "Rascunho fictício.", modelo: "modelo-ficticio-sem-preco", canal: a.canal, autor: dono.userId, status: "draft" });
    expect(await recusa(criarEnsaio(admin, pool, quem(), { agent_id: a.agente, versao_candidata_id: rascunho }))).toBe("modelo_sem_preco");
    expect(await valor("select count(*)::int from public.trabalhadores_ensaios where organization_id = $1", [e.org])).toBe(0);
  });

  it("o gasto do teste entra na verba da tarefa, e com ela esgotada nada mais é chamado", async () => {
    for (let i = 1; i <= 3; i += 1) await conversa(i);
    const { ensaio, tarefa, id } = await ensaiar();
    const antes = await gastoDa(tarefa);
    await pool.query("update public.trabalhadores_tarefas set verba_centavos = 30 where id = $1", [tarefa]);
    const m = motor((p) => pronta(p.versionId === a.versao ? "antiga" : "nova", { cost_cents: 15 }));
    await rodar(m);
    expect(m.pedidos).toHaveLength(2);
    expect(m.julgados).toHaveLength(0);
    expect(await custoDo(ensaio)).toBe(300_000);
    expect((await gastoDa(tarefa)) - antes).toBe(300_000);
    expect(await recusa(criarEnsaio(admin, pool, quem(), { proposta_id: id }))).toBe("verba_esgotada");
  });

  const doMes = () => valor<number>("select public.fn_trabalhadores_gasto_do_mes($1)", [e.org]);
  const mesDe = (centavos: number) =>
    pool.query("update public.organizations set settings = jsonb_set(settings, '{trabalhadores,custo_por_mes_centavos}', to_jsonb($2::int)) where id = $1", [e.org, centavos]);

  it("o teste para no teto do mês, somando o que as tarefas já gastaram, e diz por quê", async () => {
    for (let i = 1; i <= 2; i += 1) await conversa(i);
    const { ensaio, id, tarefa } = await ensaiar();
    await mesDe(100);
    await pool.query("update public.trabalhadores_execucoes set modalidade = 'chave', custo_microdolares = 700000 where tarefa_id = $1", [tarefa]);
    const m = motor((p) => pronta(p.versionId === a.versao ? "antiga" : "nova", { cost_cents: 15 }));
    await rodar(m);
    expect(m.pedidos).toHaveLength(2);
    expect(await doMes()).toBe(1_000_000);
    expect((await verEnsaio(admin, pool, e.org, ensaio, "pessoa")).casos.map((c) => c.veredito)).toContainEqual({ resultado: null, motivo: "limite_do_mes" });
    expect(await recusa(criarEnsaio(admin, pool, quem(), { proposta_id: id }))).toBe("limite_do_mes");
  });

  it("teste e tarefa ao mesmo tempo nunca passam do teto do mês", async () => {
    await conversa(1);
    const { ensaio } = await ensaiar();
    await mesDe(100);
    const outra = await criar(e);
    await pool.query("update public.trabalhadores_equipe set custo_por_execucao_centavos = 2000 where organization_id = $1", [e.org]);
    await pool.query("update public.trabalhadores_execucoes set situacao = 'concluida', terminada_em = now() where situacao in ('rodando', 'parando')");
    const [t] = await linhas<{ id: string; posse_id: string }>(
      `update public.trabalhadores_execucoes set situacao = 'rodando', modalidade = 'chave', posse_id = gen_random_uuid(), iniciada_em = now(), prazo_em = now() + interval '1 hour'
        where tarefa_id = $1 returning id, posse_id`, [outra]);
    const reservar = () => valor<{ reservado: number }>("select public.fn_trabalhadores_reservar($1, $2, 1, 300000)", [t!.id, t!.posse_id]);
    const somas: number[] = [];
    // Gasto que ninguém declara vale a reserva inteira.
    const m = motor((p) => {
      p.envolver!({ [PROVEDOR_POR_ASSINATURA]: (() => ({})) as never })[PROVEDOR_POR_ASSINATURA]!("", "modelo");
      return pronta(p.versionId === a.versao ? "antiga" : "nova", { cost_cents: 0 });
    });
    const responder = m.responder.bind(m);
    m.responder = (async (...args: Parameters<typeof responder>) => {
      await reservar();
      somas.push(await doMes());
      return responder(...args);
    }) as never;
    await Promise.all([rodar(m), reservar(), reservar()]);
    somas.push(await doMes());
    expect(somas.length).toBeGreaterThan(1);
    expect(Math.max(...somas)).toBeLessThanOrEqual(1_000_000);
    expect(await custoDo(ensaio)).toBeGreaterThan(0);
  });

  it("o teto por execução do trabalhador também vale para o teste, se for menor", async () => {
    await conversa(1);
    const { ensaio, tarefa } = await ensaiar();
    await pool.query("update public.trabalhadores_equipe set modalidade = 'chave', programa = 'claude_code', custo_por_execucao_centavos = 20 where id = (select trabalhador_id from public.trabalhadores_tarefas where id = $1)", [tarefa]);
    const m = motor((p) => {
      p.envolver!({ [PROVEDOR_POR_ASSINATURA]: (() => ({})) as never })[PROVEDOR_POR_ASSINATURA]!("", "modelo");
      return pronta("Oi", { cost_cents: 0 });
    });
    await rodar(m);
    expect(m.pedidos).toHaveLength(1);
    expect(await custoDo(ensaio)).toBe(180_000);
  });

  it("gasto que a conta não declara conta pela reserva; teste que falha sem chamar ninguém não custa nada", async () => {
    await conversa(1);
    const { ensaio, tarefa } = await ensaiar();
    const m = motor();
    let n = 0;
    await rodar({
      ...m,
      responder: (async (_admin: unknown, p: Pedido) => {
        if ((n += 1) === 1) return { ok: false, codigo: "x", mensagem: "", traduzivel: true, status: 500 };
        p.envolver!({ [PROVEDOR_POR_ASSINATURA]: (() => ({})) as never })[PROVEDOR_POR_ASSINATURA]!("", "modelo");
        return pronta("Oi", { cost_cents: 0 });
      }) as never,
    });
    expect(n).toBe(2);
    expect(await custoDo(ensaio)).toBe(TETOS_DO_ENSAIO.reservaDaResposta);
    expect(await gastoDa(tarefa)).toBe(TETOS_DO_ENSAIO.reservaDaResposta);
  });

  it("a parte que recebeu a verba inteira da tarefa principal, ou quase, ensaia com a verba dela", async () => {
    await conversa(1);
    for (const [verba, gasto, esperado] of [[100, 0, "passou"], [90, 0, "passou"], [100, 1_000_000, "verba_esgotada"]] as const) {
      const p = await proposta();
      const mae = await criar(e, { verba_centavos: 100 });
      // Duas alturas: o que cada uma acima reservou é da de baixo.
      const meio = await criar(e, { tarefa_mae_id: mae, verba_centavos: 100 });
      await pool.query("update public.trabalhadores_execucoes set custo_microdolares = 0 where tarefa_id = any($1)", [[mae, meio, p.tarefa]]);
      const db = await pool.connect();
      await db.query("set session_replication_role = replica");
      await db.query("update public.trabalhadores_tarefas set tarefa_mae_id = $2, verba_centavos = $3, gasto_microdolares = $4 where id = $1", [p.tarefa, meio, verba, gasto]);
      await db.query("set session_replication_role = origin");
      db.release();
      expect(await recusa(criarEnsaio(admin, pool, quem(), { proposta_id: p.id }))).toBe(esperado);
      if (esperado !== "passou") continue;
      const m = motor((x) => pronta(x.versionId === a.versao ? "antiga" : "nova", { cost_cents: 15 }));
      await rodar(m);
      expect(m.pedidos).toHaveLength(2);
      expect(await gastoDa(p.tarefa)).toBe(300_500);
    }
  });

  it("resposta interrompida não roda de novo", async () => {
    await conversa(1);
    const { ensaio } = await ensaiar();
    await pool.query(
      `update public.trabalhadores_ensaio_casos set atual = jsonb_build_object('situacao', 'rodando', 'desde', now() - interval '11 minutes', 'texto', null, 'acoes', '[]'::jsonb, 'bloqueada', false, 'passou', false, 'codigo', null, 'custo_microdolares', null, 'tokens', 0) where ensaio_id = $1`,
      [ensaio],
    );
    const m = motor();
    await rodar(m);
    expect(m.pedidos.map((p) => p.versionId)).not.toContain(a.versao);
    expect((await verEnsaio(admin, pool, e.org, ensaio, "pessoa")).situacao).toBe("falhou");
  });

  it("comparação em curso segura o fim do teste; a que foi interrompida não roda de novo, e o teste fecha", async () => {
    await conversa(1);
    await conversa(2);
    const { ensaio } = await ensaiar();
    const m = motor();
    const marcar = (minutos: number) =>
      pool.query(
        `update public.trabalhadores_ensaio_casos set veredito = jsonb_build_object('resultado', null, 'custo_microdolares', null, 'situacao', 'rodando', 'desde', now() - make_interval(mins => $2))
          where ensaio_id = $1 and ordem = 1`,
        [ensaio, minutos],
      );
    const guardada = JSON.stringify({ situacao: "pronta", desde: "2099-01-01T00:00:00Z", texto: "Oi", acoes: [], bloqueada: false, passou: true, codigo: null, custo_microdolares: 1, tokens: 1 });
    await pool.query("update public.trabalhadores_ensaio_casos set atual = $2, candidata = $2::jsonb || '{\"texto\": \"Olá\"}' where ensaio_id = $1", [ensaio, guardada]);
    await marcar(1);
    await avancarEnsaios(admin, pool, "r", m);
    expect(m.julgados).toHaveLength(0);
    expect((await verEnsaio(admin, pool, e.org, ensaio, "pessoa")).situacao).toBe("rodando");
    await marcar(11);
    await avancarEnsaios(admin, pool, "r", m);
    expect(m.julgados).toHaveLength(1);
    expect(await verEnsaio(admin, pool, e.org, ensaio, "pessoa")).toMatchObject({ situacao: "concluido", placar: { casos: 2, melhor: 1, sem_veredito: 1 } });
  });

  it("um teste por agente de cada vez; pedir de novo devolve o mesmo; há limite por dia", async () => {
    await conversa(1);
    const { id, ensaio } = await ensaiar();
    expect((await criarEnsaio(admin, pool, quem(), { proposta_id: id })).id).toBe(ensaio);
    expect(await recusa(criarEnsaio(admin, pool, quem(), { agent_id: a.agente, versao_candidata_id: a.versao }))).toBe("ensaio_em_andamento");
    await rodar(motor());
    await pool.query(
      `insert into public.trabalhadores_ensaios (organization_id, agent_id, versao_atual_id, versao_candidata_id, impressao_candidata, situacao, autor)
       select $1, $2, $3, $3, 'x', 'concluido', $4 from generate_series(1, $5)`,
      [e.org, a.agente, a.versao, dono.userId, TETOS_DO_ENSAIO.porDia],
    );
    expect(await recusa(criarEnsaio(admin, pool, quem(), { proposta_id: id }))).toBe("ensaios_demais");
  });
});

describe("consequências", () => {
  it("caso que não pode piorar segura a aprovação", async () => {
    const { id } = await ensaiar([{ pergunta: "Vocês trocam peça com defeito?", esperado: "Dizer que sim.", nao_pode_piorar: true }]);
    await rodar(motor(undefined, "pior"));
    expect(await recusa(decidir(admin, e.org, id, dono))).toBe("ensaio_piorou_caso_protegido");
    expect(await recusa(decidir(admin, e.org, id, dono, "rejeitar"))).toBe("passou");
  });

  it("não envia, não mexe em cliente e não publica; o texto do cliente fica só no caso", async () => {
    await conversa(1);
    const retrato = () =>
      linhas(
        `select (select count(*)::int from public.messages where organization_id = $1) as mensagens,
                (select count(*)::int from public.crm_leads where organization_id = $1) as negocios,
                (select count(*)::int from public.crm_tasks where organization_id = $1) as tarefas,
                (select count(*)::int from public.contacts where organization_id = $1) as contatos,
                (select count(*)::int from public.job_queue where organization_id = $1) as fila,
                (select jsonb_agg(to_jsonb(c) order by c.id) from public.conversations c where organization_id = $1) as conversas,
                (select published_version_id from public.ai_agents where id = $2) as no_ar`,
        [e.org, a.agente],
      );
    const { ensaio } = await ensaiar();
    const antes = await retrato();
    await pool.query(
      `with v as (insert into public.playbook_versions (organization_id, layer, content) values (null, 'platform', 'Regras fictícias.') returning id)
       insert into public.playbook_pointers (organization_id, layer, version_id) select null, 'platform', id from v`,
    );
    // O executor de verdade, com a IA simulada da instalação de teste: o turno anda até a resposta sem chamar ninguém.
    const { testarVersaoDoAgente } = await import("@/lib/ai/agents/teste-da-versao");
    vi.stubEnv("INTERNAL_AGENT_RUN_STUB", "true");
    await rodar({ ...motor(), responder: testarVersaoDoAgente });
    vi.unstubAllEnvs();
    expect(await retrato()).toEqual(antes);
    expect((await verEnsaio(admin, pool, e.org, ensaio, "pessoa")).situacao).toBe("falhou");
    // O turno respondeu de fato; o que derrubou o ensaio foi a resposta ser simulada.
    expect(await linhas("select status from public.ai_agent_runs where organization_id = $1", [e.org])).toEqual([{ status: "completed" }]);
    expect(await valor("select atual ->> 'codigo' from public.trabalhadores_ensaio_casos where ensaio_id = $1", [ensaio])).toBe("resposta_de_mentira");
    const runs = await linhas("select is_dry_run, input_text, output_text, contact_id, conversation_id from public.ai_agent_runs where organization_id = $1", [e.org]);
    for (const r of runs) expect(r).toEqual({ is_dry_run: true, input_text: null, output_text: null, contact_id: null, conversation_id: null });
  });

  it("o processo que cai logo depois da resposta não deixa a pergunta do cliente no histórico de testes", async () => {
    await conversa(1);
    await ensaiar();
    await pool.query(
      `with v as (insert into public.playbook_versions (organization_id, layer, content) values (null, 'platform', 'Regras fictícias.') returning id)
       insert into public.playbook_pointers (organization_id, layer, version_id) select null, 'platform', id from v
        where not exists (select 1 from public.playbook_pointers where organization_id is null and layer = 'platform')`,
    );
    const { testarVersaoDoAgente } = await import("@/lib/ai/agents/teste-da-versao");
    vi.stubEnv("INTERNAL_AGENT_RUN_STUB", "true");
    await avancarEnsaios(admin, pool, "r", {
      ...motor(),
      responder: async (...args) => {
        await testarVersaoDoAgente(...args);
        throw new Error("o processo caiu");
      },
    });
    vi.unstubAllEnvs();
    expect(await linhas("select input_text, output_text, tool_calls, error_message from public.ai_agent_runs where organization_id = $1", [e.org]))
      .toEqual([{ input_text: null, output_text: null, tool_calls: [], error_message: null }]);
  });

  it("tarefa cancelada não chama mais ninguém, e módulo desligado espera", async () => {
    await conversa(1);
    const { ensaio, tarefa } = await ensaiar();
    const m = motor();
    const real = m.responder;
    // A segunda resposta já encontra a tarefa cancelada.
    m.responder = async (...args) => {
      const r = await real(...args);
      await mudar(e, tarefa, "cancelar");
      return r;
    };
    await rodar(m);
    expect(m.pedidos).toHaveLength(1);
    expect(await valor("select candidata ->> 'codigo' from public.trabalhadores_ensaio_casos where ensaio_id = $1", [ensaio])).toBe("tarefa_cancelada");

    const outro = await ensaiar();
    const n = motor();
    const responder = n.responder;
    n.responder = async (...args) => {
      const r = await responder(...args);
      await pool.query("update public.organizations set settings = '{}' where id = $1", [e.org]);
      return r;
    };
    await rodar(n);
    expect(n.pedidos).toHaveLength(1);
    expect((await verEnsaio(admin, pool, e.org, outro.ensaio, "pessoa")).situacao).toBe("rodando");
  });

  it("tarefa que terminou e teve o texto apagado não chama mais ninguém", async () => {
    await conversa(1);
    const { ensaio, tarefa } = await ensaiar();
    await pool.query("update public.trabalhadores_execucoes set situacao = 'concluida', terminada_em = now() where tarefa_id = $1", [tarefa]);
    await pool.query("update public.trabalhadores_tarefas set situacao = 'concluida' where id = $1", [tarefa]);
    await pool.query("update public.trabalhadores_tarefas set redigido_em = now() where id = $1", [tarefa]);
    const m = motor();
    await rodar(m);
    expect([m.pedidos, m.julgados]).toEqual([[], []]);
    expect(await valor("select situacao from public.trabalhadores_ensaios where id = $1", [ensaio])).toBe("falhou");
  });

  it("o que muda enquanto os preços são lidos impede o teste, e nenhuma versão é copiada", async () => {
    await conversa(1);
    const versoes = () => valor("select count(*)::int from public.ai_agent_versions where organization_id = $1", [e.org]);
    const casos: Array<[string, (tarefa: string, id: string) => Promise<unknown>]> = [
      ["tarefa_encerrada", (t) => mudar(e, t, "cancelar")],
      ["proposta_ja_decidida", (_t, id) => decidir(admin, e.org, id, dono, "rejeitar")],
      ["empresa_desligada", () => pool.query("update public.organizations set settings = '{}' where id = $1", [e.org])],
    ];
    for (const [codigo, fazer] of casos) {
      const p = await proposta();
      const antes = await versoes();
      const real = pool.connect.bind(pool);
      // A transação só abre depois das leituras.
      const lento = { query: pool.query.bind(pool), connect: async () => { await fazer(p.tarefa, p.id); return real(); } } as unknown as typeof pool;
      expect(await recusa(criarEnsaio(admin, lento, quem(), { proposta_id: p.id }))).toBe(codigo);
      expect(await versoes()).toBe(antes);
    }
  });

  it("tarefa de um funil só testa com as conversas dele", async () => {
    const [dentro, fora] = [await conversa(1), await conversa(2)];
    const funil = await valor<string>("insert into public.crm_pipelines (organization_id, name, slug) values ($1, 'Funil fictício', $2) returning id", [e.org, `f-${randomUUID()}`]);
    const etapa = await valor<string>("insert into public.crm_stages (organization_id, pipeline_id, name, slug, position) values ($1, $2, 'Etapa', $3, 1) returning id", [e.org, funil, `e-${randomUUID()}`]);
    await pool.query("insert into public.crm_leads (organization_id, pipeline_id, stage_id, contact_id, title) values ($1, $2, $3, $4, 'Negócio fictício')", [e.org, funil, etapa, dentro.pessoa]);
    const origens = async (p: { id: string }) => {
      const { id } = await criarEnsaio(admin, pool, quem(), { proposta_id: p.id });
      const l = await linhas<{ c: string }>("select origem_conversation_id as c from public.trabalhadores_ensaio_casos where ensaio_id = $1", [id]);
      await rodar(motor());
      return new Set(l.map((x) => x.c));
    };
    expect(await origens(await proposta({ pipeline_id: funil }))).toEqual(new Set([dentro.id]));
    expect(await origens(await proposta())).toEqual(new Set([dentro.id, fora.id]));
    // Outro número, sem conversa nenhuma deste agente.
    const canal = await valor<string>("insert into public.channel_sessions (organization_id, waha_session_name, webhook_secret_encrypted) values ($1, $2, '\\x00') returning id", [e.org, `outro-${randomUUID()}`]);
    expect(await recusa(origens(await proposta({ canal_id: canal })))).toBe("ensaio_sem_casos");
  });

  it("tarefa com período só testa com a pergunta e o contexto de dentro dele", async () => {
    // A de número 1 tem falas há 100, 90, 80 e 70 minutos; a 2, uma hora antes.
    const dentro = await conversa(1);
    await conversa(2);
    const ha = (minutos: number) => new Date(Date.now() - minutos * 60_000).toISOString();
    const casos = async (dados: Record<string, unknown>) => {
      const { id } = await criarEnsaio(admin, pool, quem(), { proposta_id: (await proposta(dados)).id });
      const l = await linhas<{ c: string; pergunta: string; historico: Array<{ body: string }> }>(
        "select origem_conversation_id as c, pergunta, contexto -> 'historico' as historico from public.trabalhadores_ensaio_casos where ensaio_id = $1", [id]);
      await rodar(motor());
      return l.map((x) => ({ ...x, historico: x.historico.map((h) => h.body) }));
    };
    expect(await casos({ periodo_inicio: ha(95), periodo_fim: ha(75) })).toEqual([
      { c: dentro.id, pergunta: "Pergunta 1: vocês entregam?", historico: ["Olá 1, como posso ajudar?"] },
    ]);
    // A pergunta mais nova ficou depois do fim: vale a última de dentro.
    expect(await casos({ periodo_inicio: ha(105), periodo_fim: ha(95) })).toEqual([{ c: dentro.id, pergunta: "Oi 1", historico: [] }]);
    expect(await recusa(casos({ periodo_inicio: ha(60), periodo_fim: ha(1) }))).toBe("ensaio_sem_casos");
  });

  it("a conversa que virou caso pode ser excluída, sozinha ou com o contato: o caso fica, sem a ligação e sem o texto", async () => {
    const [sozinha, comContato, outra] = [await conversa(1), await conversa(2), await conversa(3)];
    const { ensaio } = await ensaiar();
    const casos = () => linhas("select origem_conversation_id as conversa, pergunta from public.trabalhadores_ensaio_casos where ensaio_id = $1 order by pergunta", [ensaio]);
    expect((await casos()).map((c) => c.conversa)).toEqual([sozinha.id, comContato.id, outra.id]);
    await pool.query("delete from public.conversations where id = $1", [sozinha.id]);
    await pool.query("select public.fn_apagar_contato_com_historico($1, $2)", [comContato.pessoa, e.org]);
    expect(await linhas("select id from public.conversations where organization_id = $1", [e.org])).toEqual([{ id: outra.id }]);
    expect(await casos()).toEqual(expect.arrayContaining([
      { conversa: null, pergunta: "[redigido]" }, { conversa: null, pergunta: "[redigido]" }, { conversa: outra.id, pergunta: expect.stringContaining("Pergunta 3") },
    ]));
  });

  it("as versões testadas podem ser excluídas juntas, e o agente também", async () => {
    await conversa(1);
    const { ensaio } = await ensaiar();
    const versoes = () => linhas<{ atual: string | null; candidata: string | null }>(
      "select versao_atual_id as atual, versao_candidata_id as candidata from public.trabalhadores_ensaios where id = $1", [ensaio]);
    const [antes] = await versoes();
    expect([antes!.atual, antes!.candidata]).toEqual([expect.any(String), expect.any(String)]);
    const db = await pool.connect();
    try {
      await db.query("begin");
      await db.query("delete from public.ai_agent_versions where id = any($1)", [[antes!.atual, antes!.candidata]]);
      expect((await db.query("select versao_atual_id, versao_candidata_id from public.trabalhadores_ensaios where id = $1", [ensaio])).rows)
        .toEqual([{ versao_atual_id: null, versao_candidata_id: null }]);
    } finally {
      await db.query("rollback");
      db.release();
    }
    await pool.query("delete from public.ai_agents where id = $1", [a.agente]);
    expect(await versoes()).toEqual([]);
  });

  it("ensaio de outra empresa não existe daqui", async () => {
    await conversa(1);
    const { ensaio, id } = await ensaiar();
    const b = await abrirEmpresa();
    expect(await recusa(verEnsaio(admin, pool, b.org, ensaio, "pessoa"))).toBe("nao_encontrado");
    expect(await recusa(criarEnsaio(admin, pool, { ...quem(), orgId: b.org }, { proposta_id: id }))).toBe("proposta_inexistente");
    expect(await recusa(criarEnsaio(admin, pool, { ...quem(), orgId: b.org }, { agent_id: a.agente, versao_candidata_id: a.versao }))).toBe("nao_encontrado");
  });
});

describe("perguntas escritas", () => {
  const TROCA: CasoEscrito = {
    pergunta: "Vocês trocam peça com defeito?", esperado: "Dizer que sim, em até sete dias.", nao_pode_piorar: true,
    historico: [{ direction: "inbound", body: "Comprei uma peça ontem." }, { direction: "outbound", body: "Obrigado pela compra!" }],
  };
  const HORARIO: CasoEscrito = { pergunta: "Que horas vocês abrem?" };
  const ver = (id: string) => verEnsaio(admin, pool, e.org, id, "pessoa");
  const de = async (id: string, pergunta: string) => (await ver(id)).casos.find((c) => c.pergunta === pergunta)!;

  it("rodam com o que veio antes, a resposta esperada chega a quem compara, e cada uma diz como ficou", async () => {
    await conversa(1);
    const { ensaio } = await ensaiar([TROCA, HORARIO, { pergunta: "Vocês entregam no bairro?" }]);
    const resultados: Record<string, "melhor" | "igual" | "pior"> = { [TROCA.pergunta]: "pior", [HORARIO.pergunta]: "melhor" };
    const lidos: Array<{ pergunta: string; esperado: string | null }> = [];
    const m = motor((p) => pronta(p.pedido.sample_message.includes("bairro") ? "Sim." : p.versionId));
    m.julgar = async (caso) => {
      lidos.push({ pergunta: caso.pergunta, esperado: caso.esperado });
      return { resultado: resultados[caso.pergunta] ?? "melhor", motivo: "mais_clara", custo_microdolares: 500 };
    };
    await rodar(m);
    expect(m.pedidos.filter((p) => p.pedido.sample_message === TROCA.pergunta).map((p) => p.pedido.history)).toEqual([TROCA.historico, TROCA.historico]);
    expect(lidos).toContainEqual({ pergunta: TROCA.pergunta, esperado: TROCA.esperado });
    expect(await de(ensaio, TROCA.pergunta)).toMatchObject({ veredito: { resultado: "pior" }, julgado_por: "ia", nao_pode_piorar: true, impede: true, liberado: null });
    expect(await de(ensaio, HORARIO.pergunta)).toMatchObject({ veredito: { resultado: "melhor" }, nao_pode_piorar: false, impede: false });
    expect(await de(ensaio, "Vocês entregam no bairro?")).toMatchObject({ veredito: { resultado: "igual", motivo: "resposta_igual" }, julgado_por: "regra" });
    expect((await ver(ensaio)).placar).toEqual({ casos: 4, melhor: 2, igual: 1, pior: 1, sem_veredito: 0 });
  });

  it("a que não podia piorar e piorou segura a aprovação, e testar sem ela não a tira do caminho", async () => {
    await conversa(1);
    const { id, ensaio } = await ensaiar([TROCA]);
    await rodar(motor(undefined, "pior"));
    expect(await recusa(decidir(admin, e.org, id, dono))).toBe("ensaio_piorou_caso_protegido");
    expect((await detalharLinha(admin, pool, e.org, id, dono)).piorou).toEqual({ ensaio_id: ensaio, perguntas: 1 });

    const outro = await criarEnsaio(admin, pool, quem(), { proposta_id: id });
    expect(await de(outro.id, TROCA.pergunta)).toMatchObject({ nao_pode_piorar: true, esperado: TROCA.esperado });
    // Enquanto o novo teste não a compara, vale o resultado que existe.
    expect(await recusa(decidir(admin, e.org, id, dono))).toBe("ensaio_piorou_caso_protegido");
    await rodar(motor(undefined, "igual"));
    expect((await de(ensaio, TROCA.pergunta)).impede).toBe(false);
    expect((await detalharLinha(admin, pool, e.org, id, dono)).piorou).toBeNull();
    expect(await recusa(decidir(admin, e.org, id, dono))).toBe("passou");
  });

  it("proposta refeita herda a pergunta que piorou na anterior", async () => {
    const p = await propondo(e);
    const mudanca = (texto: string) => pedir(admin, p, "agente.alterar", { agent_id: a.agente, instrucoes: { anexar_ao_final: texto } });
    const { id } = await mudanca("Avise que a entrega leva dois dias.");
    await criarEnsaio(admin, pool, quem(), { proposta_id: id, casos: [TROCA] });
    await rodar(motor(undefined, "pior"));
    await decidir(admin, e.org, id, dono, "pedir_ajuste", { comentario: "Não mexa na troca." });
    const nova = await mudanca("Avise que a entrega leva três dias.");
    expect(await recusa(decidir(admin, e.org, nova.id, dono))).toBe("ensaio_piorou_caso_protegido");
    await criarEnsaio(admin, pool, quem(), { proposta_id: nova.id });
    await rodar(motor());
    expect(await recusa(decidir(admin, e.org, nova.id, dono))).toBe("passou");
  });

  it("liberar uma pergunta pede motivo, fica registrado e solta só ela", async () => {
    const outra: CasoEscrito = { pergunta: "Vocês dão garantia?", nao_pode_piorar: true };
    const { id, ensaio } = await ensaiar([TROCA, outra, HORARIO]);
    const primeira = (await de(ensaio, TROCA.pergunta)).id;
    const liberar = (caso_id: string, org = e.org) => liberarCaso(pool, { orgId: org, autor: dono.userId, requestId: "r" }, ensaio, { caso_id, motivo: "A regra de troca mudou." });
    // Antes do resultado não há o que liberar.
    expect(await recusa(liberar(primeira))).toBe("ensaio_caso_sem_liberacao");
    await rodar(motor(undefined, "pior"));
    expect(await recusa(liberar((await de(ensaio, HORARIO.pergunta)).id))).toBe("ensaio_caso_sem_liberacao");
    expect(await recusa(liberar(primeira, (await abrirEmpresa()).org))).toBe("nao_encontrado");

    vi.mocked(audit).mockClear();
    await liberar(primeira);
    expect(vi.mocked(audit).mock.calls.map(([x]) => x)).toEqual([expect.objectContaining({
      action: "trabalhadores.trial_case_released", actorUserId: dono.userId, organizationId: e.org, resourceId: ensaio, metadata: { caso_id: primeira, proposta_id: id },
    })]);
    expect(await de(ensaio, TROCA.pergunta)).toMatchObject({ impede: false, liberado: { motivo: "A regra de troca mudou.", em: expect.any(String) } });
    expect(await recusa(liberar(primeira))).toBe("ensaio_caso_sem_liberacao");
    expect(await recusa(decidir(admin, e.org, id, dono))).toBe("ensaio_piorou_caso_protegido");
    await liberar((await de(ensaio, outra.pergunta)).id);
    expect(await recusa(decidir(admin, e.org, id, dono))).toBe("passou");
  });

  it("cabem seis, contando as que voltam, e a repetida conta uma vez", async () => {
    const seis = Array.from({ length: 6 }, (_, i): CasoEscrito => ({ pergunta: `Pergunta escrita ${i}` }));
    const { id } = await ensaiar([TROCA]);
    await rodar(motor(undefined, "pior"));
    expect(await recusa(criarEnsaio(admin, pool, quem(), { proposta_id: id, casos: seis }))).toBe("ensaio_casos_demais");
    const { nao_pode_piorar: _, ...semMarca } = TROCA;
    const teste = await criarEnsaio(admin, pool, quem(), { proposta_id: id, casos: [semMarca, ...seis.slice(0, 5)] });
    expect((await ver(teste.id)).casos).toHaveLength(6);
    expect((await de(teste.id, TROCA.pergunta)).nao_pode_piorar).toBe(true);
    // Um teste com outras perguntas não é o que está rodando.
    expect(await recusa(criarEnsaio(admin, pool, quem(), { proposta_id: id, casos: [HORARIO] }))).toBe("ensaio_em_andamento");
  });

  it("gastam da mesma verba: acabou, as que faltam não rodam", async () => {
    const { ensaio, tarefa } = await ensaiar([TROCA, HORARIO]);
    await pool.query("update public.trabalhadores_tarefas set verba_centavos = 30 where id = $1", [tarefa]);
    const m = motor((p) => pronta(p.versionId === a.versao ? "antiga" : "nova", { cost_cents: 15 }));
    await rodar(m);
    expect(m.pedidos).toHaveLength(2);
    expect((await ver(ensaio)).situacao).toBe("falhou");
  });
});

describe("a pergunta protegida vale para o agente, e só uma pessoa a solta", () => {
  const TROCA: CasoEscrito = { pergunta: "Vocês trocam peça com defeito?", esperado: "Dizer que sim.", nao_pode_piorar: true };
  const protegida = (n: number): CasoEscrito => ({ pergunta: `Pergunta protegida ${n}?`, nao_pode_piorar: true });
  const aprovar = (id: string) => recusa(decidir(admin, e.org, id, dono));
  const detalhe = (id: string) => detalharLinha(admin, pool, e.org, id, dono);
  const situacao = (id: string) => valor<string>("select situacao from public.trabalhadores_propostas where id = $1", [id]);
  const testar = async (id: string, resultado: "melhor" | "pior" | "igual" | null, casos: CasoEscrito[] = [], por: "pessoa" | "trabalhador" = "pessoa") => {
    const ensaio = (await criarEnsaio(admin, pool, { ...quem(), por }, { proposta_id: id, casos })).id;
    if (resultado) await rodar(motor(undefined, resultado));
    return ensaio;
  };
  const reverter = async () => {
    const antiga = randomUUID();
    await versaoDoAgente({ org: e.org, agente: a.agente, id: antiga, numero: 50, prompt: "Versão antiga fictícia da loja.", modelo: a.modelo, canal: a.canal, autor: dono.userId, status: "superseded" });
    return (await pedir(admin, await propondo(e), "agente.reverter", { agent_id: a.agente, versao_id: antiga })).id;
  };

  it("sem pergunta protegida, o caminho segue livre: com teste rodando, com teste que piorou e sem teste nenhum", async () => {
    await conversa(1);
    const p = await proposta();
    await testar(p.id, null);
    expect(await aprovar(p.id)).toBe("passou");
    await rodar(motor(undefined, "pior"));
    expect(await aprovar((await proposta()).id)).toBe("passou");
    expect(await recusa(aplicarProposta(admin, pool, alvo(p.id)))).toBe("passou");
    expect(await situacao(p.id)).toBe("aplicada");
  });

  it("com pergunta protegida que não piorou, aprova e aplica; a versão nova começa sem nada segurando", async () => {
    const { id } = await proposta();
    await testar(id, "igual", [TROCA]);
    expect(await detalhe(id)).toMatchObject({ piorou: null, sem_resposta: null, ja_piorou: null, em_teste: null, ultimo_teste: { situacao: "concluido", por_pessoa: true } });
    expect(await aprovar(id)).toBe("passou");
    expect(await recusa(aplicarProposta(admin, pool, alvo(id)))).toBe("passou");
    expect(await situacao(id)).toBe("aplicada");
    expect(await aprovar((await proposta()).id)).toBe("passou");
  });

  it.each(["rejeitada", "vencida", "em_revisao"])("outra proposta do mesmo agente, sem vínculo com a que piorou (%s), espera o próprio teste", async (fim) => {
    const primeira = await proposta();
    const ensaio = await testar(primeira.id, "pior", [TROCA]);
    if (fim === "rejeitada") await decidir(admin, e.org, primeira.id, dono, "rejeitar");
    else await pool.query("update public.trabalhadores_propostas set situacao = $2 where id = $1", [primeira.id, fim]);

    const [nova, volta] = [await proposta(), await reverter()];
    expect(await valor("select substitui_id from public.trabalhadores_propostas where id = $1", [nova.id])).toBeNull();
    for (const id of [nova.id, volta]) {
      expect(await aprovar(id)).toBe("ensaio_piorou_caso_protegido");
      expect((await detalhe(id)).piorou).toEqual({ ensaio_id: ensaio, perguntas: 1 });
    }
    // O teste de uma não solta a outra.
    const segundo = await testar(nova.id, "igual");
    expect((await verEnsaio(admin, pool, e.org, segundo, "pessoa")).casos).toMatchObject([{ pergunta: TROCA.pergunta, nao_pode_piorar: true }]);
    expect(await aprovar(volta)).toBe("ensaio_piorou_caso_protegido");
    expect(await detalhe(nova.id)).toMatchObject({ piorou: null, ja_piorou: { ensaio_id: ensaio, perguntas: 1 } });
    await testar(volta, "igual");
    expect(await aprovar(volta)).toBe("passou");
    expect(await aprovar(nova.id)).toBe("passou");
  });

  it("outro agente e outra empresa seguem livres", async () => {
    await testar((await proposta()).id, "pior", [TROCA]);
    const outro = await agenteNoAr(e.org, dono.userId, undefined, "Segundo agente");
    const { id } = await pedir(admin, await propondo(e), "agente.alterar", { agent_id: outro.agente, instrucoes: { anexar_ao_final: "Avise que a entrega leva dois dias." } });
    expect(await aprovar(id)).toBe("passou");
  });

  it("teste pedido pelo trabalhador informa e não solta; o que ele acha de ruim segura", async () => {
    const { id, tarefa } = await proposta();
    await testar(id, "pior", [TROCA]);
    const ctx = { admin, orgId: e.org, autor: dono.userId, requestId: "r", tarefaId: tarefa, papel: "admin" } as unknown as CtxDoTrabalhador;
    await SERVICOS.ensaiar(ctx, { proposta_id: id });
    await rodar(motor(undefined, "igual"));
    expect(await detalhe(id)).toMatchObject({ piorou: { perguntas: 1 }, ultimo_teste: { situacao: "concluido", por_pessoa: false } });
    expect(await aprovar(id)).toBe("ensaio_piorou_caso_protegido");
    await testar(id, "igual");
    expect((await detalhe(id)).piorou).toBeNull();
    await testar(id, "pior", [], "trabalhador");
    expect(await aprovar(id)).toBe("ensaio_piorou_caso_protegido");
    await testar(id, "melhor");
    expect(await aprovar(id)).toBe("passou");
  });

  it("teste na fila ou rodando segura; o que parou deixa de segurar como teste, diz o que faltou e dá lugar a outro", async () => {
    const { id } = await proposta();
    const ensaio = await testar(id, null, [TROCA]);
    for (const situacaoDoTeste of ["na_fila", "rodando"]) {
      await pool.query("update public.trabalhadores_ensaios set situacao = $2 where id = $1", [ensaio, situacaoDoTeste]);
      expect(await aprovar(id)).toBe("ensaio_caso_protegido_em_teste");
      expect(await detalhe(id)).toMatchObject({ em_teste: ensaio, ultimo_teste: { situacao: situacaoDoTeste } });
    }
    await pool.query("update public.trabalhadores_ensaios set created_at = now() - interval '61 minutes' where id = $1", [ensaio]);
    expect(await aprovar(id)).toBe("ensaio_caso_protegido_sem_resposta");
    expect(await detalhe(id)).toMatchObject({ em_teste: null, sem_resposta: { ensaio_id: ensaio, perguntas: 1 }, ultimo_teste: { situacao: "falhou" } });
    const outro = await testar(id, "igual");
    expect(outro).not.toBe(ensaio);
    expect(await valor("select situacao from public.trabalhadores_ensaios where id = $1", [ensaio])).toBe("falhou");
    expect(await aprovar(id)).toBe("passou");
  });

  it("o relógio fecha o teste parado, e o que ainda dá sinal continua", async () => {
    const parado = await testar((await proposta()).id, null, [TROCA]);
    await pool.query("update public.trabalhadores_ensaios set created_at = now() - interval '3 hours', gasto_em = now() - interval '1 minute' where id = $1", [parado]);
    const m = motor();
    m.responder = async () => { throw new Error("não anda"); };
    await avancarEnsaios(admin, pool, "r", m);
    expect(await valor("select situacao from public.trabalhadores_ensaios where id = $1", [parado])).toBe("rodando");
    // Esperar a verba que outra chamada segura também é sinal.
    await pool.query("update public.trabalhadores_ensaios set gasto_em = now() - interval '2 hours', esperou_em = now() - interval '1 minute' where id = $1", [parado]);
    await avancarEnsaios(admin, pool, "r", m);
    expect(await valor("select situacao from public.trabalhadores_ensaios where id = $1", [parado])).toBe("rodando");
    await pool.query("update public.trabalhadores_ensaios set esperou_em = now() - interval '2 hours' where id = $1", [parado]);
    await avancarEnsaios(admin, pool, "r", m);
    expect(await valor("select situacao from public.trabalhadores_ensaios where id = $1", [parado])).toBe("falhou");
  });

  it("a versão nova não respondeu: segura até outro teste ou a liberação com motivo", async () => {
    const { id } = await proposta();
    const m = motor();
    m.responder = async (_admin, p) => (p.versionId === a.versao ? pronta("Resposta antiga") : { ok: false as const, codigo: "falhou" }) as never;
    const ensaio = await testar(id, null, [TROCA]);
    await rodar(m);
    expect(await aprovar(id)).toBe("ensaio_caso_protegido_sem_resposta");
    expect((await detalhe(id)).sem_resposta).toEqual({ ensaio_id: ensaio, perguntas: 1 });
    const caso = (await verEnsaio(admin, pool, e.org, ensaio, "pessoa")).casos[0]!;
    expect(caso).toMatchObject({ impede: true, veredito: { motivo: "candidata_nao_respondeu" } });
    await liberarCaso(pool, quem(), ensaio, { caso_id: caso.id, motivo: "A pergunta saiu do escopo do agente." });
    expect(await aprovar(id)).toBe("passou");
  });

  it("a liberação de uma pergunta de proposta já rejeitada solta a proposta nova", async () => {
    const primeira = await proposta();
    const ensaio = await testar(primeira.id, "pior", [TROCA]);
    await decidir(admin, e.org, primeira.id, dono, "rejeitar");
    const nova = await proposta();
    const caso = (await verEnsaio(admin, pool, e.org, ensaio, "pessoa")).casos[0]!;
    expect(caso.impede).toBe(true);
    await liberarCaso(pool, quem(), ensaio, { caso_id: caso.id, motivo: "A regra de troca mudou." });
    expect(await aprovar(nova.id)).toBe("passou");
  });

  it("aprovada antes, confere de novo ao aplicar: espera o teste que roda, e volta para revisão se a pergunta piorar", async () => {
    const [aprovada, outra] = [await proposta(), await proposta()];
    expect(await aprovar(aprovada.id)).toBe("passou");
    await testar(outra.id, null, [TROCA]);
    expect(await recusa(aplicarProposta(admin, pool, alvo(aprovada.id)))).toBe("ensaio_caso_protegido_em_teste");
    expect(await situacao(aprovada.id)).toBe("aprovada");
    await rodar(motor(undefined, "pior"));
    const erro = await aplicarProposta(admin, pool, alvo(aprovada.id)).then(() => null, (x: RecusaDeProposta) => x);
    expect(erro).toMatchObject({ codigo: "ensaio_piorou_caso_protegido", detalhes: { diferencas: [], nova_proposta_id: expect.any(String) } });
    expect(await valor("select published_version_id from public.ai_agents where id = $1", [a.agente])).toBe(a.versao);
    // A pessoa testa a que ficou no lugar e segue.
    const refeita = erro!.detalhes!.nova_proposta_id as string;
    expect(await aprovar(refeita)).toBe("ensaio_piorou_caso_protegido");
    await testar(refeita, "igual");
    expect(await aprovar(refeita)).toBe("passou");
    expect(await recusa(aplicarProposta(admin, pool, alvo(refeita)))).toBe("passou");
    expect(await situacao(refeita)).toBe("aplicada");
  });

  it("aprovada que esperou um teste sem piora é aplicada na volta seguinte", async () => {
    const [aprovada, outra] = [await proposta(), await proposta()];
    await aprovar(aprovada.id);
    await testar(outra.id, null, [TROCA]);
    await recusa(aplicarProposta(admin, pool, alvo(aprovada.id)));
    await rodar(motor(undefined, "igual"));
    expect(await recusa(aplicarProposta(admin, pool, alvo(aprovada.id)))).toBe("passou");
    expect(await situacao(aprovada.id)).toBe("aplicada");
  });

  it("a proposta refeita leva todas as protegidas de antes; a que não coube é contada e segue segurando, e entra primeiro no teste seguinte", async () => {
    const primeira = await proposta();
    await testar(primeira.id, "igual", [protegida(1)]);
    await testar(primeira.id, "igual", [protegida(2)], "trabalhador");
    const refeita = await proposta();
    const levadas = async (ensaio: string) => (await verEnsaio(admin, pool, e.org, ensaio, "pessoa")).casos.map((c) => c.pergunta).sort();
    expect(await levadas(await testar(refeita.id, "igual"))).toEqual([protegida(1).pergunta, protegida(2).pergunta]);

    // Sete seguram, e cabem seis.
    const [x, y] = [await proposta(), await proposta()];
    await pool.query("delete from public.trabalhadores_ensaios where organization_id = $1", [e.org]);
    await testar(x.id, "pior", [1, 2, 3, 4].map(protegida));
    await pool.query("update public.trabalhadores_ensaio_casos set contexto = contexto || '{\"nao_pode_piorar\": false}' where organization_id = $1", [e.org]);
    await testar(x.id, "pior", [5, 6, 7].map(protegida));
    await pool.query("update public.trabalhadores_ensaio_casos set contexto = contexto || '{\"nao_pode_piorar\": true}' where organization_id = $1", [e.org]);
    expect((await detalhe(y.id)).piorou).toMatchObject({ perguntas: 7 });
    const inicio = performance.now();
    const cheio = await testar(y.id, "igual");
    // Teste cheio: de 2,2 a 2,4 s na bancada. O CI já foi mais de três vezes mais lento que ela neste caso.
    expect(performance.now() - inicio).toBeLessThan(20_000);
    const visto = await verEnsaio(admin, pool, e.org, cheio, "pessoa");
    expect([visto.casos.length, visto.protegidas_fora]).toEqual([6, 1]);
    expect((await detalhe(y.id)).piorou).toMatchObject({ perguntas: 1 });
    expect(await aprovar(y.id)).toBe("ensaio_piorou_caso_protegido");
    await testar(y.id, "igual");
    expect(await aprovar(y.id)).toBe("passou");
  }, 120_000);

  it("o texto que volta em outra tarefa guarda a tarefa em que foi escrito", async () => {
    const primeira = await proposta();
    await testar(primeira.id, "pior", [TROCA]);
    for (const p of [await proposta(), await proposta()]) {
      const ensaio = await testar(p.id, "pior");
      expect(await valor("select contexto ->> 'tarefa_de_origem' from public.trabalhadores_ensaio_casos where ensaio_id = $1", [ensaio])).toBe(primeira.tarefa);
    }
  });

  it("teste pedido direto no agente: uma versão que passa não solta a pergunta que outra piorou, e a mesma, testada de novo, solta", async () => {
    let numero = 60;
    const testarVersao = async (prompt: string, resultado: "pior" | "igual") => {
      const id = randomUUID();
      await versaoDoAgente({ org: e.org, agente: a.agente, id, numero: (numero += 10), prompt, modelo: a.modelo, canal: a.canal, autor: dono.userId, status: "draft" });
      await criarEnsaio(admin, pool, quem(), { agent_id: a.agente, versao_candidata_id: id, casos: [TROCA] });
      await rodar(motor(undefined, resultado));
    };
    const { id } = await proposta();
    await testarVersao("Primeira versão fictícia da loja.", "pior");
    expect(await aprovar(id)).toBe("ensaio_piorou_caso_protegido");
    await testarVersao("Segunda versão fictícia da loja.", "igual");
    expect(await aprovar(id)).toBe("ensaio_piorou_caso_protegido");
    await testarVersao("Primeira versão fictícia da loja.", "igual");
    expect(await aprovar(id)).toBe("passou");
  });

  it("a pergunta escrita em teste sem tarefa não passa por escrita na tarefa que a copiou; escrita de novo lá, passa", async () => {
    const id = randomUUID();
    await versaoDoAgente({ org: e.org, agente: a.agente, id, numero: 60, prompt: "Versão fictícia da loja.", modelo: a.modelo, canal: a.canal, autor: dono.userId, status: "draft" });
    await criarEnsaio(admin, pool, quem(), { agent_id: a.agente, versao_candidata_id: id, casos: [TROCA] });
    await rodar(motor(undefined, "pior"));
    const origem = (ensaio: string) => valor("select contexto ->> 'tarefa_de_origem' from public.trabalhadores_ensaio_casos where ensaio_id = $1", [ensaio]);
    // Duas voltas: a cópia da cópia diz o mesmo.
    for (const p of [await proposta(), await proposta()]) expect(await origem(await testar(p.id, "pior"))).toBe("00000000-0000-0000-0000-000000000000");
    expect(await origem(await testar((await proposta()).id, "pior", [TROCA]))).toBeNull();
  });

  describe("melhoria da IA que muda o agente", () => {
    const sugerir = (tipo = "playbook_bullet") =>
      valor<string>(
        `insert into public.flywheel_distiller_proposals (organization_id, run_id, dataset, type, target, content, evidence)
         values ($1, gen_random_uuid(), 'live', $2, 'playbook', 'Confirme o nome antes de encerrar.', '{}') returning id`, [e.org, tipo]);
    const noAr = (agente = a.agente) => valor<string>("select published_version_id from public.ai_agents where id = $1", [agente]);

    it("espera a pergunta protegida como as propostas; o detalhe leva ao teste, e a liberação a solta", async () => {
      const p = await proposta();
      const melhoria = await sugerir();
      const rodando = await testar(p.id, null, [TROCA]);
      expect((await detalhe(melhoria)).itens[0]!.segura).toEqual({ motivo: "ensaio_caso_protegido_em_teste", ensaio_id: rodando });
      expect(await aprovar(melhoria)).toBe("ensaio_caso_protegido_em_teste");
      await rodar(motor(undefined, "pior"));
      expect((await detalhe(melhoria)).itens[0]!.segura).toEqual({ motivo: "ensaio_piorou_caso_protegido", ensaio_id: rodando });
      expect(await aprovar(melhoria)).toBe("ensaio_piorou_caso_protegido");
      expect(await noAr()).toBe(a.versao);
      // Passar em outra proposta não diz nada desta.
      await testar((await proposta()).id, "igual");
      expect(await aprovar(melhoria)).toBe("ensaio_piorou_caso_protegido");

      const caso = (await verEnsaio(admin, pool, e.org, rodando, "pessoa")).casos[0]!;
      await liberarCaso(pool, quem(), rodando, { caso_id: caso.id, motivo: "A regra de troca mudou." });
      expect((await detalhe(melhoria)).itens[0]!.segura).toBeNull();
      expect(await aprovar(melhoria)).toBe("passou");
      expect(await noAr()).not.toBe(a.versao);
    });

    it("teste direto no agente que passou não solta a que piorou em outra mudança", async () => {
      await testar((await proposta()).id, "pior", [TROCA]);
      const id = randomUUID();
      await versaoDoAgente({ org: e.org, agente: a.agente, id, numero: 60, prompt: "Versão fictícia da loja.", modelo: a.modelo, canal: a.canal, autor: dono.userId, status: "draft" });
      await criarEnsaio(admin, pool, quem(), { agent_id: a.agente, versao_candidata_id: id, casos: [TROCA] });
      await rodar(motor(undefined, "igual"));
      expect(await aprovar(await sugerir())).toBe("ensaio_piorou_caso_protegido");
    });

    it("só o agente segurado espera: outro agente, a memória da empresa e o descarte seguem", async () => {
      await testar((await proposta()).id, "pior", [TROCA]);
      const outro = await agenteNoAr(e.org, dono.userId, undefined, "Segundo agente");
      const melhoria = await sugerir();
      const { itens } = await detalhe(melhoria);
      expect(itens.map((i) => [i.alvo_id, i.segura?.motivo ?? null]).sort()).toEqual(
        [[a.agente, "ensaio_piorou_caso_protegido"], [outro.agente, null]].sort());
      expect(await recusa(decidir(admin, e.org, melhoria, dono, "aprovar", { excluidos: [outro.agente] }))).toBe("ensaio_piorou_caso_protegido");
      expect(await recusa(decidir(admin, e.org, melhoria, dono, "aprovar", { excluidos: [a.agente] }))).toBe("passou");
      expect([await noAr(), await noAr(outro.agente) === outro.versao]).toEqual([a.versao, false]);
      expect(await aprovar(await sugerir("org_memory_entry"))).toBe("passou");
      expect(await recusa(decidir(admin, e.org, await sugerir(), dono, "rejeitar"))).toBe("passou");
    });

    it("a porta da tela do agente faz a mesma conferência; com os trabalhadores desligados na empresa, nada segura", async () => {
      await testar((await proposta()).id, "pior", [TROCA]);
      const daTela = async (tipo?: string) => recusa(exigirQueNadaSegureAMelhoria(pool as never, e.org, a.agente, await sugerir(tipo)));
      expect(await daTela()).toBe("ensaio_piorou_caso_protegido");
      expect(await daTela("org_memory_entry")).toBe("passou");
      await pool.query("update public.organizations set settings = jsonb_set(settings, '{trabalhadores,ativa}', 'false') where id = $1", [e.org]);
      expect(await daTela()).toBe("passou");
    });
  });

  it("a pessoa que pede o teste completo não recebe o do trabalhador no lugar", async () => {
    const { id } = await proposta();
    const dele = await testar(id, null, [TROCA], "trabalhador");
    expect(await recusa(testar(id, null))).toBe("ensaio_em_andamento");
    expect(await testar(id, null, [], "trabalhador")).toBe(dele);
  });

  it("modelo fora do plano da empresa: o teste é recusado antes de existir", async () => {
    await conversa(1);
    const { id } = await proposta();
    const volta = await reverter();
    vi.mocked(versaoForaDoPlano).mockImplementation(async (_db, org, agente, v) => org === e.org && agente === a.agente && v.model === a.modelo && v.credential_id === null);
    try {
      for (const p of [id, volta]) expect(await recusa(testar(p, null))).toBe(MODELO_FORA_DO_PLANO);
      expect(await recusa(criarEnsaio(admin, pool, quem(), { agent_id: a.agente, versao_candidata_id: a.versao }))).toBe(MODELO_FORA_DO_PLANO);
      expect(await valor("select count(*)::int from public.trabalhadores_ensaios where organization_id = $1", [e.org])).toBe(0);
    } finally {
      vi.mocked(versaoForaDoPlano).mockImplementation(async () => false);
    }
  });
});

describe("a conversa que provou o achado", () => {
  /** Um achado que cita uma fala de cada conversa, e a proposta que o corrige. `fala`: a posição da citada na conversa. */
  async function comAchado(citadas: Array<{ id: string }>, { fala = 1, tarefa: dados = {} }: { fala?: number; tarefa?: Record<string, unknown> } = {}) {
    const p = await propondo(e, dados);
    const relatorio = await valor<string>(
      `insert into public.trabalhadores_relatorios (organization_id, execucao_id, periodo_inicio, periodo_fim, conversas_no_periodo, conversas_lidas)
       values ($1, $2, '2030-01-01', '2030-01-02', 9, 9) returning id`, [e.org, p.execucaoId]);
    const achado = await valor<string>(
      `insert into public.trabalhadores_achados (organization_id, relatorio_id, ordem, categoria, titulo, explicacao)
       values ($1, $2, 1, 'resposta_fora_do_ensinado', 'Título fictício', 'Explicação fictícia') returning id`, [e.org, relatorio]);
    for (const { id } of citadas) {
      await pool.query("insert into public.trabalhadores_leituras (organization_id, execucao_id, conversation_id, inteira) values ($1, $2, $3, true)", [e.org, p.execucaoId, id]);
      await pool.query(
        `insert into public.trabalhadores_provas (organization_id, achado_id, conversation_id, message_id)
         select $1, $2, $3, (select id from public.messages where conversation_id = $3 order by sent_at offset $4 limit 1)`, [e.org, achado, id, fala]);
    }
    const { id } = await proporMudanca(admin, pool, p, {
      operacao: "agente.alterar", conteudo: { agent_id: a.agente, instrucoes: { anexar_ao_final: "Avise que a entrega leva dois dias." } },
      titulo: "Mudança fictícia", justificativa: null, achadoId: achado,
    });
    return { id, achado, tarefa: p.tarefaId };
  }
  const casosDe = (ensaio: string) =>
    linhas<{ c: string | null; pergunta: string; achado: boolean }>(
      "select origem_conversation_id as c, pergunta, (contexto ->> 'do_achado')::boolean as achado from public.trabalhadores_ensaio_casos where ensaio_id = $1 order by ordem", [ensaio]);

  it("entra primeiro, por mais antiga que seja, com a pergunta que levou à fala citada", async () => {
    // Noventa dias atrás: fora das que o teste escolhe sozinho.
    const antiga = await conversa(90 * 24);
    for (let i = 1; i <= 9; i += 1) await conversa(i);
    const p = await comAchado([antiga]);
    const { id } = await criarEnsaio(admin, pool, quem(), { proposta_id: p.id });
    const casos = await casosDe(id);
    expect(casos[0]).toEqual({ c: antiga.id, pergunta: `Oi ${90 * 24}`, achado: true });
    expect(casos).toHaveLength(8);
    expect(casos.filter((c) => c.achado)).toHaveLength(1);
    expect(new Set(casos.map((c) => c.c)).size).toBe(8);
  });

  it("testar só esta conversa compara as duas respostas dela e de mais nenhuma", async () => {
    const [citada, solta] = [await conversa(1), await conversa(2)];
    const p = await comAchado([citada], { fala: 3 });
    expect((await detalharLinha(admin, pool, e.org, p.id, dono)).conversas_do_achado).toEqual([{ conversation_id: citada.id, contato: "Contato fictício" }]);
    expect(await recusa(criarEnsaio(admin, pool, quem(), { proposta_id: p.id, conversa_id: solta.id }))).toBe("ensaio_conversa_indisponivel");
    const antes = await valor("select count(*)::int from public.messages where organization_id = $1", [e.org]);
    const { id } = await criarEnsaio(admin, pool, quem(), { proposta_id: p.id, conversa_id: citada.id });
    // Quem pede o teste completo agora não recebe o de uma conversa só no lugar.
    expect(await recusa(criarEnsaio(admin, pool, quem(), { proposta_id: p.id }))).toBe("ensaio_em_andamento");
    const m = motor();
    await rodar(m);
    expect(m.pedidos).toHaveLength(2);
    expect(await verEnsaio(admin, pool, e.org, id, "pessoa")).toMatchObject({
      situacao: "concluido", achado_fora: [],
      casos: [{ do_achado: true, pergunta: "Pergunta 1: vocês entregam?", atual: { texto: "Resposta antiga" }, candidata: { texto: "Resposta nova" } }],
    });
    expect(await valor("select count(*)::int from public.messages where organization_id = $1", [e.org])).toBe(antes);
  });

  it("a que saiu do alcance é dita como tal, e o teste segue com as outras", async () => {
    const [dentro, fora, semTexto] = [await conversa(1), await conversa(2), await conversa(3)];
    const funil = await valor<string>("insert into public.crm_pipelines (organization_id, name, slug) values ($1, 'Funil fictício', $2) returning id", [e.org, `f-${randomUUID()}`]);
    const etapa = await valor<string>("insert into public.crm_stages (organization_id, pipeline_id, name, slug, position) values ($1, $2, 'Etapa', $3, 1) returning id", [e.org, funil, `e-${randomUUID()}`]);
    for (const c of [dentro, semTexto]) {
      await pool.query("insert into public.crm_leads (organization_id, pipeline_id, stage_id, contact_id, title) values ($1, $2, $3, $4, 'Negócio fictício')", [e.org, funil, etapa, c.pessoa]);
    }
    const p = await comAchado([dentro, fora, semTexto], { tarefa: { pipeline_id: funil } });
    await pool.query("update public.messages set revoked_at = now() where conversation_id = $1 and direction = 'inbound'", [semTexto.id]);
    const { id } = await criarEnsaio(admin, pool, quem(), { proposta_id: p.id });
    expect((await casosDe(id)).map((c) => c.c)).toEqual([dentro.id]);
    expect((await verEnsaio(admin, pool, e.org, id, "pessoa")).achado_fora).toEqual(["saiu_do_alcance", "sem_pergunta"]);
    await rodar(motor());
    for (const c of [fora, semTexto]) {
      expect(await recusa(criarEnsaio(admin, pool, quem(), { proposta_id: p.id, conversa_id: c.id }))).toBe("ensaio_conversa_indisponivel");
    }
  });

  it.each(["is_anonymized = true, anonymized_at = now()", "is_personal = true"])("cliente que sai depois do teste (%s) leva o texto, e o resultado ainda abre", async (campos) => {
    const [sai, fica] = [await conversa(1), await conversa(2)];
    const p = await comAchado([sai, fica]);
    const { id } = await criarEnsaio(admin, pool, quem(), { proposta_id: p.id });
    await rodar(motor());
    await pool.query(`update public.contacts set ${campos} where id = $1`, [sai.pessoa]);
    const visto = await verEnsaio(admin, pool, e.org, id, "pessoa");
    expect(visto.casos.filter((c) => c.apagado)).toMatchObject([{ pergunta: null, atual: null, candidata: null, impede: false }]);
    expect(visto.casos.filter((c) => !c.apagado).map((c) => c.pergunta)).toEqual(["Oi 2"]);
    expect(JSON.stringify(visto)).not.toContain("Oi 1");
    expect((await detalharLinha(admin, pool, e.org, p.id, dono)).conversas_do_achado).toEqual([]);
    expect(await recusa(criarEnsaio(admin, pool, quem(), { proposta_id: p.id, conversa_id: sai.id }))).toBe("proposta_ja_decidida");
  });

  it("a tarefa que corrige o achado marca a proposta, mesmo que o trabalhador não repita de onde ela veio", async () => {
    const { achado } = await comAchado([await conversa(1)]);
    const p = await proposta({ origem: "achado", origem_id: achado });
    expect(await valor("select achado_id from public.trabalhadores_propostas where id = $1", [p.id])).toBe(achado);
  });
});

describe("junto com a saída de um cliente", () => {
  const SAIDAS: Record<string, (c: { id: string; pessoa: string }) => [string, unknown[]]> = {
    "excluir a conversa": (c) => ["delete from public.conversations where id = $1", [c.id]],
    "excluir o contato com histórico": (c) => ["select public.fn_apagar_contato_com_historico($1, $2)", [c.pessoa, e.org]],
    "anonimizar o contato": (c) => ["update public.contacts set is_anonymized = true, anonymized_at = now() where id = $1", [c.pessoa]],
  };
  const saidas = Object.keys(SAIDAS);

  /** Até a conexão esperar por uma trava, ou `fim` terminar. */
  async function pararOuAcabar(pid: number, fim: Promise<unknown>) {
    let acabou = false;
    void fim.finally(() => { acabou = true; });
    for (let i = 0; i < 200 && !acabou; i += 1) {
      if (await valor("select wait_event_type = 'Lock' from pg_stat_activity where pid = $1", [pid])) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    if (!acabou) throw new Error("a conexão não parou nem terminou");
  }
  const erroDe = (p: Promise<unknown>) => p.then(() => null, (x: Error) => x.message);
  const pidDe = async (c: pg.PoolClient) => (await c.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]!.pid;
  const textos = (ensaio: string) =>
    linhas<{ c: string | null; pergunta: string }>("select origem_conversation_id as c, pergunta from public.trabalhadores_ensaio_casos where ensaio_id = $1 order by pergunta", [ensaio]);

  /** Um pool cuja transação chama `antes` logo antes do comando que casa com `onde`. */
  const comParada = (onde: RegExp, antes: () => Promise<void>) =>
    ({
      query: pool.query.bind(pool),
      connect: async () => {
        const c = await pool.connect();
        return {
          query: async (texto: string, valores?: unknown[]) => {
            if (onde.test(texto)) await antes();
            return c.query(texto, valores);
          },
          release: () => c.release(),
        };
      },
    }) as unknown as typeof pool;

  const MOMENTOS = [["antes de escolher os casos", /with perguntas as/], ["antes de gravar os casos", /insert into public\.trabalhadores_ensaio_casos/]] as const;
  it.each(saidas.flatMap((s) => MOMENTOS.flatMap(([quando, onde]) => [false, true].map((ligada) => ({ s, quando, onde, ligada })))))(
    "$s $quando, com a tarefa ligada a ela: $ligada, termina dos dois lados e não deixa texto",
    async ({ s, onde, ligada }) => {
      const [sai, fica] = [await conversa(1), await conversa(2)];
      const p = await proposta(ligada ? { vinculos: [{ tipo: "conversa", alvo_id: sai.id }] } : {});
      const outra = await pool.connect();
      try {
        const pid = await pidDe(outra);
        const [texto, valores] = SAIDAS[s]!(sai);
        let saida: Promise<string | null> | undefined;
        const banco = comParada(onde, async () => {
          saida = erroDe(outra.query(texto, valores));
          await pararOuAcabar(pid, saida);
        });
        const criado = await criarEnsaio(admin, banco, quem(), { proposta_id: p.id });
        expect(saida).toBeDefined();
        expect(await saida).toBeNull();
        const casos = await textos(criado.id);
        expect(casos.map((c) => c.pergunta)).toContain("Pergunta 2: vocês entregam?");
        expect(casos.find((c) => c.pergunta.startsWith("Pergunta 2"))!.c).toBe(fica.id);
        expect(JSON.stringify(casos)).not.toContain("Pergunta 1");
      } finally {
        outra.release();
      }
    },
  );

  it.each(saidas)("%s ainda sem confirmar: o cliente não vira caso, e a tarefa ligada a ele recusa o teste", async (s) => {
    const [sai, fica] = [await conversa(1), await conversa(2)];
    const [solta, ligada] = [await proposta(), await proposta({ vinculos: [{ tipo: "conversa", alvo_id: sai.id }] })];
    const outra = await pool.connect();
    try {
      await outra.query("begin");
      const [texto, valores] = SAIDAS[s]!(sai);
      await outra.query(texto, valores);
      const { id } = await criarEnsaio(admin, pool, quem(), { proposta_id: solta.id });
      expect(await textos(id)).toEqual([{ c: fica.id, pergunta: "Pergunta 2: vocês entregam?" }]);
      await pool.query("update public.trabalhadores_ensaios set situacao = 'falhou' where id = $1", [id]);

      let pid = 0;
      const real = pool.connect.bind(pool);
      const banco = { query: pool.query.bind(pool), connect: async () => { const c = await real(); pid = await pidDe(c); return c; } } as unknown as typeof pool;
      const segundo = recusa(criarEnsaio(admin, banco, quem(), { proposta_id: ligada.id }));
      while (pid === 0) await new Promise((r) => setTimeout(r, 25));
      await pararOuAcabar(pid, segundo);
      await outra.query("commit");
      expect(await segundo).toBe("tarefa_encerrada");
    } finally {
      await outra.query("rollback");
      outra.release();
    }
  });

  const COPIADA: CasoEscrito = {
    pergunta: "Marca fictícia: vocês trocam?", esperado: "Dizer que sim.", nao_pode_piorar: true,
    historico: [{ direction: "inbound", body: "Comprei ontem." }, { direction: "outbound", body: "Que bom! Deu certo?" }],
  };
  /** Uma pergunta protegida escrita na tarefa ligada ao cliente, e a proposta de outra tarefa que vai levá-la. */
  async function deOutraTarefa() {
    const [sai] = [await conversa(1), await conversa(2)];
    const p = await proposta({ vinculos: [{ tipo: "conversa", alvo_id: sai.id }] });
    const original = (await criarEnsaio(admin, pool, quem(), { proposta_id: p.id, casos: [COPIADA] })).id;
    await rodar(motor(undefined, "pior"));
    // Sem mensagem, a conversa não vira caso do teste novo, e só a pergunta copiada liga os dois.
    await pool.query("delete from public.messages where conversation_id = $1", [sai.id]);
    return { sai, original, nova: await proposta() };
  }

  it("a cópia é igual à original na pergunta, no esperado, no histórico e no agente", async () => {
    const { original, nova } = await deOutraTarefa();
    const copia = (await criarEnsaio(admin, pool, quem(), { proposta_id: nova.id })).id;
    const [x, y] = await Promise.all([original, copia].map((id) =>
      linhas(`select n.agent_id, c.pergunta, c.esperado, c.contexto -> 'historico' as historico from public.trabalhadores_ensaios n
                join public.trabalhadores_ensaio_casos c on c.ensaio_id = n.id where n.id = $1 and c.contexto ->> 'nao_pode_piorar' = 'true'`, [id])));
    expect(x).toEqual([{ agent_id: a.agente, pergunta: COPIADA.pergunta, esperado: COPIADA.esperado, historico: COPIADA.historico }]);
    expect(y).toEqual(x);
  });

  it.each(saidas)("%s enquanto a pergunta é copiada para outra tarefa: espera a cópia, e apaga as duas", async (s) => {
    const { sai, original, nova } = await deOutraTarefa();
    const outra = await pool.connect();
    try {
      const pid = await pidDe(outra);
      const [texto, valores] = SAIDAS[s]!(sai);
      let saida: Promise<string | null> | undefined;
      const banco = comParada(/insert into public\.trabalhadores_ensaio_casos/, async () => {
        saida = erroDe(outra.query(texto, valores));
        await pararOuAcabar(pid, saida);
      });
      const { id } = await criarEnsaio(admin, banco, quem(), { proposta_id: nova.id });
      expect(saida).toBeDefined();
      expect(await saida).toBeNull();
      expect(JSON.stringify([await textos(original), await textos(id)])).not.toContain(COPIADA.pergunta);
      expect((await textos(id)).map((c) => c.pergunta)).toContain("[redigido]");
    } finally {
      outra.release();
    }
  });

  it.each(saidas)("%s ainda sem confirmar: quem copia espera, e a pergunta apagada não entra no teste novo", async (s) => {
    const { sai, nova } = await deOutraTarefa();
    const outra = await pool.connect();
    try {
      await outra.query("begin");
      const [texto, valores] = SAIDAS[s]!(sai);
      await outra.query(texto, valores);
      let pid = 0;
      const banco = { query: pool.query.bind(pool), connect: async () => { const c = await pool.connect(); pid = await pidDe(c); return c; } } as unknown as typeof pool;
      const criado = criarEnsaio(admin, banco, quem(), { proposta_id: nova.id });
      while (pid === 0) await new Promise((r) => setTimeout(r, 25));
      await pararOuAcabar(pid, criado);
      await outra.query("commit");
      expect((await textos((await criado).id)).map((c) => c.pergunta)).toEqual(["Pergunta 2: vocês entregam?"]);
    } finally {
      await outra.query("rollback");
      outra.release();
    }
  });
});

describe("agente que nunca foi publicado", () => {
  const TROCA: CasoEscrito = { pergunta: "Vocês trocam peça com defeito?", esperado: "Dizer que sim.", nao_pode_piorar: true };
  let novo: Awaited<ReturnType<typeof agenteNuncaPublicado>>;
  beforeEach(async () => {
    novo = await agenteNuncaPublicado(e.org, dono.userId);
  });
  const pedirMudanca = async (texto = "Avise que a entrega leva dois dias.") =>
    (await pedir(admin, await propondo(e), "agente.alterar", { agent_id: novo.agente, instrucoes: { anexar_ao_final: texto } })).id;
  const motorDe = async (teste: string, resultado?: "melhor" | "pior") => {
    const atual = await valor<string>("select versao_atual_id from public.trabalhadores_ensaios where id = $1", [teste]);
    return motor((p) => pronta(p.versionId === atual ? "Resposta antiga" : "Resposta nova"), resultado);
  };
  const testar = async (id: string, resultado: "melhor" | "pior", casos: CasoEscrito[] = [TROCA]) => {
    const teste = (await criarEnsaio(admin, pool, quem(), { proposta_id: id, casos })).id;
    await rodar(await motorDe(teste, resultado));
    return teste;
  };
  const editar = (texto = "Texto que uma pessoa escreveu agora.") => pool.query("update public.ai_agent_versions set system_prompt = $2 where id = $1", [novo.rascunho, texto]);
  const publicar = () => pool.query("select * from public.fn_publish_ai_agent_version($1, $2, $3, true, null)", [e.org, novo.agente, novo.rascunho]);

  it("compara o rascunho de agora com a proposta, as duas em cópias que não mudam mais, e nada é publicado", async () => {
    // Recém-criado pelo trabalhador: nem o número foi escolhido ainda.
    await pool.query("update public.ai_agent_versions set channel_session_id = null where id = $1", [novo.rascunho]);
    const id = await pedirMudanca();
    const { id: teste } = await criarEnsaio(admin, pool, quem(), { proposta_id: id, casos: [TROCA] });
    const versoes = () =>
      linhas<{ papel: string; status: string; system_prompt: string }>(
        `select case v.id when n.versao_atual_id then 'atual' else 'nova' end as papel, v.status, v.system_prompt from public.trabalhadores_ensaios n
           join public.ai_agent_versions v on v.id in (n.versao_atual_id, n.versao_candidata_id) where n.id = $1 order by 1`, [teste]);
    const paradas = await versoes();
    expect(paradas).toEqual([
      { papel: "atual", status: "superseded", system_prompt: "Atenda com educação e tire dúvidas da loja." },
      { papel: "nova", status: "superseded", system_prompt: expect.stringContaining("dois dias") },
    ]);
    // Editar o rascunho durante o teste não troca o que ele compara.
    await editar();
    expect(await versoes()).toEqual(paradas);
    const m = await motorDe(teste);
    await rodar(m);
    expect(new Set(m.pedidos.map((p) => p.versionId)).size).toBe(2);
    expect(m.pedidos.map((p) => p.versionId)).not.toContain(novo.rascunho);
    expect(await verEnsaio(admin, pool, e.org, teste, "pessoa")).toMatchObject({ situacao: "concluido", placar: { casos: 1, melhor: 1 } });
    expect(await valor("select published_version_id from public.ai_agents where id = $1", [novo.agente])).toBeNull();
    expect(await valor("select id from public.ai_agent_versions where agent_id = $1 and status = 'draft'", [novo.agente])).toBe(novo.rascunho);
  });

  it("depois do teste a proposta entra no mesmo rascunho; o segundo teste reaproveita a cópia", async () => {
    const id = await pedirMudanca();
    await testar(id, "melhor");
    await testar(id, "melhor");
    expect(await valor("select count(distinct versao_atual_id)::int from public.trabalhadores_ensaios where agent_id = $1", [novo.agente])).toBe(1);
    await decidir(admin, e.org, id, dono);
    expect(await aplicarProposta(admin, pool, alvo(id))).toMatchObject({ situacao: "aplicada" });
    expect(await linhas("select id, system_prompt like '%dois dias%' as mudou from public.ai_agent_versions where agent_id = $1 and status = 'draft'", [novo.agente]))
      .toEqual([{ id: novo.rascunho, mudou: true }]);
    expect(await valor("select published_version_id from public.ai_agents where id = $1", [novo.agente])).toBeNull();
  });

  it.each([["editou", editar], ["publicou", publicar]] as const)("alguém %s o rascunho entre o teste e a aprovação: a proposta não entra", async (_nome, mexer) => {
    const id = await pedirMudanca();
    await testar(id, "melhor");
    await mexer();
    const antes = await valor<string>("select system_prompt from public.ai_agent_versions where id = $1", [novo.rascunho]);
    expect(await recusa(decidir(admin, e.org, id, dono).then(() => aplicarProposta(admin, pool, alvo(id))))).toBe("mudou_desde_a_previa");
    expect(await valor("select system_prompt from public.ai_agent_versions where id = $1", [novo.rascunho])).toBe(antes);
  });

  it.each([["editou", editar], ["publicou", publicar]] as const)("alguém %s o rascunho depois da proposta: o teste não começa", async (_nome, mexer) => {
    const id = await pedirMudanca();
    await mexer();
    expect(await recusa(criarEnsaio(admin, pool, quem(), { proposta_id: id, casos: [TROCA] }))).toBe("mudou_desde_a_previa");
  });

  it("a pergunta que não pode piorar segura a aprovação, e o administrador consegue liberar", async () => {
    const id = await pedirMudanca();
    const teste = await testar(id, "pior");
    expect(await recusa(decidir(admin, e.org, id, dono))).toBe("ensaio_piorou_caso_protegido");
    // Segura também outra proposta feita sobre o mesmo rascunho.
    const outra = await pedirMudanca("Avise que a retirada é na loja.");
    expect(await recusa(decidir(admin, e.org, outra, dono))).toBe("ensaio_piorou_caso_protegido");
    const [caso] = (await verEnsaio(admin, pool, e.org, teste, "pessoa")).casos;
    expect(caso).toMatchObject({ impede: true });
    await liberarCaso(pool, quem(), teste, { caso_id: caso!.id, motivo: "A regra de troca mudou." });
    await decidir(admin, e.org, id, dono);
    expect(await aplicarProposta(admin, pool, alvo(id))).toMatchObject({ situacao: "aplicada" });
  });
});
