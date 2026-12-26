// @vitest-environment node
import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { PATCH } from "@/app/api/v1/automation-rules/[id]/route";
import { POST as abrir } from "@/app/api/v1/leads/route";
import { POST as criar } from "@/app/api/v1/tasks/route";
import { assinarPlano, chaveDoPasso, planoValido } from "./assinatura-do-plano";
import { queryOne } from "@/lib/db";
import { chaveDeCriacao, corpoDaTarefa, geracoesDoPlano } from "./chaves-de-criacao";
import { avancar } from "./executar-plano";
import { avancarPersistido, retomarPlano } from "./progresso-do-plano";
import { proporPlano, regraInterna, type ContextoPlano } from "./preparar-plano";
import { confirmacaoDePasso, type PedidoDePlano } from "./plano";
import { assistenteHabilitado } from "./habilitado";

vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 1).toString("base64") } }));
vi.mock("@/lib/db", () => ({ query: vi.fn(), queryOne: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("./habilitado", () => ({ assistenteHabilitado: vi.fn() }));
vi.mock("@/app/api/v1/leads/route", () => ({ POST: vi.fn() }));
vi.mock("@/app/api/v1/tasks/route", () => ({ POST: vi.fn() }));
vi.mock("@/app/api/v1/automation-rules/[id]/route", () => ({ PATCH: vi.fn() }));

const org = randomUUID(),
  usuario = randomUUID(),
  requestId = randomUUID();
const original = "2026-12-01T10:00:00Z",
  nova = "2026-12-01T10:01:00Z";
const url = "http://localhost/api/v1/assistente-gerencial/plano";
const pessoa = { name: "Alba", id: randomUUID(), updated_at: original };
const funil = { name: "Comercial", id: randomUUID(), updated_at: original };
const etapa = { name: "Entrada", id: randomUUID(), updated_at: original };
const aberto = {
  id: randomUUID(),
  title: "Anterior",
  stage_id: etapa.id,
  updated_at: original,
  status: "open",
};
const regra = {
  id: randomUUID(),
  name: "Triagem",
  is_active: false,
  updated_at: original,
  trigger_event: "lead.created",
  trigger_config: {},
  conditions: [{ field: "contact.tags", op: "contains", value: "entrada" }],
  actions: [{ type: "add_tag", config: { destino: "contato", tags: ["saida"] } }],
};
const ativar: PedidoDePlano = {
  publico: null,
  passos: [{ tipo: "regra", nome: "Triagem", ativa: true }],
};
const comercial: PedidoDePlano = {
  publico: { por: "nomes", nomes: ["Alba"] },
  passos: [
    { tipo: "negocio", funil: "Comercial", etapa: null, titulo: "Novo" },
    { tipo: "tarefa", titulo: "Retornar", dia: "2099-05-05", hora: "15:00" },
  ],
};
function consulta(dados: unknown[]) {
  const metodo = () => vi.fn().mockReturnThis();
  const q = {
    select: metodo(),
    eq: metodo(),
    gt: metodo(),
    is: metodo(),
    ilike: metodo(),
    in: metodo(),
    contains: metodo(),
    order: metodo(),
    limit: metodo(),
    maybeSingle: metodo(),
    throwOnError: vi.fn(async (): Promise<{ data: unknown }> => ({ data: dados })),
  };
  return q;
}
function ambiente() {
  const tabelas = {
    contacts: consulta([pessoa]),
    automation_rules: consulta([regra]),
    crm_pipelines: consulta([funil]),
    crm_stages: consulta([etapa]),
    followup_flow_pointers: consulta([]),
    crm_leads: consulta([aberto]),
    crm_tasks: consulta([]),
    idempotency_keys: consulta([]),
  };
  const db = { from: (t: keyof typeof tabelas) => tabelas[t] } as unknown as ContextoPlano["db"];
  vi.mocked(createClient).mockResolvedValue(db);
  const c = { org, usuario, requestId, db };
  return { c, tabelas };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(assistenteHabilitado).mockResolvedValue(true);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: org },
    user: { id: usuario },
  } as never);
});
const propor = (pedido: PedidoDePlano) =>
  proporPlano(org, usuario, requestId, "/app/notifications", "America/Sao_Paulo", pedido);
