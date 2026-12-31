import { createHash, randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Role } from "@/lib/auth/types";

const sessao = vi.hoisted(() => ({ papel: "manager" as string, org: "", autor: "", registros: [] as Array<Record<string, unknown>> }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", async () => {
  const { bancoDoNucleo } = await import("../support/trabalhadores-nucleo");
  const { pool } = await import("./trabalhadores-apoio");
  return { createAdminClient: () => bancoDoNucleo(pool) };
});
vi.mock("@/lib/agent-engine/db/request-pool", async () => {
  const { pool } = await import("./trabalhadores-apoio");
  return { getRequestPool: () => pool };
});
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/impersonate/support", async (original) => ({
  ...(await original<typeof import("@/lib/impersonate/support")>()),
  requireSupportWrite: async () => null,
}));
vi.mock("@/lib/auth/require-role", async () => {
  const { ROLE_RANK } = await import("@/lib/auth/types");
  return {
    requireRole: async (minimo: Role) =>
      ROLE_RANK[sessao.papel as Role] >= ROLE_RANK[minimo]
        ? { ok: true, user: { id: sessao.autor, idioma: "pt-BR" }, org: { orgId: sessao.org, role: sessao.papel } }
        : { ok: false, response: Response.json({ error: { code: "forbidden_role" } }, { status: 403 }) },
  };
});
vi.mock("@/lib/audit", () => ({
  audit: async (registro: Record<string, unknown>) => void sessao.registros.push(registro),
}));

import * as rAssistente from "@/app/api/v1/trabalhadores/assistente/[id]/route";
import * as rConfiguracao from "@/app/api/v1/trabalhadores/configuracao/route";
import * as rContas from "@/app/api/v1/trabalhadores/contas/route";
import * as rClonar from "@/app/api/v1/trabalhadores/equipe/[id]/clonar/route";
import * as rExportar from "@/app/api/v1/trabalhadores/equipe/[id]/exportar/route";
import * as rTrabalhador from "@/app/api/v1/trabalhadores/equipe/[id]/route";
import * as rImportar from "@/app/api/v1/trabalhadores/equipe/importar/route";
import * as rEquipe from "@/app/api/v1/trabalhadores/equipe/route";
import * as rInicio from "@/app/api/v1/trabalhadores/inicio/route";
import * as rUsar from "@/app/api/v1/trabalhadores/modelos/[id]/usar/route";
import * as rModelos from "@/app/api/v1/trabalhadores/modelos/route";
import * as rPropostas from "@/app/api/v1/trabalhadores/propostas/route";
import * as rDisparos from "@/app/api/v1/trabalhadores/rotinas/[id]/disparos/route";
import * as rRotina from "@/app/api/v1/trabalhadores/rotinas/[id]/route";
import * as rSimular from "@/app/api/v1/trabalhadores/rotinas/[id]/simular/route";
import * as rPrevia from "@/app/api/v1/trabalhadores/rotinas/previa/route";
import * as rRotinas from "@/app/api/v1/trabalhadores/rotinas/route";
import * as rAcoes from "@/app/api/v1/trabalhadores/tarefas/[id]/acoes/route";
import * as rComentarios from "@/app/api/v1/trabalhadores/tarefas/[id]/comentarios/route";
import * as rEventos from "@/app/api/v1/trabalhadores/tarefas/[id]/eventos/route";
import * as rTarefa from "@/app/api/v1/trabalhadores/tarefas/[id]/route";
import * as rVirar from "@/app/api/v1/trabalhadores/tarefas/[id]/virar-rotina/route";
import * as rContagem from "@/app/api/v1/trabalhadores/tarefas/contagem/route";
import * as rTarefas from "@/app/api/v1/trabalhadores/tarefas/route";
import { colunaDe } from "@/components/trabalhadores/formatos";
import { env } from "@/lib/env";
import { esquecerMemoDosModulos } from "@/lib/instalacao/modulos";
import { codigoDeLigar } from "@/lib/trabalhadores/contas-codigo";
import { SITUACOES_DA_PROPOSTA, SITUACOES_DA_TAREFA, SITUACOES_DO_ITEM, TAREFA_ENCERRADA, type TipoDeVinculo } from "@/lib/trabalhadores/contratos";
import { DETECTORES } from "@/lib/trabalhadores/relogio-encaixes";
import { rodarRelogio } from "@/lib/trabalhadores/relogio";
import { criarRotinaSchema, type TarefaResumo } from "@/lib/trabalhadores/respostas";
import { criarRotina, simularRotina } from "@/lib/trabalhadores/rotinas";
import { criarTarefaDeTrabalhador, detalheDaTarefa } from "@/lib/trabalhadores/tarefas";

import { db } from "../support/analise-apoio";
import { bancoDoNucleo, comId, pedido } from "../support/trabalhadores-nucleo";
import { abrirEmpresa, contratar, criar, entregar, instalar, ligarConta, membro, perguntar, pessoa, pool, propor, reivindicar, reivindicarSempre, tarefa, valor, type Empresa } from "./trabalhadores-apoio";

type Rota = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
type Alvo = "tarefa" | "trabalhador" | "rotina" | null;
const CONVERSA = "00000000-0000-4000-8000-000000000070";
const gatilho = { gatilho: "horario", periodicidade: "diaria", hora: "08:00", fuso: "America/Sao_Paulo" };
const novaRotina = { titulo: "Rotina fictícia", pedido: "Olhe as conversas", tipo: "investigar", gatilho };
const novaTarefa = { titulo: "Tarefa fictícia", pedido: "Faça algo fictício", tipo: "investigar" };
const arquivo = { formato: "trabalhador-de-ia", versao: 1, trabalhador: { nome: "Bia", funcoes: ["analista"], autonomia: 4 } };

/** Toda rota de pessoa: método, caminho, tratador, de quem é o id e um corpo válido. */
const ROTAS: Array<[string, string, unknown, Alvo, unknown?]> = [
  ["GET", "tarefas", rTarefas.GET, null],
  ["POST", "tarefas", rTarefas.POST, null, novaTarefa],
  ["GET", "tarefas/contagem", rContagem.GET, null],
  ["GET", "tarefas/[id]", rTarefa.GET, "tarefa"],
  ["GET", "tarefas/[id]/eventos", rEventos.GET, "tarefa"],
  ["POST", "tarefas/[id]/comentarios", rComentarios.POST, "tarefa", { texto: "Oi" }],
  ["POST", "tarefas/[id]/acoes", rAcoes.POST, "tarefa", { acao: "pausar" }],
  ["POST", "tarefas/[id]/virar-rotina", rVirar.POST, "tarefa", { gatilho }],
  ["GET", "assistente/[id]", (req: NextRequest) => rAssistente.GET(req, comId(CONVERSA)), null],
  ["GET", "inicio", rInicio.GET, null],
  ["GET", "equipe", rEquipe.GET, null],
  ["POST", "equipe", rEquipe.POST, null, { nome: "Caio", funcoes: ["operador"] }],
  ["PATCH", "equipe/[id]", rTrabalhador.PATCH, "trabalhador", { nome: "Outro nome", revisao: 1 }],
  ["POST", "equipe/[id]/clonar", rClonar.POST, "trabalhador"],
  ["GET", "equipe/[id]/exportar", rExportar.GET, "trabalhador"],
  ["POST", "equipe/importar", rImportar.POST, null, arquivo],
  ["GET", "modelos", rModelos.GET, null],
  ["POST", "modelos/[id]/usar", rUsar.POST, null],
  ["GET", "rotinas", rRotinas.GET, null],
  ["POST", "rotinas", rRotinas.POST, null, novaRotina],
  ["PATCH", "rotinas/[id]", rRotina.PATCH, "rotina", { ativa: false }],
  ["DELETE", "rotinas/[id]", rRotina.DELETE, "rotina"],
  ["POST", "rotinas/previa", rPrevia.POST, null, gatilho],
  ["POST", "rotinas/[id]/simular", rSimular.POST, "rotina"],
  ["GET", "rotinas/[id]/disparos", rDisparos.GET, "rotina"],
  ["GET", "contas", rContas.GET, null],
  ["POST", "contas", rContas.POST, null, { programa: "simulado", modalidade: "simulada", ciente: true }],
];

let a: Empresa;
let b: Empresa;
const ids: Record<"a" | "b", Record<Exclude<Alvo, null>, string>> = { a: {} as never, b: {} as never };

