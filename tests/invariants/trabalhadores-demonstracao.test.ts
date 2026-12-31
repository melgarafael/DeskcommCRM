import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * `pnpm demo:trabalhadores` sobre o banco de verdade: cria, repete sem duplicar, atende as jornadas pelas
 * rotas do executor e do MCP até aplicar e desfazer, recusa banco com outra empresa e apaga só o que criou.
 */
const SEGREDO = "segredo-ficticio-".repeat(3);
const ligado = vi.hoisted(() => {
  process.env.TRABALHADORES_SECRET = "segredo-ficticio-".repeat(3);
  process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3001";
  process.env.SUPABASE_DB_URL = `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`;
  return { db: null as unknown, pool: null as unknown };
});
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ligado.db }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: () => ligado.pool }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined }));
// O auxiliar das specs abre a própria conexão e espera com o `expect` do Playwright.
vi.mock("@supabase/supabase-js", async (original) => ({
  ...(await original<typeof import("@supabase/supabase-js")>()),
  createClient: () => new Proxy({}, { get: (_, nome) => Reflect.get(ligado.db as object, nome) as unknown }),
}));
vi.mock("../e2e/helpers/test", async () => ({ expect: (await import("vitest")).expect }));

import { POST as mcp } from "@/app/api/mcp/route";
import * as rEncerrar from "@/app/api/v1/trabalhadores/executor/encerrar/route";
import * as rEstado from "@/app/api/v1/trabalhadores/executor/estado/route";
import * as rReivindicar from "@/app/api/v1/trabalhadores/executor/reivindicar/route";
import * as rSinal from "@/app/api/v1/trabalhadores/executor/sinal/route";
import { env } from "@/lib/env";
import { agirNoAchado } from "@/lib/trabalhadores/analise/acoes";
import type { Mandato } from "@/lib/trabalhadores/contratos";
import { andarPropostas, aplicarProposta, reverterProposta } from "@/lib/trabalhadores/propostas/aplicar";
import { criarTarefaDeTrabalhador } from "@/lib/trabalhadores/tarefas";
import type { createAdminClient } from "@/lib/supabase/admin";
import { apagar, preparar, roteiro } from "@/scripts/demonstracao-trabalhadores";

import { cumprir, reivindicar } from "../e2e/helpers/trabalhadores";
import { pgComoSupabase } from "../pg-como-supabase";
import { db as banco } from "../support/analise-apoio";
import { bancoDasOperacoes } from "../support/operacoes-pg";
import { decidir } from "../support/propostas-pg";
import { linhas, pool, valor } from "./trabalhadores-apoio";

const token = pgComoSupabase(pool);
const operacoes = bancoDasOperacoes(pool);
const pessoas = {
  createUser: async ({ email }: { email: string }) => {
    const id = randomUUID();
    await pool.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
    return { data: { user: { id } }, error: null };
  },
  updateUserById: async (id: string) => ({ error: (await linhas("select 1 from auth.users where id = $1", [id])).length === 1 ? null : new Error("pessoa inexistente") }),
  listUsers: async () => ({ data: { users: await linhas("select id, email from auth.users") }, error: null }),
  deleteUser: async (id: string) => (await pool.query("delete from auth.users where id = $1", [id]), { error: null }),
};
const db = {
  auth: { admin: pessoas },
  // A decisão leva uma lista de itens (`uuid[]`), que o adaptador da análise manda como JSON.
  rpc: (nome: string, args: never, o?: never) => (nome === "fn_trabalhadores_decidir" ? operacoes.rpc(nome, args) : banco.rpc(nome, args, o)),
  from: (tabela: string) => {
    // Gravar a tarefa da equipe devolve o negócio embutido, que o PostgREST entende e o adaptador da análise não.
    if (tabela === "crm_tasks") return operacoes.from(tabela);
    if (tabela !== "api_tokens") return banco.from(tabela);
    const t = token.from(tabela);
    return { ...t, select: (c: string, o?: never) => t.select(c?.replace("organizations!inner(status)", "organizations:organization_id(status)"), o) };
  },
} as unknown as ReturnType<typeof createAdminClient>;
ligado.db = db;
ligado.pool = pool;

const ROTAS: Record<string, (req: never) => Promise<Response>> = {
  "/api/mcp": mcp,
  "/api/v1/trabalhadores/executor/estado": rEstado.POST,
  "/api/v1/trabalhadores/executor/reivindicar": rReivindicar.POST,
  "/api/v1/trabalhadores/executor/sinal": rSinal.POST,
  "/api/v1/trabalhadores/executor/encerrar": rEncerrar.POST,
};