async function revisao(pedido: PedidoDePlano) {
  const r = await propor(pedido);
  if (!r.plano) throw Error(r.erro);
  return r.plano;
}
it("vincula o plano ao operador, empresa, alvos, ordem, progresso e prazo", async () => {
  ambiente();
  const p = await revisao(comercial);
  expect(planoValido(p, org, usuario)).toBe(true);
  expect(planoValido(p, randomUUID(), usuario)).toBe(false);
  expect(planoValido(p, org, randomUUID())).toBe(false);
  expect(
    planoValido(assinarPlano({ ...p.dados, vence: new Date(0).toISOString() }), org, usuario),
  ).toBe(false);
  for (const mudanca of [
    { publico: null },
    { geracoes: [randomUUID(), null] },
    { passos: [...p.dados.passos].reverse() },
    { conferidos: [{ id: aberto.id, versao: original }] },
  ]) {
    expect(planoValido({ ...p, dados: { ...p.dados, ...mudanca } }, org, usuario)).toBe(false);
  }
  expect(confirmacaoDePasso.safeParse({ plano: p, acao: "confirmar", indice: 1 }).success).toBe(
    false,
  );
  expect(chaveDoPasso(org, "negocio", pessoa.id)).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  expect(chaveDoPasso(org, "negocio", pessoa.id)).toBe(chaveDoPasso(org, "negocio", pessoa.id));
  expect(chaveDoPasso(org, "negocio", pessoa.id)).not.toBe(
    chaveDoPasso(randomUUID(), "negocio", pessoa.id),
  );
});
it("recusa homônimos e exclui contatos pessoais, anonimizados e mesclados", async () => {
  const {
    tabelas: { contacts: q },
  } = ambiente();
  q.throwOnError.mockResolvedValueOnce({ data: [pessoa, { ...pessoa, id: randomUUID() }] });
  expect((await propor(comercial)).plano).toBeUndefined();
  expect(q.eq.mock.calls).toEqual([
    ["organization_id", org],
    ["is_personal", false],
    ["is_anonymized", false],
  ]);
  expect(q.is).toHaveBeenCalledWith("is_merged_into", null);
});
it("recusa condições ocultas, ações extras e disparos em cadeia", async () => {
  ambiente();
  for (const extra of [
    { trigger_config: { pipeline: "outro" } },
    { conditions: [] },
    { conditions: [{ ...regra.conditions[0], negate: true }] },
    { actions: [...regra.actions, { type: "send_message" }] },
  ]) {
    expect(regraInterna.safeParse({ ...regra, ...extra }).success).toBe(false);
  }
  expect((await propor(ativar)).erro).toContain("rotina");
  expect(
    (await propor({ ...comercial, passos: [...comercial.passos, ...ativar.passos] })).erro,
  ).toContain("separadamente");
  expect(PATCH).not.toHaveBeenCalled();
});
it("não oferece duas vezes o mesmo efeito para o mesmo alvo", async () => {
  ambiente();
  for (const passo of comercial.passos) {
    expect((await propor({ ...comercial, passos: [passo, passo] })).erro).toContain("repetidos");
  }
});
it("só abre negócio após conferir contatos, permissões e possíveis disparos de novo", async () => {
  const { c, tabelas: t } = ambiente();
  t.crm_leads.throwOnError.mockResolvedValue({ data: [] });
  t.automation_rules.throwOnError.mockResolvedValue({ data: [] });
  t.idempotency_keys.throwOnError.mockResolvedValue({ data: null });
  const p = await revisao(comercial);
  expect(requireRole).toHaveBeenCalledWith("manager", { requestId, resource: "followup_flows" });
  t.contacts.throwOnError.mockResolvedValueOnce({ data: [{ ...pessoa, id: randomUUID() }] });
  await expect(avancar(c, p.dados, true, url)).rejects.toThrow("mudaram");
  t.followup_flow_pointers.throwOnError.mockResolvedValueOnce({ data: [{ id: randomUUID() }] });
  await expect(avancar(c, p.dados, true, url)).rejects.toThrow("disparar");
  expect(abrir).not.toHaveBeenCalled();
  const id = randomUUID();
  vi.mocked(abrir).mockResolvedValueOnce(Response.json({ data: { id } }, { status: 201 }));
  t.crm_leads.throwOnError.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({
    data: { ...aberto, id, title: "Novo", updated_at: nova, owner_user_id: usuario },
  });
  const parcial = await avancar(c, p.dados, true, url);
  expect(parcial.dados.conferidos).toEqual([{ id, versao: nova }]);
  const req = vi.mocked(abrir).mock.calls[0]![0];
  expect(req.headers.get("Idempotency-Key")).toBe(
    chaveDoPasso(org, "negocio", [pessoa.id, funil.id]),
  );
  expect(await req.json()).toEqual({
    title: "Novo",
    contact_id: pessoa.id,
    pipeline_id: funil.id,
    stage_id: etapa.id,
    owner_user_id: usuario,
  });
  expect(criar).not.toHaveBeenCalled();
});
async function prepararRegra() {
  const {
    c,
    tabelas: { automation_rules: q },
  } = ambiente();
  q.throwOnError.mockResolvedValueOnce({ data: [regra] }).mockResolvedValueOnce({ data: [] });
  const { dados } = await revisao(ativar);
  return { c, q, dados };
}
it.each(["versão", "permissão", "módulo"])(
  "barra a mudança se perder %s após a revisão",
  async (motivo) => {
    const { q, c, dados } = await prepararRegra();
    q.throwOnError
      .mockResolvedValueOnce({
        data: [{ ...regra, updated_at: motivo === "versão" ? nova : original }],
      })
      .mockResolvedValueOnce({ data: [] });
    if (motivo === "permissão")
      vi.mocked(requireRole).mockResolvedValueOnce({ ok: false } as never);
    if (motivo === "módulo") vi.mocked(assistenteHabilitado).mockResolvedValueOnce(false);
    await expect(avancar(c, dados, true, url)).rejects.toThrow();
    expect(PATCH).not.toHaveBeenCalled();
  },
);
it("entrega a versão à escrita condicional e confere o estado salvo", async () => {
  const { q, c, dados } = await prepararRegra();
  q.throwOnError
    .mockResolvedValueOnce({ data: [regra] })
    .mockResolvedValueOnce({ data: [] })
    .mockResolvedValueOnce({ data: [{ ...regra, is_active: true, updated_at: nova }] });
  vi.mocked(PATCH).mockResolvedValueOnce(new Response());
  const r = await avancar(c, dados, true, url);
  expect(vi.mocked(PATCH).mock.calls[0]?.[1].revisao).toEqual({
    empresa: org,
    usuario,
    ativa: false,
    versao: original,
  });
  expect(r.dados.conferidos).toEqual([{ id: regra.id, versao: nova }]);
  expect(planoValido(r, org, usuario)).toBe(false);
});
it("reaproveita o negócio e recupera uma tarefa sem repetir o POST só se a releitura confirmar o vínculo", async () => {
  const { c, tabelas: t } = ambiente();
  const p = await revisao(comercial);
  expect(p.dados.passos[0]).toMatchObject({ titulo: "Anterior", existente: { id: aberto.id } });
  const prazo = "2099-05-05T18:00:00.000Z";
  expect(p.dados.passos[1]).toMatchObject({ negocio: 0, prazo });
  t.crm_leads.throwOnError
    .mockResolvedValueOnce({ data: [aberto] })
    .mockResolvedValue({ data: aberto });
  const parcial = await avancar(c, p.dados, true, url);
  const id = randomUUID(),
    task = {
      title: "Retornar",
      due_date: prazo,
      status: "pending",
      lead_id: aberto.id,
      updated_at: nova,
    };
  t.idempotency_keys.throwOnError
    .mockResolvedValueOnce({ data: null })
    .mockResolvedValue({ data: { status_code: 201, response_body: { task: { id } } } });
  vi.mocked(criar).mockRejectedValueOnce(Error("resposta perdida"));
  await expect(avancar(c, parcial.dados, true, url)).rejects.toThrow("perdida");
  t.crm_tasks.throwOnError
    .mockResolvedValueOnce({ data: { ...task, lead_id: null } })
    .mockResolvedValue({ data: task });
  await expect(avancar(c, parcial.dados, false, url)).rejects.toThrow("mudaram");
  const resultado = await avancar(c, parcial.dados, false, url);
  expect(resultado.dados.conferidos.map((r) => r.id)).toEqual([aberto.id, id]);
  expect(criar).toHaveBeenCalledTimes(1);
  expect(t.crm_tasks.eq).toHaveBeenCalledWith("assigned_to", usuario);
  expect(t.crm_tasks.eq).toHaveBeenCalledWith("contact_id", pessoa.id);
  t.crm_leads.throwOnError.mockResolvedValueOnce({ data: { ...aberto, updated_at: nova } });
  await expect(avancar(c, parcial.dados, true, url)).rejects.toThrow("mudaram");
  expect(criar).toHaveBeenCalledTimes(1);
});