const entrar = (e: Empresa, papel = "manager") => Object.assign(sessao, { org: e.org, autor: e.autor, papel });
async function chamar(rota: unknown, metodo: string, caminho: string, corpo?: unknown, id = "coordenador", cabecalhos = {}) {
  const r = await (rota as Rota)(pedido(metodo, caminho, corpo, cabecalhos), comId(id));
  const lido = (await r.json()) as { data?: never; meta?: { total?: number; cursor?: string | null }; error?: { code: string; message: string } };
  return { status: r.status, dados: lido.data as unknown, meta: lido.meta, codigo: lido.error?.code, mensagem: lido.error?.message };
}
const ligar = (org: string, ativa: boolean) =>
  pool.query("update public.organizations set settings = jsonb_set(settings, '{trabalhadores,ativa}', $2::jsonb) where id = $1", [org, String(ativa)]);

beforeAll(async () => {
  await instalar();
  await pool.query(
    `insert into public.trabalhadores_executores (programa, modalidade, saudavel, visto_em) values ('simulado', 'simulada', true, now())`,
  );
});
afterAll(async () => pool.end());
beforeEach(async () => {
  esquecerMemoDosModulos();
  sessao.registros = [];
  await pool.query("delete from public.trabalhadores_tarefas");
  a = await abrirEmpresa();
  b = await abrirEmpresa();
  for (const [nome, e] of [["a", a], ["b", b]] as const) {
    entrar(e);
    const rotina = await chamar(rRotinas.POST, "POST", "rotinas", novaRotina);
    expect(rotina.status).toBe(201);
    ids[nome] = { tarefa: await criar(e), trabalhador: e.trabalhador, rotina: (rotina.dados as { id: string }).id };
  }
  sessao.registros = [];
  entrar(a);
});

describe("a lista diz sobre o que é cada tarefa", () => {
  it("o primeiro nome que pode aparecer e quantos mais; contato pessoal e tarefa sem vínculo ficam sem nome", async () => {
    const [um, dois, pessoal] = [await pessoa(a.org), await pessoa(a.org), await pessoa(a.org)];
    const contato = (p: { contato: string }) => ({ tipo: "contato", alvo_id: p.contato });
    const varios = await criar(a, { vinculos: [contato(um), contato(dois)] });
    const so_pessoal = await criar(a, { vinculos: [contato(pessoal)] });
    await pool.query("update public.contacts set is_personal = true where id = $1", [pessoal.contato]);
    const lista = (await chamar(rTarefas.GET, "GET", "tarefas")).dados as Array<{ id: string; sobre: unknown }>;
    const sobre = Object.fromEntries(lista.map((x) => [x.id, x.sobre]));
    expect(sobre[varios]).toEqual({ nome: "Contato fictício", mais: 1 });
    expect([sobre[so_pessoal], sobre[ids.a.tarefa]]).toEqual([null, null]);
  });
});

describe("a lista diz o que falta para a tarefa começar", () => {
  it("só fica sem falta quem a fila entregaria: ligado, com programa respondendo e conta que serve", async () => {
    const claude = { programa: "claude_code", modalidade: "chave" };
    const [pausado, arquivado, semConta] = [
      await contratar(a.org, { nome: "Pausado", situacao: "pausado" }),
      await contratar(a.org, { nome: "Arquivado" }),
      await contratar(a.org, { nome: "Sem conta", ...claude }),
    ];
    const nova = async (trabalhador_id: string) => criar(a, { trabalhador_id });
    // Pausar e arquivar vêm depois do pedido: quem já está assim não recebe tarefa.
    await pool.query("update public.trabalhadores_equipe set situacao = 'ativo' where id = $1", [pausado]);
    const [doPausado, doArquivado, doSemConta] = [await nova(pausado), await nova(arquivado), await nova(semConta)];
    await pool.query("update public.trabalhadores_equipe set situacao = 'pausado' where id = $1", [pausado]);
    await pool.query("update public.trabalhadores_equipe set arquivado_em = now() where id = $1", [arquivado]);
    const faltas = async () => {
      const lista = (await chamar(rTarefas.GET, "GET", "tarefas")).dados as Array<{ id: string; falta: unknown }>;
      return Object.fromEntries(lista.map((x) => [x.id, x.falta]));
    };
    const programa = (visto: string, saudavel = true) =>
      pool.query(
        `insert into public.trabalhadores_executores (programa, modalidade, saudavel, visto_em) values ('claude_code', 'chave', $2, now() - $1::interval)
         on conflict (programa, modalidade) do update set visto_em = excluded.visto_em, saudavel = excluded.saudavel`,
        [visto, saudavel],
      );
    try {
      expect(await faltas()).toMatchObject({ [ids.a.tarefa]: null, [doPausado]: "trabalhador_pausado", [doArquivado]: "sem_trabalhador", [doSemConta]: "programa_parado" });
      const deste = async () => (await faltas())[doSemConta];
      const naFila = async () => (await reivindicar("claude_code", "chave"))?.tarefa_id ?? null;
      await programa("10 minutes");
      expect(await deste()).toBe("programa_parado");
      await programa("0 minutes", false);
      expect(await deste()).toBe("programa_parado");
      await programa("0 minutes");
      expect([await deste(), await naFila()]).toEqual(["sem_conta", null]);

      const credencial = await valor<string>(
        `insert into public.ai_provider_credentials (organization_id, provider, label, api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, validated_at)
         values ($1, 'anthropic', 'Fictícia', '\\x00', '\\x00', '\\x00', '0000', now()) returning id`,
        [a.org],
      );
      const conta = await valor<string>(
        `insert into public.trabalhadores_contas (organization_id, titular, programa, modalidade, credential_id, situacao, conectada_em)
         values ($1, $2, 'claude_code', 'chave', $3, 'limite_atingido', now()) returning id`,
        [a.org, a.autor, credencial],
      );
      expect([await deste(), await naFila()]).toEqual(["limite_da_conta", null]);
      const acertar = (campos: string) => pool.query(`update public.trabalhadores_contas set ${campos} where id = $1`, [conta]);
      await acertar("situacao = 'conectada', valida_ate = now() - interval '1 minute'");
      expect([await deste(), await naFila()]).toEqual(["sem_conta", null]);
      await acertar("valida_ate = null");
      expect([await deste(), await naFila()]).toEqual([null, doSemConta]);
      expect(await deste()).toBeNull();
      const contas = (await chamar(rContas.GET, "GET", "contas")).dados as { contas: object[] };
      expect(contas.contas.every((c) => !("credential_id" in c))).toBe(true);
    } finally {
      await pool.query("delete from public.trabalhadores_executores where programa = 'claude_code' and modalidade = 'chave'");
    }
  });

  it("na conta, vale a entrada que a pessoa ligou: outra entrada no servidor pede conectar de novo", async () => {
    const quem = await contratar(a.org, { nome: "Da conta", programa: "claude_code", modalidade: "conta" });
    await ligarConta(a);
    const id = await criar(a, { trabalhador_id: quem });
    const falta = async () => ((await chamar(rTarefas.GET, "GET", "tarefas")).dados as Array<{ id: string; falta: unknown }>).find((x) => x.id === id)!.falta;
    try {
      expect(await falta()).toBeNull();
      await pool.query("update public.trabalhadores_executores set conta_sessao = $1 where programa = 'claude_code' and modalidade = 'conta'", ["f0".repeat(16)]);
      expect(await falta()).toBe("sem_conta");
    } finally {
      await pool.query("delete from public.trabalhadores_contas where organization_id = $1", [a.org]);
      await pool.query("delete from public.trabalhadores_executores where programa = 'claude_code' and modalidade = 'conta'");
    }
  });
});

describe("a porta de toda rota", () => {
  it.each(ROTAS)("%s %s: atendente recebe 403", async (metodo, caminho, rota, alvo, corpo) => {
    entrar(a, "agent");
    expect((await chamar(rota, metodo, caminho, corpo, alvo ? ids.a[alvo] : undefined)).status).toBe(403);
  });

  it.each(ROTAS)("%s %s: empresa que não ligou recebe 404", async (metodo, caminho, rota, alvo, corpo) => {
    await ligar(a.org, false);
    const r = await chamar(rota, metodo, caminho, corpo, alvo ? ids.a[alvo] : undefined);
    expect([r.status, r.codigo]).toEqual([404, "not_found"]);
    expect(sessao.registros).toEqual([]);
  });

  it.each(ROTAS)("%s %s: gerente da própria empresa é atendido", async (metodo, caminho, rota, alvo, corpo) => {
    const r = await chamar(rota, metodo, caminho, corpo, alvo ? ids.a[alvo] : undefined);
    expect([200, 201], JSON.stringify(r)).toContain(r.status);
  });

  it.each(ROTAS.filter((r) => r[3] !== null))("%s %s: id de outra empresa não existe", async (metodo, caminho, rota, alvo, corpo) => {
    const r = await chamar(rota, metodo, caminho, corpo, ids.b[alvo!]);
    expect([r.status, r.codigo]).toEqual([404, "not_found"]);
    expect(sessao.registros).toEqual([]);
  });

  it.each(ROTAS.filter((r) => r[3] === null && r[0] === "GET"))("%s %s: nada da outra empresa aparece", async (metodo, caminho, rota) => {
    const texto = JSON.stringify((await chamar(rota, metodo, caminho)).dados);
    for (const id of [b.org, b.autor, ...Object.values(ids.b)]) expect(texto).not.toContain(id);
  });

  it("id que não é id responde como inexistente", async () => {
    expect((await chamar(rTarefa.GET, "GET", "tarefas/x", undefined, "x' or 1=1")).status).toBe(404);
  });
});

