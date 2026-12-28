// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { query, queryOne } from "@/lib/db";
import { avancar, incerto, revisarPendentes } from "./executar-plano";
import {
  correspondeAoRecibo,
  incluirRequisito,
  iniciarJornada,
  proximaParte,
  vincularJornada,
} from "./coordenar-jornada";
import { assinarPlano } from "./assinatura-do-plano";
import {
  conferirResultado,
  continuarJornada,
  avancarPersistido,
  cancelarPlano,
  retomarPlano,
} from "./progresso-do-plano";
import type { ContextoPlano } from "./preparar-plano";
import type { Passo } from "./plano";
import { propostaDeJornada } from "./jornada";

vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 8).toString("base64") } }));
vi.mock("@/lib/db", () => ({ query: vi.fn(), queryOne: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("./executar-plano", () => ({
  avancar: vi.fn(),
  revisarPendentes: vi.fn(),
  incerto: "Este passo pode ter sido gravado. Confira os registros antes de fazer outro pedido.",
}));

const c = {
  org: randomUUID(),
  usuario: randomUUID(),
  requestId: randomUUID(),
  db: {},
} as ContextoPlano;
const passo = (): Passo => ({
  tipo: "tarefa",
  contato: { id: randomUUID(), nome: "Lia", versao: new Date().toISOString() },
  negocio: null,
  titulo: "Ligar",
  prazo: new Date(Date.now() + 86400000).toISOString(),
});
const plano = () =>
  assinarPlano({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    vence: new Date(Date.now() + 600000).toISOString(),
    fuso: "UTC",
    publico: null,
    passos: [passo(), passo()],
    conferidos: [],
  });
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(revisarPendentes).mockImplementation(async (_c, d) => d.passos);
});
it("um segundo clique não alcança a operação nativa quando outra aba já reservou o passo", async () => {
  const p = plano();
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: p, state: "ready" })
    .mockResolvedValueOnce(null);
  await expect(avancarPersistido(c, p, true, "http://localhost")).rejects.toThrow("pendente");
  expect(avancar).not.toHaveBeenCalled();
});
it("consulta o recibo de uma resposta perdida sem executar o passo seguinte", async () => {
  const p = plano(),
    seguinte = assinarPlano({
      ...p.dados,
      conferidos: [{ id: randomUUID(), versao: new Date().toISOString() }],
    });
  vi.mocked(queryOne).mockResolvedValueOnce({ plan: seguinte, state: "ready" });
  expect(await avancarPersistido(c, p, false, "http://localhost")).toEqual(seguinte);
  expect(avancar).not.toHaveBeenCalled();
});
it("um passo incerto aceita somente conferência, inclusive depois de uma queda", async () => {
  const p = plano(),
    seguinte = assinarPlano({
      ...p.dados,
      conferidos: [{ id: randomUUID(), versao: new Date().toISOString() }],
    });
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: p, state: "checking" })
    .mockResolvedValueOnce({ plan: p, state: "checking" })
    .mockResolvedValueOnce({ state: "ready" });
  await expect(avancarPersistido(c, p, true, "http://localhost")).rejects.toThrow("pendente");
  vi.mocked(avancar).mockResolvedValue(seguinte);
  expect(await avancarPersistido(c, p, false, "http://localhost")).toEqual(seguinte);
  expect(avancar).toHaveBeenCalledExactlyOnceWith(c, p.dados, false, "http://localhost");
});
it("avisa quando a confirmação chega depois que outra aba encerrou a revisão", async () => {
  const p = plano();
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: p, state: "checking" })
    .mockResolvedValueOnce({ state: "cancelled" });
  vi.mocked(avancar).mockResolvedValueOnce(
    assinarPlano({
      ...p.dados,
      conferidos: [{ id: randomUUID(), versao: new Date().toISOString() }],
    }),
  );
  await expect(avancarPersistido(c, p, false, "http://localhost")).rejects.toThrow(
    /pode ter sido gravado.*Confira os registros/,
  );
  expect(avancar).toHaveBeenCalledExactlyOnceWith(c, p.dados, false, "http://localhost");
});
it("cancelar invalida o restante inclusive para uma aba com a assinatura anterior", async () => {
  const p = plano();
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan_id: p.dados.id })
    .mockResolvedValueOnce({ plan: p, state: "cancelled" });
  await cancelarPlano(c, p.dados.id, p);
  expect(query).not.toHaveBeenCalled();
  expect(queryOne).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("'cancelled'"), [
    c.org,
    c.usuario,
    p.dados.id,
  ]);
  await expect(avancarPersistido(c, p, true, "http://localhost")).rejects.toThrow(
    "não está disponível",
  );
  expect(avancar).not.toHaveBeenCalled();
});
it("uma permissão revogada impede recuperar detalhes e renovar o prazo", async () => {
  const p = plano();
  vi.mocked(queryOne).mockResolvedValueOnce({ plan: p, state: "ready" });
  vi.mocked(revisarPendentes).mockRejectedValueOnce(Error("Sem permissão"));
  await expect(retomarPlano(c, p.dados.id)).rejects.toThrow("Sem permissão");
  expect(queryOne).toHaveBeenCalledTimes(1);
});
it("um plano alheio nunca pode iniciar ou receber um recibo", async () => {
  const p = plano();
  await expect(
    avancarPersistido({ ...c, org: randomUUID() }, p, true, "http://localhost"),
  ).rejects.toThrow();
  await expect(
    avancarPersistido({ ...c, usuario: randomUUID() }, p, true, "http://localhost"),
  ).rejects.toThrow();
  expect(query).not.toHaveBeenCalled();
});
it("renova uma revisão expirada até o teto original, sem autorizar escrita", async () => {
  const p = plano();
  const anterior = assinarPlano({ ...p.dados, vence: new Date(Date.now() - 10000).toISOString() });
  const teto = new Date(Date.now() + 90000);
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: anterior, state: "checking", expires_at: teto })
    .mockResolvedValueOnce({ plan_id: p.dados.id });
  const volta = await retomarPlano(c, p.dados.id);
  expect(volta.plano.dados.vence).toBe(teto.toISOString());
  expect(volta.incerto).toBe(true);
  expect(volta.plano.assinatura).not.toBe(anterior.assinatura);
  expect(avancar).not.toHaveBeenCalled();
});
it("não recupera resultado alterado nem registro que expirou ou saiu do escopo", async () => {
  const p = plano();
  p.dados.fuso = "UTC+1";
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: p, state: "ready" })
    .mockResolvedValueOnce(null);
  await expect(retomarPlano(c, p.dados.id)).rejects.toThrow("não está disponível");
  await expect(retomarPlano(c, p.dados.id)).rejects.toThrow("não está disponível");
  expect(revisarPendentes).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
});
it("não deixa uma revisão pendente ao recusar o primeiro passo", async () => {
  vi.mocked(revisarPendentes).mockRejectedValueOnce(Error("mudou"));
  await expect(avancarPersistido(c, plano(), true, "http://localhost")).rejects.toThrow("mudou");
  expect(query).not.toHaveBeenCalled();
  expect(avancar).not.toHaveBeenCalled();
});