it.each(["negocio", "tarefa"] as const)(
  "um novo plano recria %s após encerramento ou exclusão sem repetir o plano antigo",
  async (tipo) => {
    const { c, tabelas: t } = ambiente();
    t.automation_rules.throwOnError.mockResolvedValue({ data: [] });
    t.crm_leads.throwOnError.mockResolvedValue({ data: [] });
    const pedido = { ...comercial, passos: comercial.passos.filter((p) => p.tipo === tipo) };
    const destino = tipo === "negocio" ? t.crm_leads : t.crm_tasks;
    const post = vi.fn();
    vi.mocked(abrir).mockImplementation(post);
    vi.mocked(criar).mockImplementation(post);
    const recibos = new Map<
      string,
      { id: string; key: string; tarefa?: string; response_body: object; status_code: number }
    >();
    let ultimo: string | null = null;
    t.idempotency_keys.throwOnError.mockImplementation(async () => {
      const q = t.idempotency_keys;
      const keys = q.in.mock.calls.at(-1)?.[1] as string[] | undefined;
      if (
        (q.in.mock.invocationCallOrder.at(-1) ?? 0) >
        (q.maybeSingle.mock.invocationCallOrder.at(-1) ?? 0)
      )
        return { data: [...recibos.values()].filter((r) => keys?.includes(r.key)) };
      const key = q.eq.mock.calls.findLast(([col]) => col === "key")![1];
      return { data: recibos.get(key) ?? null };
    });
    post.mockImplementation(async (req: Request) => {
      const key = req.headers.get("Idempotency-Key")!;
      expect(recibos.has(key)).toBe(false);
      ultimo = randomUUID();
      const resposta = tipo === "negocio" ? { lead: { id: ultimo } } : { task: { id: ultimo } };
      recibos.set(key, {
        key,
        id: randomUUID(),
        tarefa: tipo === "tarefa" ? ultimo : undefined,
        response_body: resposta,
        status_code: 201,
      });
      return Response.json(
        { data: tipo === "negocio" ? { id: ultimo } : resposta },
        { status: 201 },
      );
    });
    destino.throwOnError.mockImplementation(async () => {
      if (
        destino.in.mock.calls.at(-1)?.[0] === "id" &&
        (destino.in.mock.invocationCallOrder.at(-1) ?? 0) >
          (destino.eq.mock.invocationCallOrder.at(-1) ?? 0)
      ) {
        return {
          data:
            ultimo && destino.in.mock.calls.at(-1)?.[1].includes(ultimo) ? [{ id: ultimo }] : [],
        };
      }
      const ler =
        (destino.maybeSingle.mock.invocationCallOrder.at(-1) ?? 0) >
        (destino.limit.mock.invocationCallOrder.at(-1) ?? 0);
      if (!ler) return { data: [] };
      const id = destino.eq.mock.calls.findLast(([col]) => col === "id")![1];
      if (tipo === "negocio")
        return {
          data: {
            ...aberto,
            id,
            title: "Novo",
            owner_user_id: usuario,
            status: id === ultimo ? "open" : "lost",
          },
        };
      return {
        data:
          id === ultimo
            ? {
                title: "Retornar",
                due_date: "2099-05-05T18:00:00Z",
                lead_id: null,
                updated_at: nova,
                status: "pending",
              }
            : null,
      };
    });
    const primeiro = await revisao(pedido);
    for (let i = 1; i <= 3; i++) {
      const a = i === 1 ? primeiro : await revisao(pedido),
        b = await revisao(pedido);
      const salvo = await avancar(c, a.dados, true, url);
      expect(salvo.dados.conferidos[0]?.id).toBe(ultimo);
      for (const plano of [a, b]) {
        expect((await avancar(c, plano.dados, true, url)).dados.conferidos).toEqual(
          salvo.dados.conferidos,
        );
      }
      if (tipo === "tarefa") {
        const novamente = await revisao(pedido);
        expect((await avancar(c, novamente.dados, true, url)).dados.conferidos).toEqual(
          salvo.dados.conferidos,
        );
      }
      expect(post).toHaveBeenCalledTimes(i);
      ultimo = null;
      await expect(avancar(c, a.dados, true, url)).rejects.toThrow("mudaram");
      expect(post).toHaveBeenCalledTimes(i);
    }
    await expect(avancar(c, primeiro.dados, true, url)).rejects.toThrow(/mudaram.*pode ter sido/);
    await expect(avancar(c, primeiro.dados, false, url)).rejects.toThrow(/pode ter sido/);
    expect(post).toHaveBeenCalledTimes(3);
  },
);