describe("configuração", () => {
  it("só administrador; com a empresa desligada continua atendendo, para ligar", async () => {
    expect((await chamar(rConfiguracao.GET, "GET", "configuracao")).status).toBe(403);
    expect((await chamar(rConfiguracao.PUT, "PUT", "configuracao", { ativa: false })).status).toBe(403);
    entrar(a, "admin");
    await ligar(a.org, false);
    expect((await chamar(rConfiguracao.GET, "GET", "configuracao")).dados).toMatchObject({ ativa: false });
    const r = await chamar(rConfiguracao.PUT, "PUT", "configuracao", { ativa: true, custo_por_mes_centavos: 500 });
    expect(r.dados).toMatchObject({ ativa: true, custo_por_mes_centavos: 500, uso: { execucoes_hoje: 0, custo_no_mes_microdolares: null } });
    expect(sessao.registros[0]).toMatchObject({ action: "trabalhadores.settings_updated", organizationId: a.org });
  });

  it("guarda as outras chaves da empresa, fecha os avisos do módulo ao desligar e não mexe na vizinha", async () => {
    entrar(a, "admin");
    await pool.query(`update public.organizations set settings = settings || '{"outra": {"x": 1}}' where id = $1`, [a.org]);
    const avisar = (org: string) => pool.query(
      `insert into public.agent_inbox_items (organization_id, kind, severity, ref_kind, ref_id, title)
       select $1, 'other', 'warn', tipo, gen_random_uuid(), 'Aviso fictício' from unnest(array['trabalhadores_proposta', 'trabalhadores_rotina', 'outro']) tipo`, [org]);
    await avisar(a.org);
    await avisar(b.org);
    const abertos = (org: string) => valor("select array_agg(ref_kind order by ref_kind) from public.agent_inbox_items where organization_id = $1 and status <> 'resolved'", [org]);
    await chamar(rConfiguracao.PUT, "PUT", "configuracao", { ativa: true });
    expect(await abertos(a.org)).toEqual(["outro", "trabalhadores_proposta", "trabalhadores_rotina"]);
    await chamar(rConfiguracao.PUT, "PUT", "configuracao", { ativa: false });
    expect(await valor("select settings -> 'outra' from public.organizations where id = $1", [a.org])).toEqual({ x: 1 });
    expect(await valor("select settings -> 'trabalhadores' -> 'ativa' from public.organizations where id = $1", [b.org])).toBe(true);
    // Desligada, a tela do aviso não existe: os do módulo fecham, só os desta empresa.
    expect(await abertos(a.org)).toEqual(["outro"]);
    expect(await abertos(b.org)).toEqual(["outro", "trabalhadores_proposta", "trabalhadores_rotina"]);
  });

  it("empresa suspensa: nem o administrador vê", async () => {
    entrar(a, "admin");
    await pool.query("update public.organizations set status = 'suspended' where id = $1", [a.org]);
    expect((await chamar(rConfiguracao.GET, "GET", "configuracao")).status).toBe(404);
  });
});