beforeAll(() => {
  Object.assign(env, { TRABALHADORES_SECRET: SEGREDO });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const rota = ROTAS[new URL(url).pathname];
    if (!rota) throw new Error(`fora da demonstração: ${url}`);
    return rota(new Request(url, init) as never);
  });
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await pool.end();
});

const empresa = (sufixo: string) =>
  linhas<{ org: string; autor: string }>(
    `select o.id as org, u.user_id as autor from public.organizations o join public.user_organizations u on u.organization_id = o.id where o.slug = $1`,
    [`trabalhadores-demonstracao-${sufixo}`],
  ).then((r) => r[0]!);
const quantas = (tabela: string, org: string) => valor<number>(`select count(*)::int from public.${tabela} where organization_id = $1`, [org]);
async function atender(): Promise<void> {
  const trabalho = await reivindicar();
  if (!trabalho) throw new Error("a fila está vazia");
  await cumprir(trabalho, roteiro);
}
const pedir = async (sufixo: string, tipo: "investigar" | "preparar" | "executar", pedido: string, mandato?: Mandato) => {
  const { org, autor } = await empresa(sufixo);
  return criarTarefaDeTrabalhador(db, {
    orgId: org, autor, origem: "pessoa",
    dados: { titulo: "Pedido fictício", pedido, tipo, prioridade: "normal", depende_de: [], vinculos: [], ...(tipo === "investigar" ? { modo_de_leitura: "completa" } : {}), ...(mandato ? { mandato, autonomia: 4 } : {}) },
  });
};
const propostas = (tarefa: string) =>
  linhas<{ operacao: string; situacao: string }>("select operacao, situacao from public.trabalhadores_propostas where tarefa_id = $1", [tarefa]);
const idDaProposta = (tarefa: string) => valor<string>("select id from public.trabalhadores_propostas where tarefa_id = $1", [tarefa]);
const itens = (proposta: string) =>
  linhas<{ situacao: string; alvo_id: string; recibo: { alvo_tipo: string; alvo_id: string } | null }>(
    "select situacao, alvo_id, recibo from public.trabalhadores_itens where proposta_id = $1 order by ordem", [proposta],
  );