function primeiraParte() {
  const j = iniciarJornada({
    objetivo: "Preparar atendimento e vendas",
    partes: [
      { via: "operacao", resultado: "Agendar a ligação" },
      { via: "implantacao", resultado: "Criar a regra de entrada" },
    ],
  });
  const p = plano();
  const inicio = vincularJornada(assinarPlano({ ...p.dados, passos: [passo()] }), "operacao", j);
  return assinarPlano({
    ...inicio.dados,
    conferidos: [{ id: randomUUID(), versao: new Date().toISOString() }],
  });
}
it("só continua de um recibo assinado e relido, sem entregar o registro ao modelo", async () => {
  const p = primeiraParte();
  vi.mocked(queryOne).mockResolvedValueOnce({ plan: p, state: "done" }).mockResolvedValueOnce(null);
  const proxima = await continuarJornada(c, p.dados.id);
  expect(proxima.jornada).toMatchObject({ anterior: p.dados.id, indice: 1 });
  expect(proxima.efeitos).toEqual([{ tipo: "tarefa", avisos: 0 }]);
  expect(revisarPendentes).toHaveBeenCalledWith(c, p.dados, false);
  expect(avancar).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
});
it.each(["checking", "ready", "cancelled"])("não continua de uma parte em %s", async (state) => {
  const p = primeiraParte();
  vi.mocked(queryOne).mockResolvedValueOnce({ plan: p, state });
  await expect(continuarJornada(c, p.dados.id)).rejects.toThrow();
  expect(revisarPendentes).not.toHaveBeenCalled();
});
it("barra adulteração, outra empresa, outra pessoa e uma parte incompleta", async () => {
  const p = primeiraParte();
  for (const plan of [
    { ...p, dados: { ...p.dados, jornada: { ...p.dados.jornada!, objetivo: "Outro pedido" } } },
    assinarPlano({ ...p.dados, org: randomUUID() }),
    assinarPlano({ ...p.dados, usuario: randomUUID() }),
    assinarPlano({ ...p.dados, conferidos: [] }),
  ]) {
    vi.mocked(queryOne).mockResolvedValueOnce({ plan, state: "done" });
    await expect(continuarJornada(c, p.dados.id)).rejects.toThrow();
  }
  expect(revisarPendentes).not.toHaveBeenCalled();
});
it("duas abas disputam a mesma continuação e a primeira gravação revalida a dependência", async () => {
  const p = primeiraParte();
  const { jornada } = proximaParte(p);
  const uma = vincularJornada(plano(), "implantacao", jornada);
  const outra = vincularJornada(plano(), "implantacao", jornada);
  expect(uma.dados.id).toBe(outra.dados.id);
  expect(() => vincularJornada(plano(), "operacao", jornada)).toThrow();
  vi.mocked(queryOne).mockResolvedValueOnce({ plan: p, state: "done" }).mockResolvedValueOnce(null);
  vi.mocked(revisarPendentes).mockRejectedValueOnce(Error("acesso revogado"));
  await expect(avancarPersistido(c, uma, true, "http://localhost")).rejects.toThrow(
    "acesso revogado",
  );
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: p, state: "done" })
    .mockResolvedValueOnce({ plan_id: uma.dados.id });
  await expect(avancarPersistido(c, outra, true, "http://localhost")).rejects.toThrow();
  expect(query).not.toHaveBeenCalled();
  expect(avancar).not.toHaveBeenCalled();
});