it("uma nova sessão confere a geração assinada da tarefa sem repetir a criação", async () => {
  const { c, tabelas: t } = ambiente();
  const anterior = randomUUID();
  t.idempotency_keys.throwOnError
    .mockImplementationOnce(async () => ({
      data: [
        { key: t.idempotency_keys.in.mock.calls.at(-1)![1][0], id: anterior, tarefa: randomUUID() },
      ],
    }))
    .mockResolvedValue({ data: [] });
  const p = await revisao(comercial);
  expect(p.dados.geracoes).toEqual([null, chaveDoPasso(org, "recibo", anterior)]);
  t.crm_leads.throwOnError.mockResolvedValue({ data: aberto });
  const parcial = assinarPlano({
    ...p.dados,
    conferidos: [{ id: aberto.id, versao: aberto.updated_at }],
  });
  const id = randomUUID();
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: parcial, state: "ready" })
    .mockResolvedValueOnce({ plan_id: p.dados.id });
  t.idempotency_keys.throwOnError.mockResolvedValue({ data: null });
  vi.mocked(criar).mockRejectedValueOnce(Error("resposta perdida"));
  await expect(avancarPersistido(c, parcial, true, url)).rejects.toThrow("perdida");
  const chave = vi.mocked(criar).mock.calls[0]![0].headers.get("Idempotency-Key");
  const salvo = assinarPlano({ ...parcial.dados, vence: new Date(0).toISOString() });
  const teto = new Date(Date.now() + 7200000);
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: salvo, state: "checking", expires_at: teto })
    .mockResolvedValueOnce({ plan_id: p.dados.id });
  const volta = await retomarPlano(c, p.dados.id);
  expect(volta.incerto).toBe(true);
  expect(volta.plano.dados.geracoes).toEqual(p.dados.geracoes);
  t.idempotency_keys.throwOnError.mockResolvedValue({
    data: { status_code: 201, response_body: { task: { id } } },
  });
  t.crm_tasks.throwOnError.mockResolvedValue({
    data: {
      title: "Retornar",
      due_date: "2099-05-05T18:00:00Z",
      lead_id: aberto.id,
      status: "pending",
      updated_at: nova,
    },
  });
  vi.mocked(queryOne)
    .mockResolvedValueOnce({ plan: volta.plano, state: "checking" })
    .mockResolvedValueOnce({ state: "done" });
  const final = await avancarPersistido(c, volta.plano, false, url);
  expect(final.dados.conferidos.map((r) => r.id)).toEqual([aberto.id, id]);
  expect(t.idempotency_keys.eq.mock.calls.filter(([col]) => col === "key")).toEqual([
    ["key", chave],
    ["key", chave],
  ]);
  expect(criar).toHaveBeenCalledTimes(1);
  expect(abrir).not.toHaveBeenCalled();
});

