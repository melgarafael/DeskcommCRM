import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("@/lib/impersonate/support", async (original) => ({
  ...(await original<typeof import("@/lib/impersonate/support")>()),
  requireSupportWrite: async () => null,
}));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: { id: sessao.autor, idioma: "pt-BR" }, org: { orgId: sessao.org, role: sessao.papel } }),
}));
vi.mock("@/lib/audit", () => ({ audit: async (registro: Record<string, unknown>) => void sessao.registros.push(registro) }));

import * as rContas from "@/app/api/v1/trabalhadores/contas/route";
import * as rEncerrar from "@/app/api/v1/trabalhadores/executor/encerrar/route";
import * as rEstado from "@/app/api/v1/trabalhadores/executor/estado/route";
import * as rReivindicar from "@/app/api/v1/trabalhadores/executor/reivindicar/route";
import { env } from "@/lib/env";
import { esquecerMemoDosModulos } from "@/lib/instalacao/modulos";
import { codigoDeLigar } from "@/lib/trabalhadores/contas-codigo";
import type { Programa, TrabalhoDoExecutor } from "@/lib/trabalhadores/contratos";
import { PASSOS, rodarRelogio } from "@/lib/trabalhadores/relogio";
import type { ContasEExecutor } from "@/lib/trabalhadores/respostas";
import { detalheDaTarefa, montarResumos, type LinhaDeTarefa } from "@/lib/trabalhadores/tarefas";

import { bancoDoNucleo, pedido } from "../support/trabalhadores-nucleo";
import {
  abrirEmpresa, contratar, criar, entregar, execucoes, instalar, linhas, membro, mudar, pool, sinal, tarefa, valor, type Empresa, type Trabalho,
} from "./trabalhadores-apoio";

/** MÓDULO `trabalhadores`: a conta só trabalha para quem a ligou, e só na entrada que a pessoa confirmou. Só dados fictícios. */
const SEGREDO = "segredo-ficticio-".repeat(3);
const EXECUTOR = { authorization: `Bearer ${SEGREDO}`, "x-trabalhadores-protocolo": "1" };

async function ler(r: Response) {
  const lido = (await r.json()) as { data?: unknown; error?: { code: string } };
  return { status: r.status, dados: lido.data, codigo: lido.error?.code };
}
/** Uma pessoa entra na conta, no servidor. `identidade` nula: o programa não diz quem é. */
async function entrarNoServidor(programa: Programa, identidade: string | null = null, marca: string | null = randomUUID().replaceAll("-", "")) {
  const r = await ler(
    await rEstado.POST(
      pedido("POST", "executor/estado", {
        programa, modalidade: "conta", versao_do_programa: "1", versao_do_executor: "1", saudavel: true, conta: "conectada",
        conta_valida_ate: null, conta_resumo: identidade, conta_sessao: marca,
      }, EXECUTOR),
    ),
  );
  expect(r.status).toBe(200);
  return marca!;
}
const pegar = async (programa: Programa): Promise<TrabalhoDoExecutor | null> =>
  ((await ler(await rReivindicar.POST(pedido("POST", "executor/reivindicar", { programa, modalidade: "conta" }, EXECUTOR)))).dados as { trabalho: TrabalhoDoExecutor | null }).trabalho;

const como = (e: Pick<Empresa, "org" | "autor">, papel = "manager") => Object.assign(sessao, { org: e.org, autor: e.autor, papel });
async function ligar(e: Pick<Empresa, "org" | "autor">, programa: Programa, marca: string) {
  como(e);
  const codigo = codigoDeLigar(SEGREDO, programa, Math.floor(Date.now() / 1_800_000), marca);
  return ler(await rContas.POST(pedido("POST", "contas", { programa, modalidade: "conta", codigo, ciente: true })));
}
const contas = async () => (await ler(await rContas.GET())).dados as ContasEExecutor;
const situacao = (e: Pick<Empresa, "org" | "autor">) =>
  valor<string>("select situacao from public.trabalhadores_contas where organization_id = $1 and titular = $2 and modalidade = 'conta'", [e.org, e.autor]);