it("insere o requisito antes da parte pendente e impede omitir ou alterar o restante", () => {
  const { jornada } = proximaParte(primeiraParte());
  const ajuste = {
    motivo: "A equipe ainda não tem setor",
    requisito: { via: "catalogo" as const, resultado: "Configurar o setor da equipe" },
  };
  const revista = incluirRequisito(jornada, ajuste);
  expect(revista.partes).toEqual([jornada.partes[0], ajuste.requisito, jornada.partes[1]]);
  expect(correspondeAoRecibo(jornada, revista)).toBe(true);
  expect(correspondeAoRecibo(jornada, { ...revista, partes: revista.partes.slice(0, 2) })).toBe(
    false,
  );
  expect(() => incluirRequisito(revista, ajuste)).toThrow();
  expect(() => incluirRequisito(jornada, { ...ajuste, requisito: jornada.partes[1]! })).toThrow();
});

it("mantém a etiqueta e o dia da seleção ao continuar sem o histórico", () => {
  const filtro = { etiqueta: "Bolsa-Integral", dia_do_cadastro: "2026-12-20" };
  const j = iniciarJornada({
    objetivo: "Preparar as matrículas",
    partes: [
      { via: "implantacao", resultado: "Abrir o funil", filtro: null },
      { via: "operacao", resultado: "Abrir as matrículas", filtro },
    ],
  });
  const anterior = primeiraParte();
  const { jornada } = proximaParte(assinarPlano({ ...anterior.dados, jornada: j }));
  const publico = { por: "etiqueta" as const, ...filtro };
  const proposta = (selecao: typeof anterior.dados.publico) =>
    vincularJornada(assinarPlano({ ...plano().dados, publico: selecao }), "operacao", jornada);
  expect(proposta(publico).dados.publico).toEqual(publico);
  expect(() => proposta(null)).toThrow();
  expect(() => proposta({ por: "nomes", nomes: ["Lia"] })).toThrow();
  expect(() => proposta({ ...publico, etiqueta: "Bolsa-Parcial" })).toThrow();
  expect(() => proposta({ ...publico, dia_do_cadastro: null })).toThrow();
  expect(() => proposta({ ...publico, dia_do_cadastro: "2026-12-21" })).toThrow();
  expect(() => iniciarJornada({ ...j, partes: j.partes.map((x) => ({ ...x, filtro })) })).toThrow();
  expect(avancar).not.toHaveBeenCalled();
});