it("ao reabrir um passo sem resposta, uma mudança no contato mantém o aviso de possível gravação", async () => {
  const { c, tabelas: t } = ambiente();
  const plan = await revisao(comercial);
  vi.mocked(queryOne).mockResolvedValueOnce({ plan, state: "checking" });
  t.contacts.throwOnError.mockResolvedValue({ data: [{ ...pessoa, updated_at: nova }] });
  await expect(retomarPlano(c, plan.dados.id)).rejects.toThrow(
    /pode ter sido gravado.*Confira os registros/,
  );
  expect(queryOne).toHaveBeenCalledTimes(1);
  expect(abrir).not.toHaveBeenCalled();
  expect(criar).not.toHaveBeenCalled();
});

it("avisa sobre possível gravação se o contato mudou após perder a resposta", async () => {
  const { c, tabelas: t } = ambiente();
  const plano = await revisao({ ...comercial, passos: [comercial.passos[1]!] });
  t.idempotency_keys.throwOnError.mockResolvedValue({ data: null });
  vi.mocked(criar).mockRejectedValueOnce(Error("resposta perdida"));
  await expect(avancar(c, plano.dados, true, url)).rejects.toThrow("perdida");
  t.contacts.throwOnError.mockResolvedValue({ data: [{ ...pessoa, updated_at: nova }] });
  await expect(avancar(c, plano.dados, false, url)).rejects.toThrow(
    /pode ter sido.*Confira os registros/,
  );
  await expect(avancar(c, plano.dados, true, url)).rejects.toThrow(
    "Os dados mudaram. Peça uma nova revisão.",
  );
  expect(criar).toHaveBeenCalledTimes(1);
});