describe("a demonstração dos trabalhadores", () => {
  it("não toca num banco que tem outra empresa", async () => {
    const id = randomUUID();
    await pool.query("insert into public.organizations (id, slug, legal_name, display_name) values ($1, 'empresa-de-alguem', 'Empresa', 'Empresa')", [id]);
    await expect(preparar()).rejects.toThrow("não é da demonstração");
    expect(await linhas("select slug from public.organizations")).toEqual([{ slug: "empresa-de-alguem" }]);
    await pool.query("delete from public.organizations where id = $1", [id]);
  });

  it("cria as duas empresas, e repetir não duplica nada", async () => {
    const entradas = await preparar();
    expect(entradas.map((e) => e.email)).toEqual(["trabalhadores-demonstracao-vazia@invariant.test", "trabalhadores-demonstracao-loja@invariant.test"]);
    const [vazia, loja] = [await empresa("vazia"), await empresa("loja")];
    const retrato = async () => [
      await linhas("select id from public.organizations order by id"), await linhas("select id from auth.users order by id"),
      ...(await Promise.all(["conversations", "messages", "crm_leads", "trabalhadores_equipe", "ai_agents"].map((t) => quantas(t, loja.org)))),
    ];
    const antes = await retrato();
    expect(antes.slice(2)).toEqual([24, 88, 24, 2, 1]);
    expect([await quantas("ai_agents", vazia.org), await quantas("contacts", vazia.org)]).toEqual([0, 0]);
    const de_novo = await preparar();
    expect(await retrato()).toEqual(antes);
    expect(de_novo[0]!.senha).not.toBe(entradas[0]!.senha);
  });

  it("criação interrompida recomeça do zero, sem sobra", async () => {
    await pool.query("update public.organizations set settings = settings - 'demonstracao_dos_trabalhadores' where slug like '%-loja'");
    await preparar();
    expect(await valor("select count(*)::int from public.organizations")).toBe(2);
    expect(await quantas("conversations", (await empresa("loja")).org)).toBe(24);
  });

  it("jornada 1: a empresa vazia recebe a operação inicial para aprovar", async () => {
    const { org } = await empresa("vazia");
    await pool.query(
      `insert into public.trabalhadores_equipe (organization_id, nome, funcoes, programa, modalidade, autonomia) values ($1, 'Montador', '{operador,treinador}', 'simulado', 'simulada', 2)`,
      [org],
    );
    const tarefa = await pedir("vazia", "preparar", "Prepare a operação inicial da clínica.");
    await atender();
    expect(await propostas(tarefa)).toEqual([{ operacao: "operacao.montar", situacao: "em_revisao" }]);
  });

  it("jornadas 2 e 3: a análise acha o problema, e a correção chega com o teste pronto", async () => {
    const { org, autor } = await empresa("loja");
    await pedir("loja", "investigar", "O que a IA não está sabendo responder?");
    await atender();
    const [achado] = await linhas<{ id: string; titulo: string }>("select id, titulo from public.trabalhadores_achados where organization_id = $1", [org]);
    expect(achado!.titulo).toBe("Parcelamento sem resposta");
    const { tarefa_id } = (await agirNoAchado({ admin: db, orgId: org, autor, requestId: "demonstracao" }, achado!.id, { acao: "preparar_correcao" }))!;
    await atender();
    expect(await propostas(tarefa_id!)).toEqual([{ operacao: "agente.alterar", situacao: "em_revisao" }]);
    expect(await quantas("trabalhadores_ensaio_casos", org)).toBe(2);

    const noAr = () =>
      valor<string>("select v.system_prompt from public.ai_agents a join public.ai_agent_versions v on v.id = a.published_version_id where a.organization_id = $1", [org]);
    const antes = await noAr();
    const id = await idDaProposta(tarefa_id!);
    const alvo = { orgId: org, propostaId: id, requestId: "req-teste" };
    await decidir(db, org, id, { userId: autor, role: "admin" });
    expect(await aplicarProposta(db, pool, alvo)).toMatchObject({ situacao: "aplicada", aplicados: 1 });
    expect(await noAr()).toContain("seis vezes sem juros");
    expect((await itens(id)).map((i) => i.recibo?.alvo_id)).toEqual([expect.any(String)]);
    expect(await reverterProposta(db, pool, alvo, { userId: autor, role: "admin" })).toMatchObject({ situacao: "revertida" });
    expect(await noAr()).toBe(antes);
  });

  it("jornada 4: o lote deixa de fora quem pediu para não receber", async () => {
    const tarefa = await pedir("loja", "preparar", "Prepare uma tarefa para cada negócio parado.");
    await atender();
    expect(await propostas(tarefa)).toEqual([{ operacao: "negocios.tarefa", situacao: "em_revisao" }]);
    expect(
      await linhas(
        `select i.situacao, count(*)::int as n from public.trabalhadores_itens i join public.trabalhadores_propostas p on p.id = i.proposta_id
          where p.tarefa_id = $1 group by 1 order by 1`,
        [tarefa],
      ),
    ).toEqual([{ situacao: "pendente", n: 23 }, { situacao: "pulado", n: 1 }]);
  });

  it("jornada 5: com uma regra, o que cabe nela entra sozinho, com recibo por item, e não tem volta", async () => {
    const { org, autor } = await empresa("loja");
    const antes = await quantas("crm_tasks", org);
    const tarefa = await pedir("loja", "executar", "Crie uma tarefa para cada negócio parado.", {
      operacoes: ["negocios.tarefa"], max_itens: 5, valido_ate: "2099-01-01T00:00:00Z",
    });
    await atender();
    expect(await propostas(tarefa)).toEqual([{ operacao: "negocios.tarefa", situacao: "aprovada" }]);

    // Quem aplica é o relógio do servidor. Bater de novo não repete nada.
    await andarPropostas(db, pool, "req-teste");
    await andarPropostas(db, pool, "req-teste");
    expect(await propostas(tarefa)).toEqual([{ operacao: "negocios.tarefa", situacao: "aplicada" }]);
    const id = await idDaProposta(tarefa);
    const aplicados = (await itens(id)).filter((i) => i.situacao !== "pulado");
    expect(aplicados.length).toBeGreaterThanOrEqual(4);
    expect(await quantas("crm_tasks", org)).toBe(antes + aplicados.length);
    for (const item of aplicados) {
      expect(item).toMatchObject({ situacao: "aplicado", recibo: { alvo_tipo: "tarefa_humana" } });
      expect(await valor("select lead_id from public.crm_tasks where id = $1", [item.recibo!.alvo_id])).toBe(item.alvo_id);
    }
    await expect(reverterProposta(db, pool, { orgId: org, propostaId: id, requestId: "req-teste" }, { userId: autor, role: "admin" })).rejects.toMatchObject({
      codigo: "sem_volta",
    });
  });

  it("apagar leva só o que o comando criou, mesmo depois de usado", async () => {
    await pool.query("insert into public.organizations (slug, legal_name, display_name) values ('empresa-de-alguem', 'Empresa', 'Empresa')");
    await pool.query("insert into auth.users (id, email) values (gen_random_uuid(), 'alguem@invariant.test')");
    await apagar();
    expect(await linhas("select slug from public.organizations")).toEqual([{ slug: "empresa-de-alguem" }]);
    expect(await linhas("select email from auth.users")).toEqual([{ email: "alguem@invariant.test" }]);
  });
});