it("exige seleção explícita nas novas propostas e continua lendo revisões anteriores", () => {
  const anterior = primeiraParte();
  const { objetivo, partes } = anterior.dados.jornada!;
  expect(propostaDeJornada.safeParse({ objetivo, partes }).success).toBe(false);
  expect(
    propostaDeJornada.safeParse({ objetivo, partes: partes.map((p) => ({ ...p, filtro: null })) })
      .success,
  ).toBe(true);
  expect(proximaParte(anterior).jornada.partes).toEqual(partes);
});

function grupoConferido(ids: string[], i: number) {
  const d = plano().dados;
  return assinarPlano({
    ...d,
    id: ids[i]!,
    revisoes_do_pedido: ids,
    conferidos: d.passos.map(() => ({ id: randomUUID(), versao: new Date().toISOString() })),
  });
}
it("reconfere o outro grupo na mesma empresa e usuário, sem repetir efeitos", async () => {
  const ids = [randomUUID(), randomUUID()];
  const a = grupoConferido(ids, 0),
    b = grupoConferido(ids, 1);
  vi.mocked(queryOne).mockResolvedValueOnce(null).mockResolvedValue({ plan: b, state: "done" });
  expect(await conferirResultado(c, a)).toBe("pendente");
  expect(await conferirResultado(c, a)).toBe("conferido");
  expect(queryOne).toHaveBeenCalledWith(expect.stringContaining("organization_id"), [
    c.org,
    c.usuario,
    ids[1],
  ]);
  expect(revisarPendentes).toHaveBeenCalledWith(c, b.dados, false);
  vi.mocked(revisarPendentes).mockRejectedValueOnce(new Error("dado alterado"));
  expect(await conferirResultado(c, a)).toBe("rever");
  expect(avancar).not.toHaveBeenCalled();
});
it.each(["checking", "cancelled", "done"])(
  "não conclui com grupo incerto, cancelado ou de outro pedido (%s)",
  async (state) => {
    const ids = [randomUUID(), randomUUID()];
    const a = grupoConferido(ids, 0),
      b = grupoConferido([randomUUID(), ids[1]!], 1);
    vi.mocked(queryOne).mockResolvedValueOnce({ plan: b, state });
    expect(await conferirResultado(c, a)).toBe("rever");
    expect(avancar).not.toHaveBeenCalled();
  },
);
it("não avança com alerta de execução ou recibos ausentes", async () => {
  const p = plano();
  expect(await conferirResultado(c, p)).toBe("rever");
  const d = grupoConferido([p.dados.id, randomUUID()], 0).dados;
  d.conferidos[0]!.avisos = ["Atenção"];
  expect(await conferirResultado(c, assinarPlano(d))).toBe("rever");
  expect(queryOne).not.toHaveBeenCalled();
});

