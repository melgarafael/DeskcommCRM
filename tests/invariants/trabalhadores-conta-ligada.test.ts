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
import * as rEstado from "@/app/api/v1/trabalhadores/executor/estado/route";
import * as rReivindicar from "@/app/api/v1/trabalhadores/executor/reivindicar/route";
import { env } from "@/lib/env";
import { esquecerMemoDosModulos } from "@/lib/instalacao/modulos";
import { codigoDeLigar } from "@/lib/trabalhadores/contas-codigo";
import type { Programa, TrabalhoDoExecutor } from "@/lib/trabalhadores/contratos";
import { PASSOS, rodarRelogio } from "@/lib/trabalhadores/relogio";
import type { ContasEExecutor } from "@/lib/trabalhadores/respostas";

import { bancoDoNucleo, pedido } from "../support/trabalhadores-nucleo";
import { abrirEmpresa, criar, execucoes, instalar, membro, pool, sinal, tarefa, valor, type Empresa, type Trabalho } from "./trabalhadores-apoio";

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