const saidas = () =>
  sessao.registros.filter((r) => r.action === "trabalhadores.account_disconnected").map((r) => [r.organizationId, r.actorUserId ?? null, r.metadata]);
const perderAcesso = (e: Pick<Empresa, "org" | "autor">) =>
  pool.query("update public.user_organizations set revoked_at = now() where organization_id = $1 and user_id = $2", [e.org, e.autor]);
const relogio = () => rodarRelogio(bancoDoNucleo(pool), [], "pedido-ficticio", PASSOS.filter((p) => p.nome === "contas"));

beforeAll(async () => {
  await instalar();
  Object.assign(env, { TRABALHADORES_SECRET: SEGREDO });
});
afterAll(() => pool.end());
beforeEach(async () => {
  esquecerMemoDosModulos();
  await pool.query("delete from public.trabalhadores_equipe");
  await pool.query("delete from public.trabalhadores_contas");
  await pool.query("delete from public.trabalhadores_executores");
  sessao.registros = [];
});

describe.each(["claude_code", "codex"] as const)("a conta do %s", (programa) => {
  /** `ana` ligou a conta dela; `bruno` também é gestor. O trabalhador está preso à conta de Ana. */
  async function ligada(identidade: string | null = null) {
    const ana = await abrirEmpresa("America/Sao_Paulo", { programa, modalidade: "conta" });
    const bruno = { ...ana, autor: await membro(ana.org) };
    const marca = await entrarNoServidor(programa, identidade);
    const r = await ligar(ana, programa, marca);
    expect(r.status).toBe(201);
    const conta = (r.dados as { id: string }).id;
    await pool.query("update public.trabalhadores_equipe set conta_id = $2 where id = $1", [ana.trabalhador, conta]);
    return { ana, bruno, marca, conta };
  }

  it("a mesma pessoa entra de novo: nada roda até o código novo, e o antigo não serve", async () => {
    const { ana, marca } = await ligada();
    const id = await criar(ana);
    const nova = await entrarNoServidor(programa);
    expect(await situacao(ana)).toBe("vencida");
    expect(await pegar(programa)).toBeNull();
    expect((await ligar(ana, programa, marca)).codigo).toBe("trabalhadores_codigo_invalido");
    expect((await ligar(ana, programa, nova)).status).toBe(201);
    expect((await pegar(programa))?.programa).toBe(programa);
    expect(await tarefa(id)).toBe("em_execucao");
  });

  it("entra no servidor uma conta que diz ser outra: a ligação espera o código, sem se desfazer", async () => {
    const { ana, bruno, conta } = await ligada("a".repeat(20));
    await criar(ana);
    const nova = await entrarNoServidor(programa, "b".repeat(20));
    expect(await situacao(ana)).toBe("vencida");
    expect(await pegar(programa)).toBeNull();
    // O trabalhador escolhido na conta de outra pessoa também para com esta.
    await pool.query("insert into public.trabalhadores_equipe (organization_id, nome, funcoes, programa, modalidade, autonomia) values ($1, 'Bia', '{analista}', $2, 'conta', 2)", [ana.org, programa]);
    expect((await ligar(bruno, programa, nova)).status).toBe(201);
    como(bruno);
    expect((await contas()).contas).toMatchObject([{ minha: true, trabalhadores: 2 }]);
    expect((await contas()).contas[0]!.id).not.toBe(conta);
    como(await abrirEmpresa());
    expect((await contas()).executores.find((x) => x.programa === programa)).toMatchObject({ conta: null });
  });

  it("desconectada bem quando a execução começava: o sinal manda parar", async () => {
    const { ana, conta } = await ligada();
    const id = await criar(ana);
    const t = (await pegar(programa)) as unknown as Trabalho;
    await pool.query("update public.trabalhadores_contas set situacao = 'desconectada' where id = $1", [conta]);
    expect(await sinal(t)).toBe("pare");
    expect(await execucoes(id)).toEqual(["parando/cancelada_pela_pessoa"]);
  });

  it("o login muda com tarefa na fila: ela não começa, nem que a ligação ainda pareça conectada", async () => {
    const { ana, bruno, marca, conta } = await ligada("a".repeat(20));
    const dela = await criar(ana);
    const nova = await entrarNoServidor(programa); // o programa não diz que quem entrou é Bruno
    await pool.query("update public.trabalhadores_contas set situacao = 'conectada' where id = $1", [conta]);
    expect(await pegar(programa)).toBeNull();
    // O aviso seguinte repete a mesma entrada: continua esperando o código.
    await entrarNoServidor(programa, null, nova);
    expect(await situacao(ana)).toBe("vencida");
    como(ana);
    expect((await contas()).executores.find((x) => x.programa === programa)).toMatchObject({ conta: "vencida", conta_valida_ate: null });

    expect((await ligar(bruno, programa, nova)).status).toBe(201);
    expect([await situacao(ana), await situacao(bruno)]).toEqual(["desconectada", "conectada"]);
    expect(saidas()).toEqual([[ana.org, null, { programa, modalidade: "conta", titular: ana.autor, motivo: "outra_entrada" }]]);
    const dele = await criar(bruno);
    expect((await pegar(programa))?.conta_resumo).toBeNull();
    expect([await tarefa(dele), await tarefa(dela)]).toEqual(["em_execucao", "na_fila/conta_de_outra_pessoa"]);
    expect((await ligar(ana, programa, marca)).codigo).toBe("trabalhadores_codigo_invalido");
  });

  it("titular que perde o acesso perde a ligação; o colega usa a conta dele, nunca a que ficou no servidor", async () => {
    const { ana, bruno, marca } = await ligada();
    const id = await criar(ana);
    expect(await pegar(programa)).not.toBeNull();
    expect((await relogio()).feitos).toEqual({ contas: 0 });
    await perderAcesso(ana);
    expect((await relogio()).feitos).toEqual({ contas: 1 });
    expect([await situacao(ana), await execucoes(id)]).toEqual(["desconectada", ["parando/autor_sem_acesso"]]);
    expect(saidas()).toEqual([[ana.org, null, { programa, modalidade: "conta", titular: ana.autor, motivo: "perdeu_o_acesso" }]]);
    expect((await ligar(bruno, programa, marca)).codigo).toBe("trabalhadores_conta_ja_ligada");
    expect((await ligar(bruno, programa, await entrarNoServidor(programa))).status).toBe(201);
  });

  it("o colega entra com a conta dele antes de o relógio passar: a ligação de quem saiu não atrapalha", async () => {
    const { ana, bruno } = await ligada("a".repeat(20));
    await perderAcesso(ana);
    // A conta da firma: é a mesma de antes, numa entrada nova.
    expect((await ligar(bruno, programa, await entrarNoServidor(programa, "a".repeat(20)))).status).toBe(201);
    await criar(bruno);
    expect((await pegar(programa))?.conta_resumo).toBe("a".repeat(20));
  });

  it("excluir a pessoa não libera a conta que ela deixou no servidor", async () => {
    const { ana, bruno, marca } = await ligada();
    await pool.query("delete from auth.users where id = $1", [ana.autor]);
    expect(await situacao(ana)).toBeUndefined();
    expect((await ligar(bruno, programa, marca)).codigo).toBe("trabalhadores_conta_ja_ligada");
  });

  it("quem administra desconecta a conta do colega, com registro; gerente não, e ninguém a liga em seu nome", async () => {
    const { ana, bruno, marca, conta } = await ligada();
    const id = await criar(ana);
    await pegar(programa);
    const tirar = async () => ler(await rContas.DELETE(pedido("DELETE", `contas?id=${conta}`)));
    como(bruno);
    expect((await contas()).contas[0]).toMatchObject({ minha: false, posso_desconectar: false });
    expect((await tirar()).status).toBe(404);
    como(await abrirEmpresa(), "admin");
    expect((await tirar()).status).toBe(404);
    como(bruno, "admin");
    const vista = (await contas()).contas[0]!;
    expect(vista).toMatchObject({ minha: false, posso_desconectar: true, trabalhadores: 1 });
    expect(JSON.stringify(vista)).not.toContain(marca);
    expect((await tirar()).status).toBe(200);
    expect([await situacao(ana), await execucoes(id)]).toEqual(["desconectada", ["parando/cancelada_pela_pessoa"]]);
    expect(saidas()).toEqual([[ana.org, bruno.autor, { programa, modalidade: "conta", titular: ana.autor, de_colega: true }]]);
    expect((await ligar(bruno, programa, marca)).codigo).toBe("trabalhadores_conta_ja_ligada");
    expect((await ligar(ana, programa, marca)).status).toBe(201);
  });

  it("o servidor não diz qual é a entrada: na dúvida, para", async () => {
    const { ana, marca } = await ligada();
    await criar(ana);
    await entrarNoServidor(programa, null, null);
    expect(await situacao(ana)).toBe("vencida");
    expect(await pegar(programa)).toBeNull();
    // Era só falta de notícia da mesma entrada.
    await entrarNoServidor(programa, null, marca);
    expect(await pegar(programa)).not.toBeNull();
  });

  it("quem já tinha ligação antes da marca confirma com o código, e só essa pessoa", async () => {
    const { ana, bruno } = await ligada();
    await pool.query("update public.trabalhadores_contas set sessao = null");
    await pool.query("update public.trabalhadores_executores set conta_sessao = null, conta_dono = null");
    await criar(ana);
    expect(await pegar(programa)).toBeNull();
    const marca = await entrarNoServidor(programa);
    expect([await situacao(ana), await pegar(programa)]).toEqual(["vencida", null]);
    expect((await ligar(bruno, programa, marca)).codigo).toBe("trabalhadores_conta_ja_ligada");
    expect((await ligar(ana, programa, marca)).status).toBe(201);
    expect(await pegar(programa)).not.toBeNull();
  });

  it("quem pediu perde o acesso com a execução em andamento: o sinal manda parar, com o motivo", async () => {
    const { ana } = await ligada();
    const id = await criar(ana);
    const t = (await pegar(programa)) as unknown as Trabalho;
    expect(await sinal(t)).toBe("continue");
    await perderAcesso(ana);
    expect(await sinal(t)).toBe("pare");
    expect(await execucoes(id)).toEqual(["parando/autor_sem_acesso"]);
  });
});