it("recalcula o saldo do grupo salvo ao abrir o resultado em outra sessão", async () => {
  const ids = [randomUUID(), randomUUID()];
  const a = grupoConferido(ids, 0),
    b = grupoConferido(ids, 1);
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: a, state: "done" })
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ plan: a, state: "done" })
    .mockResolvedValueOnce({ plan: b, state: "done" });
  expect((await retomarPlano(c, a.dados.id)).saldo).toBe("pendente");
  expect((await retomarPlano(c, a.dados.id)).saldo).toBe("conferido");
  expect(avancar).not.toHaveBeenCalled();
});

it("ao reabrir recupera apenas o passo gravado e deixa o seguinte para a pessoa", async () => {
  const p = plano();
  const seguinte = assinarPlano({
    ...p.dados,
    conferidos: [{ id: randomUUID(), versao: new Date().toISOString() }],
  });
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: p, state: "checking" })
    .mockResolvedValueOnce({ state: "ready" });
  vi.mocked(avancar).mockResolvedValueOnce(seguinte);
  expect(await retomarPlano(c, p.dados.id)).toEqual({ plano: seguinte, incerto: false });
  expect(avancar).toHaveBeenCalledExactlyOnceWith(c, p.dados, false, "http://localhost");
  expect(queryOne).toHaveBeenLastCalledWith(expect.stringContaining("plan->>'assinatura'=$4"), [
    c.org,
    c.usuario,
    p.dados.id,
    p.assinatura,
    seguinte,
    "ready",
  ]);
});
it("sem prova mantém a revisão bloqueada e não repete a gravação", async () => {
  const p = plano();
  vi.mocked(queryOne).mockResolvedValueOnce({ plan: p, state: "checking" });
  vi.mocked(avancar).mockRejectedValueOnce(Error(incerto));
  expect(await retomarPlano(c, p.dados.id)).toEqual({ plano: p, incerto: true });
  expect(queryOne).toHaveBeenCalledTimes(1);
  expect(avancar).toHaveBeenCalledExactlyOnceWith(c, p.dados, false, "http://localhost");
});
it("não disfarça uma falha técnica como simples ausência de recibo", async () => {
  const p = plano();
  vi.mocked(queryOne).mockResolvedValueOnce({ plan: p, state: "checking" });
  vi.mocked(avancar).mockRejectedValueOnce(Error("falha de conexão"));
  await expect(retomarPlano(c, p.dados.id)).rejects.toThrow("falha de conexão");
  expect(queryOne).toHaveBeenCalledTimes(1);
  expect(avancar).toHaveBeenCalledExactlyOnceWith(c, p.dados, false, "http://localhost");
});

it("recusa confirmação da recuperação se outra aba cancelou", async () => {
  const p = plano();
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: p, state: "checking" })
    .mockResolvedValueOnce({ state: "cancelled" });
  vi.mocked(avancar).mockResolvedValueOnce(
    assinarPlano({
      ...p.dados,
      conferidos: [{ id: randomUUID(), versao: new Date().toISOString() }],
    }),
  );
  await expect(retomarPlano(c, p.dados.id)).rejects.toThrow(incerto);
  expect(queryOne).toHaveBeenCalledTimes(2);
  expect(avancar).toHaveBeenCalledExactlyOnceWith(c, p.dados, false, "http://localhost");
});