describe("tarefas", () => {
  it("repetir a criação com a mesma chave devolve a mesma tarefa; outro pedido com a chave é recusado", async () => {
    const chave = { "idempotency-key": randomUUID() };
    const primeira = await chamar(rTarefas.POST, "POST", "tarefas", novaTarefa, undefined, chave);
    const segunda = await chamar(rTarefas.POST, "POST", "tarefas", novaTarefa, undefined, chave);
    expect(primeira.status).toBe(201);
    expect(segunda.dados).toEqual(primeira.dados);
    expect(await valor("select count(*) from public.trabalhadores_tarefas where organization_id = $1", [a.org])).toBe(2);
    const outra = await chamar(rTarefas.POST, "POST", "tarefas", { ...novaTarefa, titulo: "Outro título" }, undefined, chave);
    expect([outra.status, outra.codigo]).toEqual([409, "idempotency_conflict"]);
    expect(sessao.registros.filter((r) => r.action === "trabalhadores.task_created")).toHaveLength(1);
  });

  it("vínculo de outra empresa e de contato pessoal têm a mesma recusa", async () => {
    const de_fora = await pessoa(b.org);
    const pessoal = await pessoa(a.org);
    await pool.query("update public.contacts set is_personal = true where id = $1", [pessoal.contato]);
    const com = (alvo_id: string) =>
      chamar(rTarefas.POST, "POST", "tarefas", { ...novaTarefa, vinculos: [{ tipo: "contato", alvo_id }] });
    const [r1, r2] = [await com(de_fora.contato), await com(pessoal.contato)];
    expect([r1.status, r1.codigo]).toEqual([422, "trabalhadores_alvo_fora"]);
    expect([r2.status, r2.codigo]).toEqual([r1.status, r1.codigo]);
    const normal = await pessoa(a.org);
    expect((await com(normal.contato)).status).toBe(201);
  });

  it("lista filtra, busca, conta e pagina sem repetir nem pular", async () => {
    for (let i = 0; i < 4; i += 1) await criar(a, { titulo: `Fila ${i} 100%` });
    const vistas = new Set<string>();
    let cursor: string | null | undefined;
    do {
      const r = await chamar(rTarefas.GET, "GET", `tarefas?limit=2&busca=100%25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      expect(r.status).toBe(200);
      for (const t of r.dados as Array<{ id: string }>) {
        expect(vistas.has(t.id)).toBe(false);
        vistas.add(t.id);
      }
      cursor = r.meta?.cursor;
    } while (cursor);
    expect(vistas.size).toBe(4);
    expect((await chamar(rTarefas.GET, "GET", "tarefas?filtro=minhas_decisoes")).dados).toEqual([]);
    expect((await chamar(rTarefas.GET, "GET", "tarefas?filtro=naoexiste")).status).toBe(422);
  });

  it("a contribuição, que a pessoa faz, está em Precisa de você no início enquanto não for encerrada", async () => {
    const id = await criarTarefaDeTrabalhador(bancoDoNucleo(pool), { orgId: a.org, autor: a.autor, origem: "pessoa", dados: { ...novaTarefa, tipo: "contribuir" } });
    const inicio = async () => ((await chamar(rInicio.GET, "GET", "inicio")).dados as { precisa_de_voce: unknown[] }).precisa_de_voce;
    expect(await inicio()).toContainEqual(expect.objectContaining({ tipo: "contribuicao", id, tarefa_id: id }));
    entrar(b);
    expect(await inicio()).not.toContainEqual(expect.objectContaining({ id }));
    entrar(a);
    await pool.query("delete from public.trabalhadores_tarefas where id = $1", [id]);
    expect(await inicio()).not.toContainEqual(expect.objectContaining({ id }));
  });

  it("pergunta aparece no início e no detalhe, e responder devolve a tarefa à fila", async () => {
    await pool.query("delete from public.trabalhadores_tarefas where organization_id = $1", [b.org]);
    const t = await reivindicarSempre();
    const pergunta = await perguntar(a, t);
    await valor("select public.fn_trabalhadores_encerrar($1, $2, null, null)", [t.execucao_id, t.posse_id]);
    expect(await tarefa(t.tarefa_id)).toBe("aguardando_resposta");
    const contagem = () => chamar(rContagem.GET, "GET", "tarefas/contagem").then((r) => r.dados);
    expect(await contagem()).toEqual({ total: 1 });
    entrar(b);
    expect(await contagem()).toEqual({ total: 0 });
    entrar(a);
    const inicio = (await chamar(rInicio.GET, "GET", "inicio")).dados as { precisa_de_voce: Array<{ id: string; tipo: string }> };
    expect(inicio.precisa_de_voce).toEqual([expect.objectContaining({ tipo: "pergunta", id: pergunta })]);
    const detalhe = (await chamar(rTarefa.GET, "GET", "tarefas/x", undefined, t.tarefa_id)).dados as { acoes_permitidas: string[] };
    expect(detalhe.acoes_permitidas).toContain("cancelar");
    const r = await chamar(rComentarios.POST, "POST", "x", { tipo: "resposta", texto: "Pode seguir", responde_a: pergunta }, t.tarefa_id);
    expect(r.status).toBe(201);
    expect(await tarefa(t.tarefa_id)).toBe("na_fila");
  });

  it("proposta a decidir conta em toda situação aberta, igual no menu, no Início, no filtro e em Aprovações", async () => {
    await pool.query("delete from public.trabalhadores_tarefas where organization_id = any($1)", [[a.org, b.org]]);
    const id = await criar(a, { titulo: "Com decisão" });
    const proposta = await propor(await reivindicarSempre());
    await criar(a, { titulo: "Sem decisão" });
    const visto = async () => {
      const lista = await chamar(rTarefas.GET, "GET", "tarefas?filtro=minhas_decisoes");
      const { precisa_de_voce } = (await chamar(rInicio.GET, "GET", "inicio")).dados as { precisa_de_voce: Array<{ id: string; tipo: string }> };
      return {
        menu: ((await chamar(rContagem.GET, "GET", "tarefas/contagem")).dados as { total: number }).total,
        filtro: (lista.dados as Array<{ id: string }>).map((x) => x.id),
        total: lista.meta?.total,
        inicio: precisa_de_voce.filter((p) => p.tipo === "proposta").map((p) => p.id),
        aprovacoes: ((await chamar(rPropostas.GET, "GET", "propostas")).dados as Array<{ id: string }>).map((p) => p.id),
      };
    };
    const uma = { menu: 1, filtro: [id], total: 1, inicio: [proposta], aprovacoes: [proposta] };
    const nenhuma = { menu: 0, filtro: [], total: 0, inicio: [], aprovacoes: [] };
    for (const situacao of SITUACOES_DA_TAREFA.filter((s) => !TAREFA_ENCERRADA.includes(s))) {
      await pool.query("update public.trabalhadores_tarefas set situacao = $2 where id = $1", [id, situacao]);
      expect([situacao, await visto()]).toEqual([situacao, uma]);
    }
    expect((await chamar(rTarefas.GET, "GET", "tarefas?filtro=minhas_decisoes&busca=sem")).dados).toEqual([]);
    entrar(b);
    expect(await visto()).toEqual(nenhuma);
    entrar(a);
    // Já decidida, ainda por aplicar: não espera decisão, mesmo com a tarefa em revisão.
    await pool.query("update public.trabalhadores_tarefas set situacao = 'em_revisao' where id = $1", [id]);
    await pool.query("update public.trabalhadores_propostas set situacao = 'aprovada' where id = $1", [proposta]);
    expect(await visto()).toEqual(nenhuma);
  });

  it.each(SITUACOES_DA_PROPOSTA)("proposta %s, com item em cada situação: a lista, os filtros, o menu, o Início e o detalhe dizem o mesmo", async (daProposta) => {
    await pool.query("delete from public.trabalhadores_tarefas where organization_id = any($1)", [[a.org, b.org]]);
    const id = await criar(a, { titulo: "Em revisão" });
    const proposta = await propor(await reivindicarSempre(), 2);
    const seguinte = await criar(a, { titulo: "Depois dela", depende_de: [id] });
    await pool.query("update public.trabalhadores_tarefas set situacao = 'em_revisao' where id = $1", [id]);
    await pool.query("update public.trabalhadores_propostas set situacao = $2 where id = $1", [proposta, daProposta]);
    type Resumo = { id: string; decisoes_pendentes: number; sem_confirmacao: number; aplicando: boolean };
    const filtrar = async (filtro: string) => ((await chamar(rTarefas.GET, "GET", `tarefas?filtro=${filtro}`)).dados as Resumo[]).map((x) => x.id);
    const decidir = daProposta === "em_revisao";
    const aplicando = daProposta === "aprovada" || daProposta === "aplicando";
    for (const doItem of SITUACOES_DO_ITEM) {
      await pool.query("update public.trabalhadores_itens set situacao = $2 where proposta_id = $1 and ordem = 1", [proposta, doItem]);
      const conferir = doItem === "incerto";
      const comigo = decidir || conferir;
      const pendencias = { decisoes_pendentes: decidir ? 1 : 0, sem_confirmacao: conferir ? 1 : 0, aplicando };
      const naLista = ((await chamar(rTarefas.GET, "GET", "tarefas")).dados as Resumo[]).find((x) => x.id === id);
      const ligada = (await chamar(rTarefa.GET, "GET", "tarefas/x", undefined, seguinte)).dados as { dependencias: Resumo[] };
      const detalhe = (await chamar(rTarefa.GET, "GET", "tarefas/x", undefined, id)).dados as Resumo & { propostas: Array<{ sem_confirmacao: number }> };
      const { precisa_de_voce } = (await chamar(rInicio.GET, "GET", "inicio")).dados as { precisa_de_voce: Array<{ id: string; tipo: string }> };
      expect(naLista, doItem).toMatchObject(pendencias);
      expect(ligada.dependencias, doItem).toEqual([{ id, titulo: "Em revisão", situacao: "em_revisao", ...pendencias }]);
      expect(detalhe, doItem).toMatchObject({ ...pendencias, propostas: [{ sem_confirmacao: conferir ? 1 : 0 }] });
      expect(
        {
          em_execucao: await filtrar("em_execucao"),
          minhas_decisoes: await filtrar("minhas_decisoes"),
          menu: ((await chamar(rContagem.GET, "GET", "tarefas/contagem")).dados as { total: number }).total,
          inicio: precisa_de_voce.map((p) => [p.tipo, p.id]),
        },
        doItem,
      ).toEqual({
        em_execucao: comigo ? [] : [id],
        minhas_decisoes: comigo ? [id] : [],
        menu: comigo ? 1 : 0,
        inicio: [...(decidir ? [["proposta", proposta]] : []), ...(conferir ? [["sem_confirmacao", proposta]] : [])],
      });
    }
    // Tarefa encerrada não espera ninguém.
    await pool.query("update public.trabalhadores_itens set situacao = 'incerto' where proposta_id = $1 and ordem = 1", [proposta]);
    await pool.query("update public.trabalhadores_tarefas set situacao = 'concluida' where id = $1", [id]);
    expect([await filtrar("em_execucao"), await filtrar("minhas_decisoes")]).toEqual([[], []]);
  });

  it("em toda situação, com e sem algo esperando a pessoa, o filtro mostra a tarefa só na coluna de mesmo nome", async () => {
    await pool.query("delete from public.trabalhadores_tarefas where organization_id = any($1)", [[a.org, b.org]]);
    const id = await criar(a, { titulo: "Uma tarefa" });
    const proposta = await propor(await reivindicarSempre(), 2);
    const COLUNA = { minhas_decisoes: "aguardando_resposta", em_execucao: "em_execucao", bloqueadas: "bloqueada", acompanhando: "acompanhando" } as const;
    const listar = async (filtro: string) => (await chamar(rTarefas.GET, "GET", `tarefas?filtro=${filtro}`)).dados as TarefaResumo[];
    for (const [daProposta, doItem] of [["em_revisao", "pendente"], ["aplicada_em_parte", "incerto"], ["aplicada", "aplicado"]]) {
      await pool.query("update public.trabalhadores_propostas set situacao = $2 where id = $1", [proposta, daProposta]);
      await pool.query("update public.trabalhadores_itens set situacao = $2 where proposta_id = $1 and ordem = 1", [proposta, doItem]);
      for (const situacao of SITUACOES_DA_TAREFA) {
        await pool.query("update public.trabalhadores_tarefas set situacao = $2 where id = $1", [id, situacao]);
        const coluna = colunaDe((await listar("todas")).find((x) => x.id === id)!);
        const mostram: string[] = [];
        for (const filtro of Object.keys(COLUNA)) if ((await listar(filtro)).some((x) => x.id === id)) mostram.push(filtro);
        // Só há resposta a dar com pergunta aberta: sem nenhuma, "Minhas decisões" não a conta.
        const esperado = situacao === "aguardando_resposta" && doItem === "aplicado" ? [] : Object.entries(COLUNA).filter(([, c]) => c === coluna).map(([f]) => f);
        expect(mostram, `${situacao}, proposta ${daProposta}, item ${doItem}`).toEqual(esperado);
      }
    }
  });

  it("minhas decisões pagina sem repetir nem pular", async () => {
    await pool.query("delete from public.trabalhadores_tarefas where organization_id = any($1)", [[a.org, b.org]]);
    const todas: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      todas.push(await criar(a, { titulo: `Decisão ${i}` }));
      await propor(await reivindicarSempre());
      await pool.query("update public.trabalhadores_execucoes set situacao = 'concluida', terminada_em = now() where tarefa_id = $1", [todas[i]]);
    }
    const vistas: string[] = [];
    let cursor: string | null | undefined;
    do {
      const r = await chamar(rTarefas.GET, "GET", `tarefas?filtro=minhas_decisoes&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      expect(r.meta?.total).toBe(cursor ? undefined : 3);
      vistas.push(...(r.dados as Array<{ id: string }>).map((x) => x.id));
      cursor = r.meta?.cursor;
    } while (cursor);
    expect(vistas).toEqual(todas.reverse());
  });

  it("eventos chegam do último visto em diante", async () => {
    const todos = (await chamar(rEventos.GET, "GET", "x", undefined, ids.a.tarefa)).dados as { eventos: Array<{ seq: number }>; ultimo_seq: number };
    expect(todos.eventos.length).toBeGreaterThan(0);
    const depois = todos.eventos.at(-1)!.seq;
    const nada = (await chamar(rEventos.GET, "GET", `x?depois=${depois}`, undefined, ids.a.tarefa)).dados as typeof todos;
    expect(nada.eventos).toEqual([]);
    await chamar(rAcoes.POST, "POST", "x", { acao: "pausar" }, ids.a.tarefa);
    const novos = (await chamar(rEventos.GET, "GET", `x?depois=${depois}`, undefined, ids.a.tarefa)).dados as typeof todos;
    expect(novos.eventos.length).toBeGreaterThan(0);
  });
});

describe("de onde a tarefa veio", () => {
  it("do relatório do dia: a origem sai do vínculo, e a pessoa ainda pode autorizar mudanças", async () => {
    const relatorio = (org: string) =>
      valor<string>(
        `insert into public.relatorios_operacao_diarios (organization_id, dia, fuso, gerado_por, conteudo)
         values ($1, '2030-01-15', 'America/Sao_Paulo', 'cron', '{}') returning id`,
        [org],
      );
    const pedir = (alvo_id: string, extra = {}) =>
      chamar(rTarefas.POST, "POST", "tarefas", { ...novaTarefa, de: "2030-01-15", ate: "2030-01-15", vinculos: [{ tipo: "relatorio_do_dia", alvo_id }], ...extra });
    const dele = await relatorio(a.org);
    const mandato = { operacoes: ["negocios.tarefa"], max_itens: 5, valido_ate: new Date(Date.now() + 86_400_000).toISOString() };
    const r = await pedir(dele, { mandato });
    expect(r.status, JSON.stringify(r)).toBe(201);
    const { id } = r.dados as { id: string };
    expect(await valor("select concat_ws('/', origem, origem_id) from public.trabalhadores_tarefas where id = $1", [id])).toBe(`relatorio_do_dia/${dele}`);
    expect((await chamar(rTarefa.GET, "GET", "x", undefined, id)).dados).toMatchObject({
      origem: "relatorio_do_dia", vinculos: [{ tipo: "relatorio_do_dia", alvo_id: dele, rotulo: "2030-01-15" }],
    });
    expect((await pedir(await relatorio(b.org))).codigo).toBe("trabalhadores_alvo_fora");
  });

  it("do assistente: só o servidor diz isso; o corpo do pedido não escolhe a origem", async () => {
    expect((await chamar(rTarefas.POST, "POST", "tarefas", { ...novaTarefa, origem: "assistente" })).status).toBe(422);
    const id = await criarTarefaDeTrabalhador(bancoDoNucleo(pool), {
      orgId: a.org, autor: a.autor, origem: "assistente", assistenteConversa: { conversa: "fictícia" }, dados: { ...novaTarefa, tipo: "investigar" },
    });
    expect((await chamar(rTarefa.GET, "GET", "x", undefined, id)).dados).toMatchObject({ origem: "assistente" });
  });

  it("do assistente: guarda a conversa de origem, e só quem pediu vê o caminho de volta e o resultado", async () => {
    const mandato = { operacoes: ["negocios.tarefa"], max_itens: 5, valido_ate: new Date(Date.now() + 86_400_000).toISOString() };
    const assistente = { id: CONVERSA, caminho: "/app/agenda" };
    const r = await chamar(rTarefas.POST, "POST", "tarefas", { ...novaTarefa, assistente, mandato });
    expect(r.status, JSON.stringify(r)).toBe(201);
    const { id } = r.dados as { id: string };
    const lista = async () => (await chamar(rAssistente.GET, "GET", "x", undefined, CONVERSA)).dados;
    const resultado = async () => ((await lista()) as { resultado: string | null }[])[0]!.resultado;
    expect(await resultado()).toBeNull();
    // Quem só entregou a análise não escreveu resumo final: vale o resumo da entrega.
    await pool.query(
      "insert into public.trabalhadores_entregas (organization_id, tarefa_id, tipo, titulo, resumo) values ($1, $2, 'analise', 'Análise fictícia', 'Resumo da análise')",
      [a.org, id],
    );
    expect(await resultado()).toBe("Resumo da análise");
    await pool.query("update public.trabalhadores_tarefas set resumo_final = 'Resultado fictício' where id = $1", [id]);
    const volta = async () => ((await chamar(rTarefa.GET, "GET", "x", undefined, id)).dados as { assistente: unknown }).assistente;
    expect(await volta()).toEqual(assistente);
    const pendencias = { decisoes_pendentes: 0, sem_confirmacao: 0, aplicando: false };
    expect(await lista()).toEqual([{ id, titulo: "Tarefa fictícia", situacao: expect.any(String), resultado: "Resultado fictício", ...pendencias }]);
    entrar({ ...a, autor: await membro(a.org, "manager") });
    expect([await volta(), await lista()]).toEqual([null, []]);
    entrar(b);
    expect(await lista()).toEqual([]);
    entrar(a);
    for (const caminho of ["https://fora.example", "//fora.example", "/app/../x", "/app?x=1"]) {
      expect((await chamar(rTarefas.POST, "POST", "tarefas", { ...novaTarefa, assistente: { ...assistente, caminho } })).status).toBe(422);
    }
    await pool.query("update public.trabalhadores_tarefas set titulo = '[redigido]', redigido_em = now(), assistente_conversa = null where id = $1", [id]);
    expect([await volta(), await lista()]).toEqual([null, [{ id, titulo: null, situacao: expect.any(String), resultado: null, ...pendencias }]]);
  });

  it("do achado: ele é lido na hora, some quando o texto é apagado e não vai para o token", async () => {
    await pool.query("delete from public.trabalhadores_tarefas where organization_id = $1", [b.org]);
    const t = await reivindicarSempre();
    const analise = await valor<string>(
      `insert into public.trabalhadores_relatorios (organization_id, execucao_id, periodo_inicio, periodo_fim, conversas_no_periodo, conversas_lidas)
       values ($1, $2, '2030-01-01', '2030-01-02', 0, 0) returning id`,
      [a.org, t.execucao_id],
    );
    const achado = await valor<string>(
      `insert into public.trabalhadores_achados (organization_id, relatorio_id, ordem, categoria, titulo, explicacao)
       values ($1, $2, 1, 'cliente_esperando', 'Título fictício', 'Explicação fictícia') returning id`,
      [a.org, analise],
    );
    const id = await criar(a, { origem: "achado", origem_id: achado });
    const visto = async (quem: { porToken: boolean }) =>
      (await detalheDaTarefa(bancoDoNucleo(pool), a.org, id, { papelDeAdmin: false, ...quem })).achado;
    expect(await visto({ porToken: false })).toEqual({ id: achado, analise_id: analise, titulo: "Título fictício", texto: "Explicação fictícia", situacao: "novo" });
    expect(await visto({ porToken: true })).toBeNull();
    await pool.query("update public.trabalhadores_achados set titulo = '[redigido]', explicacao = '[redigido]', redigido_em = now() where id = $1", [achado]);
    expect(await visto({ porToken: false })).toEqual({ id: achado, analise_id: analise, titulo: null, texto: null, situacao: "novo" });
    expect((await chamar(rTarefa.GET, "GET", "x", undefined, ids.a.tarefa)).dados).toMatchObject({ achado: null });
  });
});

describe("equipe", () => {
  it("revisão antiga é recusada; o arquivo não leva dado da empresa e entra pausado", async () => {
    expect((await chamar(rTrabalhador.PATCH, "PATCH", "x", { missao: "Nova missão", revisao: 1 }, a.trabalhador)).status).toBe(200);
    const antiga = await chamar(rTrabalhador.PATCH, "PATCH", "x", { missao: "Atrasada", revisao: 1 }, a.trabalhador);
    expect([antiga.status, antiga.codigo]).toEqual([409, "trabalhadores_revisao_mudou"]);

    const arq = (await chamar(rExportar.GET, "GET", "x", undefined, a.trabalhador)).dados;
    const texto = JSON.stringify(arq);
    for (const id of [a.org, a.autor, a.trabalhador]) expect(texto).not.toContain(id);
    const importado = await chamar(rImportar.POST, "POST", "x", arq);
    expect(importado.status).toBe(201);
    expect(
      await valor("select concat_ws('/', situacao, autonomia, conta_id) from public.trabalhadores_equipe where id = $1", [
        (importado.dados as { id: string }).id,
      ]),
    ).toMatch(/^paus\w+\/2$/);
  });

  it("login de outra pessoa não pode ser usado", async () => {
    const colega = await membro(a.org);
    const conta = await valor(
      `insert into public.trabalhadores_contas (organization_id, titular, programa, modalidade, situacao) values ($1, $2, 'claude_code', 'conta', 'conectada') returning id`,
      [a.org, colega],
    );
    const r = await chamar(rEquipe.POST, "POST", "equipe", {
      nome: "Dani", funcoes: ["analista"], programa: "claude_code", modalidade: "conta", conta_id: conta,
    });
    expect([r.status, r.codigo]).toEqual([403, "trabalhadores_conta_de_outra_pessoa"]);

    await pool.query("update public.trabalhadores_equipe set programa = 'claude_code', modalidade = 'conta', conta_id = $2 where id = $1", [a.trabalhador, conta]);
    const alheia = await chamar(rTarefas.POST, "POST", "tarefas", { ...novaTarefa, trabalhador_id: a.trabalhador });
    expect([alheia.status, alheia.codigo]).toEqual([403, "trabalhadores_conta_de_outra_pessoa"]);
    await pool.query("update public.trabalhadores_equipe set programa = 'simulado', modalidade = 'simulada', conta_id = null where id = $1", [a.trabalhador]);
    entrar({ ...a, autor: colega });
    expect((await chamar(rContas.DELETE, "DELETE", `contas?id=${String(conta)}`)).status).toBe(200);
  });

  it("com a conta de outra pessoa, o colega comenta, mas não faz a tarefa andar", async () => {
    const id = await criar(a);
    const titular = await membro(a.org);
    await pool.query(
      `insert into public.trabalhadores_contas (organization_id, titular, programa, modalidade, situacao) values ($1, $2, 'claude_code', 'conta', 'conectada')`,
      [a.org, titular],
    );
    await pool.query("update public.trabalhadores_equipe set programa = 'claude_code', modalidade = 'conta' where id = $1", [a.trabalhador]);
    await chamar(rAcoes.POST, "POST", "x", { acao: "pausar" }, id);
    const pedidos = [
      () => chamar(rComentarios.POST, "POST", "x", { tipo: "resposta", texto: "Pode seguir" }, id),
      () => chamar(rComentarios.POST, "POST", "x", { tipo: "pedido_de_ajuste", texto: "Refaça" }, id),
      () => chamar(rAcoes.POST, "POST", "x", { acao: "retomar" }, id),
    ];
    for (const pedir of pedidos) {
      const r = await pedir();
      expect([r.status, r.codigo]).toEqual([403, "trabalhadores_conta_de_outra_pessoa"]);
    }
    expect((await chamar(rComentarios.POST, "POST", "x", { texto: "Só um comentário" }, id)).status).toBe(201);
    expect(await tarefa(id)).toMatch(/^pausada/);
    await pool.query("update auth.users set raw_user_meta_data = '{\"full_name\": \"Otávio Lima\"}' where id = $1", [titular]);
    expect((await chamar(rAcoes.POST, "POST", "x", { acao: "retomar" }, id)).mensagem).toContain("usa a conta de Otávio Lima");
    expect((await chamar(rAcoes.POST, "POST", "x", { acao: "atribuir", trabalhador_id: a.trabalhador }, id)).mensagem).toContain("Otávio Lima");
    expect((await chamar(rTarefas.POST, "POST", "tarefas", { ...novaTarefa, trabalhador_id: a.trabalhador })).mensagem).toContain("Otávio Lima");
    entrar({ ...a, autor: titular });
    expect((await chamar(rAcoes.POST, "POST", "x", { acao: "retomar" }, id)).status).toBe(200);
    await pool.query("delete from public.trabalhadores_contas where organization_id = $1", [a.org]);
  });

  it("ligar o login do servidor pede o código de quem o fez; sem ele nada sobre o login aparece", async () => {
    const segredo = "segredo-ficticio-".repeat(3);
    const ENTRADA = "a1".repeat(16);
    Object.assign(env, { TRABALHADORES_SECRET: segredo });
    await pool.query(
      `insert into public.trabalhadores_executores (programa, modalidade, saudavel, visto_em, conta, conta_valida_ate, conta_sessao)
       values ('codex', 'conta', true, now(), 'conectada', now() + interval '9 days', $1)
       on conflict (programa, modalidade) do update set visto_em = now(), conta = 'conectada', conta_sessao = $1`,
      [ENTRADA],
    );
    const janela = Math.floor(Date.now() / 1_800_000);
    const codigoDe = (programa: "claude_code" | "codex", j: number, entrada = ENTRADA) => codigoDeLigar(segredo, programa, j, entrada);
    const ligarCom = (codigo?: string) => chamar(rContas.POST, "POST", "contas", { programa: "codex", modalidade: "conta", ciente: true, codigo });
    const noServidor = async () =>
      ((await chamar(rContas.GET, "GET", "contas")).dados as { executores: Array<{ programa: string; conta: unknown; conta_valida_ate: unknown }> }).executores.find((x) => x.programa === "codex");
    expect(await noServidor()).toMatchObject({ conta: null, conta_valida_ate: null });
    // Sem código, ou fora do formato, o pedido nem chega a contar como tentativa.
    for (const torto of [undefined, "", "curto"]) {
      const r = await ligarCom(torto);
      expect([r.status, r.codigo]).toEqual([422, "validation_error"]);
    }
    for (const errado of ["AAAAAAAAAA", codigoDe("claude_code", janela), codigoDe("codex", janela - 2), codigoDe("codex", janela, "b2".repeat(16))]) {
      const r = await ligarCom(errado);
      expect([r.status, r.codigo]).toEqual([422, "trabalhadores_codigo_invalido"]);
    }
    const certo = codigoDe("codex", janela);
    expect((await ligarCom(`${certo.slice(0, 5).toLowerCase()}-${certo.slice(5)}`)).status).toBe(201);
    expect(await noServidor()).toMatchObject({ conta: "conectada", conta_valida_ate: expect.any(String) as string });
    entrar(b);
    expect(await noServidor()).toMatchObject({ conta: null, conta_valida_ate: null });
    expect((await ligarCom(certo)).codigo).toBe("trabalhadores_conta_ja_ligada");
    // Quem insiste para de ser atendido, mesmo que acerte depois.
    for (let i = 0; i < 9; i += 1) await ligarCom("AAAAAAAAAA");
    expect((await ligarCom(certo)).status).toBe(429);
    // Só ele: a colega da mesma empresa segue sendo atendida, até a empresa toda insistir demais.
    const colega = async () => entrar({ ...b, autor: await membro(b.org) });
    await colega();
    expect((await ligarCom("AAAAAAAAAA")).codigo).toBe("trabalhadores_codigo_invalido");
    for (let pessoas = 0; pessoas < 4; pessoas += 1) {
      await colega();
      for (let i = 0; i < 10; i += 1) await ligarCom("AAAAAAAAAA");
    }
    await colega();
    expect((await ligarCom(certo)).status).toBe(429);
    entrar(a);
    expect((await ligarCom("AAAAAAAAAA")).codigo).toBe("trabalhadores_codigo_invalido");
    await pool.query("delete from public.trabalhadores_contas where programa = 'codex'");
  });

  it("quem não administra só desconecta a própria conta, na empresa dela", async () => {
    const criada = await chamar(rContas.POST, "POST", "contas", { programa: "simulado", modalidade: "simulada", ciente: true });
    const id = (criada.dados as { id: string }).id;
    entrar(b);
    expect((await chamar(rContas.DELETE, "DELETE", `contas?id=${id}`)).status).toBe(404);
    entrar({ ...a, autor: await membro(a.org) });
    expect((await chamar(rContas.DELETE, "DELETE", `contas?id=${id}`)).status).toBe(404);
    entrar(a, "agent");
    expect((await chamar(rContas.DELETE, "DELETE", `contas?id=${id}`)).status).toBe(403);
    entrar(a);
    expect((await chamar(rContas.DELETE, "DELETE", `contas?id=${id}`)).status).toBe(200);
  });
});

describe("rotinas", () => {
  it("a rotina que nasce de uma tarefa guarda de onde veio", async () => {
    const r = await chamar(rVirar.POST, "POST", "x", { gatilho }, ids.a.tarefa);
    expect(await valor("select tarefa_de_origem_id from public.trabalhadores_rotinas where id = $1", [(r.dados as { id: string }).id])).toBe(ids.a.tarefa);
    expect(await valor("select tarefa_de_origem_id from public.trabalhadores_rotinas where id = $1", [ids.a.rotina])).toBeNull();
  });

  it.each([
    ["negocio_parado", { dias: 10 }, 17],
    ["negocio_parado", {}, 7],
    ["orcamento_sem_resposta", { dias: 90 }, 90],
    ["orcamento_sem_resposta", { dias: 3 }, 7],
  ])("tarefa de 7 dias que vira rotina de %s com %j olha %i dias para trás", async (evento, parametros, dias) => {
    const r = await chamar(rVirar.POST, "POST", "x", { gatilho: { gatilho: "evento", evento, parametros } }, ids.a.tarefa);
    expect(r.status).toBe(201);
    const { id } = r.dados as { id: string };
    expect(await valor("select (parametros ->> 'olhar_dias')::int from public.trabalhadores_rotinas where id = $1", [id])).toBe(dias);
    await pool.query("delete from public.trabalhadores_rotinas where id = $1", [id]);
  });

  it("salvar por cima de uma rotina que mudou é recusado, e o texto apagado não volta", async () => {
    type Lida = { id: string; versao: string; titulo: string; pedido: string };
    const id = ids.a.rotina;
    const ler = async () => ((await chamar(rRotinas.GET, "GET", "rotinas")).dados as Lida[]).find((r) => r.id === id)!;
    const salvar = (corpo: Record<string, unknown>) => chamar(rRotina.PATCH, "PATCH", "x", corpo, id);
    expect((await salvar({ pedido: "Sem versão" })).status).toBe(422);
    const vista = await ler();
    expect((await salvar({ ativa: false })).status).toBe(200);
    // Pausar não muda o que se edita.
    expect((await salvar({ versao: vista.versao, pedido: "Texto da primeira pessoa" })).status).toBe(200);
    const tarde = await salvar({ versao: vista.versao, pedido: vista.pedido });
    expect([tarde.status, tarde.codigo]).toEqual([409, "trabalhadores_rotina_mudou"]);
    expect((await ler()).pedido).toBe("Texto da primeira pessoa");
    const antes = await ler();
    await pool.query("update public.trabalhadores_rotinas set titulo = '[redigido]', pedido = '[redigido]' where id = $1", [id]);
    expect((await salvar({ versao: antes.versao, titulo: antes.titulo, pedido: antes.pedido })).status).toBe(409);
    expect(await ler()).toMatchObject({ titulo: "[redigido]", pedido: "[redigido]" });
  });

  it.each([
    ["mudando o texto", { pedido: "Texto novo" }],
    ["mudando só os dias", { dias: 21 }],
  ])("dois salvamentos ao mesmo tempo, %s: um grava e o outro é recusado", async (_nome, mudanca) => {
    const id = ids.a.rotina;
    const { versao } = ((await chamar(rRotinas.GET, "GET", "rotinas")).dados as Array<{ id: string; versao: string }>).find((r) => r.id === id)!;
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("select 1 from public.trabalhadores_rotinas where id = $1 for update", [id]);
      const salvos = Promise.all([11, 12].map((max_alvos) => chamar(rRotina.PATCH, "PATCH", "x", { versao, max_alvos, ...mudanca }, id)));
      // Os dois já leram a rotina e esperam para gravar.
      await vi.waitFor(async () =>
        expect(await valor("select count(*)::int from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).toBe(2), { timeout: 10_000 });
      // Rodar e pausar no meio não contam como edição.
      await c.query("update public.trabalhadores_rotinas set falhas_seguidas = 1, situacao = 'pausada' where id = $1", [id]);
      await c.query("commit");
      const respostas = await salvos;
      expect(respostas.map((r) => String(r.codigo ?? r.status)).sort()).toEqual(["200", "trabalhadores_rotina_mudou"]);
      expect(await valor("select max_alvos from public.trabalhadores_rotinas where id = $1", [id])).toBe(respostas[0]!.status === 200 ? 11 : 12);
    } finally {
      c.release();
    }
  });

  it("canal e funil da rotina: guardados, mostrados, trocados e recusados quando não são da empresa", async () => {
    const [p, q, alheio] = [await pessoa(a.org), await pessoa(a.org), await pessoa(b.org)];
    const funil = (x: { negocio: string }) => valor<string>("select pipeline_id from public.crm_leads where id = $1", [x.negocio]);
    const criada = await chamar(rRotinas.POST, "POST", "rotinas", { ...novaRotina, canal_id: p.canal, pipeline_id: await funil(p) });
    expect(criada.status, JSON.stringify(criada)).toBe(201);
    const { id } = criada.dados as { id: string };
    const ler = async () => ((await chamar(rRotinas.GET, "GET", "rotinas")).dados as Array<{ id: string }>).find((r) => r.id === id);
    const salvar = (corpo: Record<string, unknown>) => chamar(rRotina.PATCH, "PATCH", "x", corpo, id);
    expect(await ler()).toMatchObject({ canal: { id: p.canal, nome: "Número sem nome" }, funil: { id: await funil(p), nome: "Funil" } });
    await pool.query("update public.conversations set last_message_at = now() - interval '2 hours' where organization_id = $1", [a.org]);
    const quantas = async () => (await simularRotina(db, a.org, id)).quantidade;
    expect(await quantas()).toBe(1);
    expect((await salvar({ canal_id: q.canal })).status).toBe(200);
    expect(await quantas()).toBe(0);
    expect((await salvar({ pipeline_id: null, canal_id: null })).status).toBe(200);
    expect(await ler()).toMatchObject({ canal: null, funil: null });
    expect(await quantas()).toBe(2);
    expect((await salvar({ canal_id: alheio.canal })).codigo).toBe("trabalhadores_recorte_inexistente");
    expect((await chamar(rRotinas.POST, "POST", "rotinas", { ...novaRotina, pipeline_id: await funil(alheio) })).codigo).toBe("trabalhadores_recorte_inexistente");
    expect((await chamar(rTarefas.POST, "POST", "tarefas", { ...novaTarefa, canal_id: alheio.canal })).status).toBe(422);
    await salvar({ canal_id: p.canal });
    await pool.query("delete from public.conversations where channel_session_id = $1", [p.canal]);
    await pool.query("delete from public.channel_sessions where id = $1", [p.canal]);
    expect(await ler()).toMatchObject({ canal: { id: p.canal, nome: null } });
    expect((await chamar(rSimular.POST, "POST", "x", undefined, id)).dados).toMatchObject({ dispararia: false, motivo: "limite_apagado" });
  });

  it("a simulação limitada a um canal não perde conversa para os outros, e diz quando há mais do que leu", async () => {
    const e = await abrirEmpresa();
    const [cheio, calmo] = [await pessoa(e.org), await pessoa(e.org)];
    await pool.query("update public.conversations set last_message_at = now() - interval '2 hours' where id = $1", [calmo.conversa]);
    await pool.query(
      `with novos as (
         insert into public.contacts (organization_id, display_name) select $1, 'Contato fictício' from generate_series(1, 5001) returning id
       )
       insert into public.conversations (organization_id, contact_id, channel_session_id, last_message_at)
       select $1, id, $2, now() - interval '1 hour' from novos`,
      [e.org, cheio.canal],
    );
    const simular = async (canal_id: string | null, pipeline_id: string | null = null) => {
      const id = await criarRotina(db, e.org, e.autor, criarRotinaSchema.parse({ ...novaRotina, canal_id, pipeline_id }));
      return simularRotina(db, e.org, id);
    };
    expect(await simular(calmo.canal)).toMatchObject({ quantidade: 1, cortada: false });
    expect(await simular(cheio.canal)).toMatchObject({ quantidade: 5000, cortada: true });
    const funil = await valor<string>("select pipeline_id from public.crm_leads where id = $1", [calmo.negocio]);
    expect(await simular(calmo.canal, funil)).toMatchObject({ quantidade: 1, cortada: false });
    expect(await simular(null, funil)).toMatchObject({ dispararia: true, quantidade: null, cortada: true });
  }, 90_000);

  it("a prévia dá cinco datas no fuso da empresa e a simulação não cria nada", async () => {
    const previa = (await chamar(rPrevia.POST, "POST", "x", gatilho)).dados as { proximas: string[] };
    expect(previa.proximas).toHaveLength(5);
    expect(new Set(previa.proximas.map((d) => new Date(d).getUTCHours()))).toEqual(new Set([11]));
    const contar = () => valor("select (select count(*) from public.trabalhadores_tarefas) + (select count(*) from public.trabalhadores_disparos)");
    const antes = await contar();
    expect((await chamar(rSimular.POST, "POST", "x", undefined, ids.a.rotina)).status).toBe(200);
    expect(await contar()).toBe(antes);
  });
});

describe("tarefa de contribuir", () => {
  it("abre sem trabalhador, e pedido de ajuste não vale", async () => {
    const id = await criar(a, { tipo: "contribuir", trabalhador_id: await contratar(a.org, { nome: "Bia", funcoes: ["contribuidor"] }) });
    expect((await chamar(rComentarios.POST, "POST", "x", { tipo: "pedido_de_ajuste", texto: "Refaça" }, id)).codigo).toBe("trabalhadores_comentario_invalido");
    expect((await chamar(rComentarios.POST, "POST", "x", { texto: "Só um comentário" }, id)).status).toBe(201);
    await pool.query("update public.trabalhadores_tarefas set trabalhador_id = null where id = $1", [id]);
    const lida = await chamar(rTarefa.GET, "GET", "x", undefined, id);
    expect(lida.status, JSON.stringify(lida)).toBe(200);
    expect(lida.dados).toMatchObject({ trabalhador: null, tipo: "contribuir" });
  });
});

describe("quanto a rotina olha para trás", () => {
  it.each([
    ["diaria", null, 3, 2, 1],
    ["diaria", null, 1, 2, 0],
    ["semanal", 1, 30, 20, 1],
    ["semanal", 1, 7, 20, 0],
  ])("%s com %s: %i dias, conversa de %i dias atrás conta %i", async (periodicidade, dia_semana, dias, atras, quantidade) => {
    const { conversa } = await pessoa(a.org);
    await pool.query("update public.conversations set last_message_at = now() - make_interval(days => $2) where id = $1", [conversa, atras]);
    const r = await chamar(rRotinas.POST, "POST", "rotinas", { ...novaRotina, dias, gatilho: { ...gatilho, periodicidade, dia_semana } });
    const simulada = await chamar(rSimular.POST, "POST", "x", undefined, (r.dados as { id: string }).id);
    expect(simulada.dados).toMatchObject({ dispararia: true, quantidade });
  });

  it("sem o dado gravado, a tela mostra o mesmo que o relógio usa", async () => {
    await pool.query("update public.trabalhadores_rotinas set parametros = '{}' where id = $1", [ids.a.rotina]);
    const lista = (await chamar(rRotinas.GET, "GET", "rotinas")).dados as Array<{ id: string; dias: number }>;
    expect(lista.find((r) => r.id === ids.a.rotina)!.dias).toBe(1);
  });
});

describe("relógio", () => {
  const rodar = (fora: string[] = []) => rodarRelogio(bancoDoNucleo(pool), fora, "req-ficticio");
  const criadas = (org: string) => valor("select count(*) from public.trabalhadores_tarefas where organization_id = $1 and origem = 'rotina'", [org]);

  it("rotina vencida cria uma tarefa só, e empresa parada fica de fora", async () => {
    await pool.query("update public.trabalhadores_rotinas set proxima_em = now() - interval '1 minute' where organization_id = any($1)", [[a.org, b.org]]);
    const primeira = await rodar([b.org]);
    expect(primeira.falharam).toEqual([]);
    await rodar([b.org]);
    expect([await criadas(a.org), await criadas(b.org)]).toEqual([1, 0]);
  });

  it("evento detectado dispara uma vez por acontecimento; empresa desligada não é olhada", async () => {
    const evento = { gatilho: "evento", evento: "negocio_parado", parametros: { dias: 5 } };
    for (const e of [a, b]) {
      entrar(e);
      expect((await chamar(rRotinas.POST, "POST", "rotinas", { ...novaRotina, gatilho: evento })).status).toBe(201);
    }
    const { negocio } = await pessoa(a.org);
    const detector = vi.fn(async (p: { orgId: string }) => [{ chave: `n-${p.orgId}`, vinculos: [{ tipo: "negocio" as TipoDeVinculo, alvo_id: negocio }], quantidade: 1 }]);
    const original = DETECTORES.negocio_parado;
    DETECTORES.negocio_parado = detector;
    try {
      await ligar(b.org, false);
      await rodar();
      await rodar();
    } finally {
      DETECTORES.negocio_parado = original;
    }
    expect(new Set(detector.mock.calls.map(([p]) => p.orgId))).toEqual(new Set([a.org]));
    expect([await criadas(a.org), await criadas(b.org)]).toEqual([1, 0]);
  });
});

describe("token de integração", () => {
  async function token(e: Empresa, scopes: string[]): Promise<Record<string, string>> {
    const texto = `dsk_teste_${randomUUID().replaceAll("-", "")}`;
    await pool.query(
      `insert into public.api_tokens (organization_id, created_by, name, prefix, token_hash, scopes) values ($1, $2, 'Integração fictícia', $3, $4, $5)`,
      [e.org, e.autor, texto.slice(0, 18), createHash("sha256").update(texto).digest(), JSON.stringify(scopes)],
    );
    return { authorization: `Bearer ${texto}` };
  }
  const ESCOPOS = ["trabalhadores:missoes", "role:manager"];

  beforeEach(() => entrar(a, "viewer"));

  it("cria e acompanha tarefa, sem ganhar decisão, ação nem nome de cliente", async () => {
    const { contato } = await pessoa(a.org);
    const h = await token(a, ESCOPOS);
    const r = await chamar(rTarefas.POST, "POST", "tarefas", { ...novaTarefa, vinculos: [{ tipo: "contato", alvo_id: contato }] }, undefined, h);
    expect(r.status, JSON.stringify(r)).toBe(201);
    const id = (r.dados as { id: string }).id;
    expect(await valor("select concat_ws('/', origem, organization_id) from public.trabalhadores_tarefas where id = $1", [id])).toBe(`api/${a.org}`);
    const visto = await chamar(rTarefa.GET, "GET", "x", undefined, id, h);
    expect(visto.status).toBe(200);
    expect(visto.dados).toMatchObject({ acoes_permitidas: [] });
    expect(JSON.stringify(visto.dados)).not.toContain("Contato fictício");
    expect((await chamar(rEventos.GET, "GET", "x", undefined, id, h)).status).toBe(200);
    expect(sessao.registros.at(-1)).toMatchObject({ action: "trabalhadores.task_created", actorUserId: null });
  });

  it("tarefa ligada a contato pessoal não existe para o token", async () => {
    const { contato } = await pessoa(a.org);
    const h = await token(a, ESCOPOS);
    const r = await chamar(rTarefas.POST, "POST", "tarefas", { ...novaTarefa, vinculos: [{ tipo: "contato", alvo_id: contato }] }, undefined, h);
    const { id } = r.dados as { id: string };
    await pool.query("update public.contacts set is_personal = true, personal_owner_user_id = $2 where id = $1", [contato, a.autor]);
    expect((await chamar(rTarefa.GET, "GET", "x", undefined, id, h)).status).toBe(404);
    expect((await chamar(rEventos.GET, "GET", "x", undefined, id, h)).status).toBe(404);
  });

  it("não autoriza mudança de antemão nem decide proposta que vê", async () => {
    const h = await token(a, ESCOPOS);
    const mandato = { operacoes: ["negocios.tarefa"], max_itens: 5, valido_ate: new Date(Date.now() + 86_400_000).toISOString() };
    const r = await chamar(rTarefas.POST, "POST", "tarefas", { ...novaTarefa, mandato }, undefined, h);
    expect([r.status, r.codigo]).toEqual([403, "trabalhadores_mandato_so_da_pessoa"]);
    await pool.query("delete from public.trabalhadores_tarefas where organization_id = $1", [b.org]);
    const t = await reivindicarSempre();
    await propor(t);
    await entregar(t);
    const visto = (await chamar(rTarefa.GET, "GET", "x", undefined, t.tarefa_id, h)).dados;
    expect(JSON.stringify(visto)).not.toContain('"posso_decidir":true');
  });

  it("sem o escopo próprio, com papel baixo ou de outra empresa não passa", async () => {
    expect((await chamar(rTarefas.POST, "POST", "tarefas", novaTarefa, undefined, await token(a, ["mcp:write", "role:admin"]))).status).toBe(403);
    expect((await chamar(rTarefas.POST, "POST", "tarefas", novaTarefa, undefined, await token(a, ["trabalhadores:missoes", "role:agent"]))).status).toBe(403);
    expect((await chamar(rTarefa.GET, "GET", "x", undefined, ids.a.tarefa, await token(b, ESCOPOS))).status).toBe(404);
  });

  it("vale o que vale hoje quem o emitiu", async () => {
    const h = await token(a, ESCOPOS);
    await pool.query("update public.user_organizations set role = 'agent' where organization_id = $1 and user_id = $2", [a.org, a.autor]);
    expect((await chamar(rTarefas.POST, "POST", "tarefas", novaTarefa, undefined, h)).status).toBe(403);
  });

  it.each(ROTAS.filter(([metodo, caminho]) => !["POST tarefas", "GET tarefas/[id]", "GET tarefas/[id]/eventos"].includes(`${metodo} ${caminho}`)))(
    "%s %s: o token não abre",
    async (metodo, caminho, rota, alvo, corpo) => {
      const h = await token(a, [...ESCOPOS, "role:admin", "mcp:write"]);
      expect((await chamar(rota, metodo, caminho, corpo, alvo ? ids.a[alvo] : undefined, h)).status).toBe(403);
    },
  );
});