/** A conta ligada pelas rotas, e o que o executor diz ao encerrar. */
async function comConta(programa: Programa = "claude_code") {
  const e = await abrirEmpresa("America/Sao_Paulo", { programa, modalidade: "conta" });
  const marca = await entrarNoServidor(programa);
  const conta = ((await ligar(e, programa, marca)).dados as { id: string }).id;
  return { e, marca, conta };
}
const fechar = async (t: { execucao_id: string; posse_id: string }, motivo: string | null, limite_ate?: string) => {
  const r = await ler(await rEncerrar.POST(pedido("POST", "executor/encerrar", { execucao_id: t.execucao_id, posse_id: t.posse_id, motivo, limite_ate }, EXECUTOR)));
  expect(r.status).toBe(200);
  return (r.dados as { situacao: string }).situacao;
};
const daqui = (horas: number) => new Date(Date.now() + horas * 3_600_000).toISOString();
/** A hora chegou. */
const voltou = (conta: string) => pool.query("update public.trabalhadores_contas set limite_ate = now() - interval '1 second' where id = $1", [conta]);

describe("a conta chegou ao limite", () => {
  const limite = (conta: string) => valor<Date | null>("select limite_ate from public.trabalhadores_contas where id = $1", [conta]);

  it("com a hora de volta, a tarefa espera, a tela diz até quando, e ela continua sozinha", async () => {
    const { e, conta } = await comConta();
    const id = await criar(e);
    const volta = daqui(2);
    const t = (await pegar("claude_code"))!;
    await pool.query("update public.trabalhadores_execucoes set ponto = '{\"passo\": 3}' where id = $1", [t.execucao_id]);
    expect(await fechar(t, "limite_do_plano", volta)).toBe("falhou");
    expect([await tarefa(id), await execucoes(id)]).toEqual(["na_fila", ["falhou/limite_do_plano", "na_fila"]]);
    // O servidor reiniciou e se diz conectado: a hora continua valendo.
    expect(await pegar("claude_code")).toBeNull();
    const linha = await linhas<LinhaDeTarefa>("select * from public.trabalhadores_tarefas where id = $1", [id]);
    const [resumo] = await montarResumos(bancoDoNucleo(pool), e.org, linha);
    expect(resumo!.falta).toBe("limite_da_conta");
    expect(new Date(resumo!.falta_ate!).toISOString()).toBe(volta);

    await voltou(conta);
    expect((await montarResumos(bancoDoNucleo(pool), e.org, linha))[0]).toMatchObject({ falta: null, falta_ate: null });
    const de_novo = (await pegar("claude_code"))!;
    expect([de_novo.tentativa, de_novo.ponto]).toEqual([2, { passo: 3 }]);
    await entregar({ ...de_novo, organization_id: e.org, tarefa_id: id } as unknown as Trabalho);
    expect([await fechar(de_novo, null), await tarefa(id)]).toEqual(["concluida", "concluida"]);
  });

  it("a tarefa que espera não mostra falha nem código para o suporte, mesmo depois de uma que falhou", async () => {
    const { e } = await comConta();
    const id = await criar(e);
    const acabar = async (motivo: string, limite_ate?: string) => {
      const { execucao_id, posse_id } = (await pegar("claude_code"))!;
      const corpo = { execucao_id, posse_id, motivo, limite_ate, causa: "fechou_sozinho", numero: 137 };
      expect((await ler(await rEncerrar.POST(pedido("POST", "executor/encerrar", corpo, EXECUTOR)))).status).toBe(200);
      const d = await detalheDaTarefa(bancoDoNucleo(pool), e.org, id, { papelDeAdmin: true, porToken: false });
      return [d.situacao, d.motivo, d.falta, d.execucoes.map((x) => x.causa?.codigo ?? null)];
    };
    // Controle: a causa aparece quando o motivo gravado é o genérico.
    expect(await acabar("erro_do_programa")).toEqual(["falhou", "erro_do_programa", null, ["fechou_sozinho"]]);
    await mudar(e, id, "retomar");
    expect(await acabar("limite_do_plano", daqui(2))).toEqual(["na_fila", null, "limite_da_conta", ["fechou_sozinho", null, null]]);
  });

  it("a hora só aparece para quem ligou a conta: a tarefa do colega não roda nela quando o limite volta", async () => {
    const { e, conta } = await comConta();
    const dela = await criar(e);
    await fechar((await pegar("claude_code"))!, "limite_do_plano", daqui(1));
    const colega = await membro(e.org);
    // Quem responde é o autor da execução: a tarefa dela, tentada de novo pelo colega, é dele.
    const dele = await criar(e);
    await pool.query("update public.trabalhadores_execucoes set autor = $2 where tarefa_id = $1", [dele, colega]);
    const ids = [dela, dele];
    const resumos = await montarResumos(bancoDoNucleo(pool), e.org, await linhas<LinhaDeTarefa>("select * from public.trabalhadores_tarefas where id = any($1)", [ids]));
    expect(ids.map((id) => resumos.find((r) => r.id === id)!).map((r) => [r.falta, r.falta_ate !== null])).toEqual([
      ["limite_da_conta", true], ["limite_da_conta", false],
    ]);
    await voltou(conta);
    await pegar("claude_code");
    await pegar("claude_code");
    expect([await tarefa(dela), await tarefa(dele)]).toEqual(["em_execucao", "na_fila/conta_de_outra_pessoa"]);
  });

  it("sem hora, no passado ou longe demais, encerra como antes", async () => {
    const { e, conta } = await comConta();
    for (const hora of [undefined, daqui(-1), daqui(24 * 6 + 1), "9999-12-31T00:00:00Z"]) {
      const id = await criar(e);
      await fechar((await pegar("claude_code"))!, "limite_do_plano", hora);
      expect([await tarefa(id), await limite(conta)]).toEqual(["falhou/limite_do_plano", null]);
    }
  });

  it("três esperas, e a quarta recusa encerra; quando a pessoa manda tentar, valem outras três", async () => {
    const { e, conta } = await comConta();
    const id = await criar(e);
    const recusar = async () => {
      await voltou(conta);
      await fechar((await pegar("claude_code"))!, "limite_do_plano", daqui(1));
      return tarefa(id);
    };
    expect([await recusar(), await recusar(), await recusar(), await recusar()]).toEqual(["na_fila", "na_fila", "na_fila", "falhou/limite_do_plano"]);
    await mudar(e, id, "retomar");
    expect(await recusar()).toBe("na_fila");
    expect(await execucoes(id)).toHaveLength(6);
  });

  it("uma recusa segura todas as tarefas da conta, mesmo com vários pedidos ao mesmo tempo; cancelar funciona na espera", async () => {
    const { e, conta } = await comConta();
    const [uma, outra] = [await criar(e), await criar(e, { trabalhador_id: await contratar(e.org, { programa: "claude_code", modalidade: "conta" }) })];
    const t = (await pegar("claude_code"))!;
    await fechar(t, "limite_do_plano", daqui(1));
    expect(await Promise.all([1, 2, 3, 4].map(() => pegar("claude_code")))).toEqual([null, null, null, null]);
    expect([await tarefa(uma), await tarefa(outra)]).toEqual(["na_fila", "na_fila"]);
    await mudar(e, uma, "cancelar");
    await voltou(conta);
    const seguinte = (await Promise.all([pegar("claude_code"), pegar("claude_code")])).filter(Boolean);
    expect(seguinte).toHaveLength(1);
    expect([await tarefa(uma), await tarefa(outra)]).toEqual(["cancelada/cancelada_pela_pessoa", "em_execucao"]);
  });

  it("não segura outra conta nem a chave, só a posse atual marca a hora, e conectar de novo a apaga", async () => {
    const { e, marca, conta } = await comConta();
    await criar(e);
    const t = (await pegar("claude_code"))!;
    expect(await fechar({ ...t, posse_id: randomUUID() }, "limite_do_plano", daqui(1))).toBe("posse_perdida");
    expect(await limite(conta)).toBeNull();
    await fechar(t, "limite_do_plano", daqui(1));
    // Repetir o encerramento não empurra a hora.
    const antes = await limite(conta);
    await fechar(t, "limite_do_plano", daqui(5));
    expect(await limite(conta)).toEqual(antes);
    const de_fora = await comConta("codex");
    const livre = await criar(de_fora.e);
    expect(await pegar("codex")).not.toBeNull();
    expect(await tarefa(livre)).toBe("em_execucao");
    expect((await ligar(e, "claude_code", marca)).status).toBe(201);
    expect(await limite(conta)).toBeNull();
  });
});