function conjuntoDeRevisoes() {
  const ids = [randomUUID(), randomUUID(), randomUUID()] as const;
  const parte = (id: string) =>
    assinarPlano({
      ...plano().dados,
      id,
      catalogo: { publico: null },
      revisoes_do_pedido: [...ids],
    });
  return [parte(ids[0]), parte(ids[1]), parte(ids[2])] as const;
}
it("salva as revisões do mesmo pedido de uma vez e executa apenas a escolhida", async () => {
  const [a, b, d] = conjuntoDeRevisoes();
  const feito = assinarPlano({
    ...b.dados,
    conferidos: [{ id: randomUUID(), versao: new Date().toISOString() }],
  });
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: b, state: "ready" })
    .mockResolvedValueOnce({ plan_id: b.dados.id })
    .mockResolvedValueOnce({ state: "ready" });
  vi.mocked(avancar).mockResolvedValue(feito);
  await expect(avancarPersistido(c, b, true, "local", [d, a])).resolves.toEqual(feito);
  expect(query).toHaveBeenCalledTimes(1);
  expect(query).toHaveBeenCalledWith(expect.stringContaining("on conflict do nothing"), [
    c.org,
    c.usuario,
    JSON.stringify([b, d, a]),
  ]);
  expect(revisarPendentes).toHaveBeenCalledTimes(3);
  expect(avancar).toHaveBeenCalledTimes(1);
  expect(avancar).toHaveBeenCalledWith(c, b.dados, true, "local");
});
it("recusa revisões faltantes, repetidas, adulteradas ou de outra pessoa, empresa ou pedido antes da gravação", async () => {
  const [a, b, d] = conjuntoDeRevisoes();
  const alheia = conjuntoDeRevisoes()[1];
  for (const outras of [
    [b],
    [d, d],
    [a, d],
    [alheia, d],
    [{ ...b, assinatura: "0".repeat(64) }, d],
    [assinarPlano({ ...b.dados, usuario: randomUUID() }), d],
    [assinarPlano({ ...b.dados, org: randomUUID() }), d],
    [assinarPlano({ ...b.dados, revisoes_do_pedido: [d.dados.id, b.dados.id, a.dados.id] }), d],
  ]) {
    await expect(avancarPersistido(c, a, true, "local", outras)).rejects.toThrow();
  }
  await expect(avancarPersistido(c, a, false, "local", [b, d])).rejects.toThrow();
  expect(query).not.toHaveBeenCalled();
  expect(avancar).not.toHaveBeenCalled();
});
it("não salva um pedido parcial se uma área perder permissão", async () => {
  const [a, b, d] = conjuntoDeRevisoes();
  vi.mocked(revisarPendentes)
    .mockResolvedValueOnce(a.dados.passos)
    .mockResolvedValueOnce(b.dados.passos)
    .mockRejectedValueOnce(Error("acesso negado"));
  await expect(avancarPersistido(c, a, true, "local", [b, d])).rejects.toThrow("acesso negado");
  expect(query).not.toHaveBeenCalled();
  expect(avancar).not.toHaveBeenCalled();
});

it("reabre implantação unitária e recupera somente o recibo sem repetir a criação", async () => {
  const id = randomUUID();
  const p = assinarPlano({
    ...plano().dados,
    passos: [
      {
        tipo: "implantacao",
        modo: "criar",
        anterior: null,
        fluxo_id: null,
        destino: null,
        materiais: [],
        etapas: [],
        id,
        conteudo: { recurso: "funil", nome: "Ateliê", etapas_abertas: ["Entrada"] },
      },
    ],
  });
  const salvo = assinarPlano({
    ...p.dados,
    conferidos: [{ id, versao: new Date().toISOString() }],
  });
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: p, state: "checking" })
    .mockResolvedValueOnce({ state: "done" });
  vi.mocked(avancar).mockResolvedValueOnce(salvo);
  expect(await retomarPlano(c, p.dados.id)).toEqual({
    plano: salvo,
    incerto: false,
    saldo: "conferido",
  });
  expect(avancar).toHaveBeenCalledExactlyOnceWith(c, p.dados, false, "http://localhost");
});