it("avisa sobre possível gravação se a releitura falhar após o POST", async () => {
  const { c, tabelas: t } = ambiente();
  const plano = await revisao({ ...comercial, passos: [comercial.passos[1]!] });
  t.idempotency_keys.throwOnError.mockResolvedValue({ data: null });
  vi.mocked(criar).mockResolvedValueOnce(
    Response.json({ data: { task: { id: randomUUID() } } }, { status: 201 }),
  );
  t.crm_tasks.throwOnError
    .mockResolvedValueOnce({ data: [] })
    .mockResolvedValueOnce({ data: null });
  await expect(avancar(c, plano.dados, true, url)).rejects.toThrow(
    /pode ter sido.*Confira os registros/,
  );
  expect(criar).toHaveBeenCalledTimes(1);
});

it("seleção por etiqueta usa o nome do perfil e recusa apelido privado ou identificador técnico", async () => {
  const {
    tabelas: { contacts },
  } = ambiente();
  const pedido: PedidoDePlano = {
    ...comercial,
    publico: { por: "etiqueta", etiqueta: "oficina", dia_do_cadastro: null },
  };
  const semNome = { ...pessoa, name: null, display_name: "12345@s.whatsapp.net" };
  contacts.throwOnError
    .mockResolvedValueOnce({
      data: [{ ...semNome, display_name: "Alba", address_book_name: "Apelido privado" }],
    })
    .mockResolvedValueOnce({ data: [{ ...semNome, address_book_name: "Apelido privado" }] })
    .mockResolvedValueOnce({ data: [semNome] });
  const p = await revisao(pedido);
  expect(p.dados.passos[0]).toMatchObject({ contato: { nome: "Alba" } });
  expect(JSON.stringify(p)).not.toContain("Apelido privado");
  expect((await propor(pedido)).plano).toBeUndefined();
  expect((await propor(pedido)).plano).toBeUndefined();
  expect(contacts.select).toHaveBeenCalledWith("id,name,display_name,updated_at");
});

it("distingue responsáveis e preserva a execução de uma reposição na retomada", async () => {
  const { c, tabelas } = ambiente();
  const p = (await revisao(comercial)).dados.passos[1];
  if (p?.tipo !== "tarefa") throw Error("Faltou a tarefa");
  const responsavel = { id: randomUUID(), nome: "Vendedora" };
  const delegada = { ...p, responsavel };
  expect(corpoDaTarefa(c.usuario, delegada, aberto.id).assigned_to).toBe(responsavel.id);
  expect(chaveDeCriacao(c, delegada, aberto.id)).not.toBe(chaveDeCriacao(c, p, aberto.id));
  const reposicao = {
    regra: regra.id,
    nomeRegra: regra.name,
    versaoRegra: original,
    execucao: randomUUID(),
    evento: randomUUID(),
    em: original,
    negocio: aberto.id,
    titulo: aberto.title,
    versao: original,
    funil: funil.id,
    etapa: etapa.id,
    busca: { regra: regra.name, contato: pessoa.name },
  };
  const recuperar = { ...delegada, reposicao };
  tabelas.idempotency_keys.throwOnError.mockClear();
  expect(await geracoesDoPlano(c, [recuperar])).toBeUndefined();
  expect(tabelas.idempotency_keys.throwOnError).not.toHaveBeenCalled();
  expect(chaveDeCriacao(c, recuperar, aberto.id, randomUUID())).toBe(
    chaveDoPasso(org, "reposicao", reposicao.execucao),
  );
});