describe("rotina com o login vencido", () => {
  const rotina = (e: Empresa, colunas: Record<string, unknown> = {}) => {
    const linha: Record<string, unknown> = {
      organization_id: e.org, trabalhador_id: e.trabalhador, titulo: "Rotina fictícia", pedido: "Leia o dia fictício", criada_por: e.autor,
      periodicidade: "diaria", hora: "08:00", fuso: "America/Sao_Paulo", ...colunas,
    };
    const nomes = Object.keys(linha);
    return valor<string>(`insert into public.trabalhadores_rotinas (${nomes.join(", ")}) values (${nomes.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, Object.values(linha));
  };
  let minutos = 30;
  const bater = async (...ids: string[]) => {
    await pool.query("update public.trabalhadores_rotinas set proxima_em = now() - $2::interval where id = any($1)", [ids, `${(minutos -= 1)} minutes`]);
    return valor<Record<string, number>>("select public.fn_trabalhadores_agendar('{}')");
  };
  const quantas = (id: string) => valor<number>("select count(*)::int from public.trabalhadores_tarefas where rotina_id = $1", [id]);
  const estado = (id: string) => valor<string>("select concat_ws('/', situacao, motivo_pausa) from public.trabalhadores_rotinas where id = $1", [id]);
  const avisos = (id: string) => linhas("select status, title from public.agent_inbox_items where ref_id = $1 order by created_at", [id]);
  const TITULO = "Reconecte a conta: uma rotina dos trabalhadores está esperando";

  it("não cria tarefa, avisa uma vez, e volta sozinha quando a pessoa reconecta", async () => {
    const { e, marca } = await comConta();
    const id = await rotina(e);
    await bater(id);
    await fechar((await pegar("claude_code"))!, "login_vencido");
    expect([await situacao(e), await quantas(id)]).toEqual(["vencida", 1]);
    for (let n = 0; n < 3; n += 1) await bater(id);
    expect([await quantas(id), await estado(id), await avisos(id)]).toEqual([1, "ativa/login_vencido", [{ status: "open", title: TITULO }]]);
    expect(await valor("select motivo from public.trabalhadores_disparos where rotina_id = $1 and situacao = 'pulou' limit 1", [id])).toBe("login_vencido");

    // O servidor reinicia e o programa ainda se acha conectado, na mesma entrada: só a pessoa reabre.
    await entrarNoServidor("claude_code", null, marca);
    await bater(id);
    expect([await situacao(e), await quantas(id), await estado(id)]).toEqual(["vencida", 1, "ativa/login_vencido"]);

    const nova = await entrarNoServidor("claude_code");
    expect((await ligar(e, "claude_code", nova)).status).toBe(201);
    await valor("select public.fn_trabalhadores_agendar('{}')");
    expect([await estado(id), await avisos(id)]).toEqual(["ativa", [{ status: "resolved", title: TITULO }]]);
    await bater(id);
    expect(await quantas(id)).toBe(2);
  });

  it("outro titular, outro programa e a chave seguem criando", async () => {
    const { e } = await comConta();
    const presa = await rotina(e);
    await pool.query("update public.trabalhadores_contas set situacao = 'vencida', sessao = null where organization_id = $1", [e.org]);
    const colega = await membro(e.org);
    const livres = [
      await rotina(e, { trabalhador_id: await contratar(e.org, { programa: "codex", modalidade: "conta" }) }),
      await rotina(e, { trabalhador_id: await contratar(e.org, { programa: "claude_code", modalidade: "chave" }) }),
      await rotina(e, { criada_por: colega, trabalhador_id: await contratar(e.org) }),
      await rotina(await abrirEmpresa("America/Sao_Paulo", { programa: "claude_code", modalidade: "conta" })),
    ];
    await bater(presa, ...livres);
    expect(await Promise.all([presa, ...livres].map(quantas))).toEqual([0, 1, 1, 1, 1]);
    // O colega, com a conta dele no lugar da que venceu.
    await pool.query("update public.trabalhadores_contas set situacao = 'desconectada' where organization_id = $1", [e.org]);
    const nova = await entrarNoServidor("claude_code");
    expect((await ligar({ org: e.org, autor: colega }, "claude_code", nova)).status).toBe(201);
    const dele = await rotina(e, { criada_por: colega });
    await bater(dele);
    expect(await quantas(dele)).toBe(1);
  });

  it("servidor reiniciando não conta como login vencido, e a validade que passou conta", async () => {
    const { e, conta } = await comConta();
    const id = await rotina(e);
    await pool.query("update public.trabalhadores_contas set situacao = 'vencida' where id = $1", [conta]);
    await pool.query("update public.trabalhadores_executores set saudavel = false");
    await bater(id);
    expect([await quantas(id), await estado(id)]).toEqual([1, "ativa"]);
    await pool.query("update public.trabalhadores_contas set situacao = 'conectada', valida_ate = now() - interval '1 minute' where id = $1", [conta]);
    await bater(id);
    expect(await estado(id)).toBe("ativa/login_vencido");
  });

  it("o programa caindo e voltando não fecha nem repete o aviso: só a conta conectada, ou a rotina que deixa de usá-la", async () => {
    const { e, conta } = await comConta();
    const [id, outra] = [await rotina(e), await rotina(e)];
    await pool.query("update public.trabalhadores_contas set situacao = 'vencida' where id = $1", [conta]);
    await bater(id, outra);
    const aberto = [0, "ativa/login_vencido", [{ status: "open", title: TITULO }]];
    for (const saudavel of [false, true, false]) {
      await pool.query("update public.trabalhadores_executores set saudavel = $1", [saudavel]);
      await bater(id, outra);
      for (const r of [id, outra]) expect([await quantas(r), await estado(r), await avisos(r)]).toEqual(aberto);
    }
    const fechado = ["ativa", [{ status: "resolved", title: TITULO }]];
    await pool.query("update public.trabalhadores_rotinas set trabalhador_id = $2 where id = $1", [outra, await contratar(e.org, { programa: "claude_code", modalidade: "chave" })]);
    await valor("select public.fn_trabalhadores_agendar('{}')");
    expect([await estado(outra), await avisos(outra), await estado(id)]).toEqual([...fechado, "ativa/login_vencido"]);
    await pool.query("update public.trabalhadores_contas set situacao = 'conectada' where id = $1", [conta]);
    await valor("select public.fn_trabalhadores_agendar('{}')");
    expect([await estado(id), await avisos(id)]).toEqual(fechado);
  });

  it("mudar o horário ou o fuso da rotina que espera a conta não fecha nem repete o aviso; pausar e ligar de novo limpa", async () => {
    const { e, conta } = await comConta();
    const id = await rotina(e);
    await pool.query("update public.trabalhadores_contas set situacao = 'vencida' where id = $1", [conta]);
    await bater(id);
    const aberto = ["ativa/login_vencido", [{ status: "open", title: TITULO }]];
    expect([await estado(id), await avisos(id)]).toEqual(aberto);
    const proxima = () => valor<string>("select to_char(proxima_em at time zone fuso, 'HH24:MI') from public.trabalhadores_rotinas where id = $1", [id]);
    await pool.query("update public.trabalhadores_rotinas set hora = '09:30' where id = $1", [id]);
    expect([await estado(id), await avisos(id), await proxima()]).toEqual([...aberto, "09:30"]);
    await pool.query("update public.organizations set timezone = 'America/Manaus' where id = $1", [e.org]);
    await valor("select public.fn_trabalhadores_agendar('{}')");
    expect(await valor("select fuso from public.trabalhadores_rotinas where id = $1", [id])).toBe("America/Manaus");
    expect([await estado(id), await avisos(id), await proxima()]).toEqual([...aberto, "09:30"]);
    // Controle: pausar e ligar são da pessoa, e o aviso fecha.
    for (const situacao of ["pausada", "ativa"]) await pool.query("update public.trabalhadores_rotinas set situacao = $2 where id = $1", [id, situacao]);
    expect([await estado(id), await avisos(id)]).toEqual(["ativa", [{ status: "resolved", title: TITULO }]]);
  });

  it("conectada de novo enquanto a execução antiga rodava: a recusa dela não derruba a ligação nova", async () => {
    const { e, marca } = await comConta();
    await criar(e);
    const t = (await pegar("claude_code"))!;
    expect((await ligar(e, "claude_code", marca)).status).toBe(201);
    await fechar(t, "login_vencido");
    expect(await situacao(e)).toBe("conectada");
  });

  it("com a tarefa esperando o limite, a rotina não empilha outra", async () => {
    const { e } = await comConta();
    const id = await rotina(e);
    await bater(id);
    await fechar((await pegar("claude_code"))!, "limite_do_plano", daqui(1));
    await bater(id);
    await bater(id);
    expect([await quantas(id), await estado(id)]).toEqual([1, "ativa"]);
  });
});
