// @vitest-environment node
import { reunirGrupos } from "./grupos-do-objetivo";
import { membrosDaEquipe } from "../fila-do-operador";
import { integrarRevisao } from "./integrar";
import { randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";
import { POST as abrir } from "@/app/api/v1/leads/route";
import { POST as mover } from "@/app/api/v1/leads/[id]/move/route";
import { POST as tarefa } from "@/app/api/v1/tasks/route";
import { audit } from "@/lib/audit";
import { pedidoComposto, prepararObjetivo, objetivoPorGrupos } from "./objetivo-do-operador";
import { catalogoDoOperador } from "./catalogo-do-operador";
import { operacoes, preparacao } from "./operacoes-revisaveis";
import { avancar, revisarPendentes } from "./executar-plano";
import { planoValido } from "../assinatura-do-plano";
import { assistenteHabilitado } from "../habilitado";
import type { ContextoPlano } from "./preparar-plano";
import type { PessoaDoPedido, Plano } from "./plano";

vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 3).toString("base64") } }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/app/api/v1/leads/route", () => ({ POST: vi.fn() }));
vi.mock("@/app/api/v1/leads/[id]/move/route", () => ({ POST: vi.fn() }));
vi.mock("@/app/api/v1/tasks/route", () => ({ POST: vi.fn() }));
vi.mock("./catalogo-do-operador", () => ({ catalogoDoOperador: vi.fn() }));
vi.mock("../habilitado", () => ({ assistenteHabilitado: vi.fn() }));

const org = randomUUID(),
  usuario = randomUUID(),
  requestId = randomUUID();
const instante = "2026-12-01T00:00:00.000Z";
const url = "http://localhost/api/v1/assistente-gerencial/plano";
const joana: PessoaDoPedido = {
  nome: "Joana",
  telefone: null,
  email: "joana@example.test",
  se_ausente: "perguntar",
};
const marcos: PessoaDoPedido = {
  nome: "Marcos",
  telefone: "+5511999990001",
  email: null,
  se_ausente: "cadastrar",
};
const bia: PessoaDoPedido = {
  nome: "Bia",
  telefone: null,
  email: "bia@example.test",
  se_ausente: "cadastrar",
};
const funil = randomUUID(),
  etapa = randomUUID(),
  anterior = randomUUID(),
  cliente = randomUUID();
const negocio = {
  tipo: "negocio",
  titulo: "Feira",
  funil: "Comercial",
  etapa: "Orçamento",
  mover_se_aberto: true,
};
const ligar = { tipo: "tarefa", titulo: "Ligar", dia: "2099-05-09", hora: "10:00" };
type Linha = Record<string, unknown>;
let banco: Record<string, Linha[]>, c: ContextoPlano;
const rpc = vi.fn(async (_nome: string, _args: Linha) => ({ error: null }));
function linha(o: Linha) {
  return { id: randomUUID(), organization_id: org, updated_at: instante, ...o };
}
function contato(o: Linha) {
  return linha({
    is_personal: false,
    is_merged_into: null,
    is_anonymized: false,
    email_normalized: typeof o.email === "string" ? o.email.toLowerCase() : null,
    ...o,
  });
}

// Exercita o handler real de criação. Qualquer leitura de conversa ou mensagem falha.
function from(tabela: string) {
  const linhas = banco[tabela];
  if (!linhas) throw Error(tabela);
  let resultado = linhas;
  let unica = false;
  const resposta = () => ({ data: unica ? (resultado[0] ?? null) : resultado, error: null });
  const q = {
    select: () => q,
    order: () => q,
    eq: (k: string, v: unknown) => {
      resultado = resultado.filter((r) => r[k] === v);
      return q;
    },
    is: (k: string, v: unknown) => q.eq(k, v),
    in: (k: string, v: unknown[]) => {
      resultado = resultado.filter((r) => v.includes(r[k]));
      return q;
    },
    gt: (k: string, v: string) => {
      resultado = resultado.filter((r) => String(r[k]) > v);
      return q;
    },
    ilike: (k: string, v: string) => {
      resultado = resultado.filter((r) => String(r[k]).toLowerCase() === v.toLowerCase());
      return q;
    },
    limit: (n: number) => {
      resultado = resultado.slice(0, n);
      return q;
    },
    single: () => {
      unica = true;
      return q;
    },
    maybeSingle: () => {
      unica = true;
      return q;
    },
    throwOnError: resposta,
    then: (ok: (r: ReturnType<typeof resposta>) => void) => ok(resposta()),
    insert: (r: Linha) => {
      expect(tabela).toBe("contacts");
      expect(r.organization_id).toBe(org);
      expect(r.created_by_user_id).toBe(usuario);
      expect(r.id).toBeTruthy();
      expect(linhas.some((x) => x.id === r.id)).toBe(false);
      resultado = [contato(r)];
      linhas.push(...resultado);
      return q;
    },
  };
  return q;
}
beforeEach(() => {
  vi.clearAllMocks();
  banco = {
    organizations: [{ id: org, country: "BR" }],
    contacts: [contato({ id: cliente, name: "Joana", email: joana.email })],
    crm_pipelines: [linha({ id: funil, name: "Comercial", is_archived: false })],
    crm_stages: [
      linha({
        id: etapa,
        name: "Orçamento",
        pipeline_id: funil,
        is_archived: false,
        is_lost: false,
        is_won: false,
      }),
      linha({ id: anterior, name: "Entrada", pipeline_id: funil }),
    ],
    crm_leads: [
      linha({
        title: "Anterior",
        contact_id: cliente,
        pipeline_id: funil,
        stage_id: anterior,
        status: "open",
        owner_user_id: usuario,
      }),
    ],
    crm_tasks: [],
    automation_rules: [],
    followup_flow_pointers: [],
    idempotency_keys: [],
  };
  c = { org, usuario, requestId, db: { from, rpc } as unknown as ContextoPlano["db"] };
  vi.mocked(createClient).mockResolvedValue(c.db);
  vi.mocked(assistenteHabilitado).mockResolvedValue(true);
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: org, role: "manager" },
    user: { id: usuario },
  } as never);
  vi.mocked(catalogoDoOperador).mockResolvedValue(
    operacoes.map((o) => ({
      ...o,
      operacao: o.nome,
      efeito: o.nome,
      preparar_com: preparacao[o.id],
    })),
  );
  vi.mocked(abrir).mockImplementation(async (req) => {
    const r = linha({ ...(await req.json()), status: "open" });
    banco.crm_leads!.push(r);
    return Response.json({ data: { id: r.id } }, { status: 201 });
  });
  vi.mocked(mover).mockImplementation(async (req, ctx) => {
    const { id } = await ctx.params;
    const alvo = banco.crm_leads!.find((r) => r.id === id);
    const dados = await req.json();
    expect(dados.expected_updated_at).toBe(alvo!.updated_at);
    alvo!.stage_id = dados.stage_id;
    return Response.json({ data: alvo });
  });
  vi.mocked(tarefa).mockImplementation(async (req) => {
    const r = linha({ ...(await req.json()), created_by: usuario, status: "pending" });
    banco.crm_tasks!.push(r);
    return Response.json({ data: { task: { id: r.id } } }, { status: 201 });
  });
});

async function propor(
  pessoas: PessoaDoPedido[],
  passos: unknown[] = [negocio, ligar],
  fuso = "America/Sao_Paulo",
) {
  const pedido = pedidoComposto.parse({
    objetivo: "Organizar os contatos da feira",
    comercial: { publico: { por: "pessoas", pessoas }, passos },
    cadastros: null,
    atendimentos: null,
  });
  return prepararObjetivo(c, "/app/agenda", fuso, pedido);
}
async function confirmar(p: Plano) {
  expect(planoValido(integrarRevisao(p), org, usuario)).toBe(true);
  await revisarPendentes(c, p.dados, false);
  return avancar(c, p.dados, true, url);
}
it("liga os recibos de três pessoas aos cartões certos e retoma uma resposta perdida sem outra ficha", async () => {
  const [inicial] = await propor([marcos, joana, bia]);
  expect(inicial!.dados.passos.map((p) => p.tipo)).toEqual(
    Array(3).fill(["ficha", "negocio", "tarefa"]).flat(),
  );
  expect(banco.contacts).toHaveLength(1);
  expect(banco.crm_tasks).toHaveLength(0);
  expect(inicial!.dados.passos[4]).toMatchObject({ responsavel: { id: usuario } });
  const gravado = await confirmar(inicial!);
  await revisarPendentes(c, inicial!.dados, true, true);
  let plano = await avancar(c, inicial!.dados, false, url);
  expect(plano.dados.conferidos).toEqual(gravado.dados.conferidos);
  await expect(confirmar(inicial!)).rejects.toThrow("mudaram");
  for (let i = 1; i < 9; i++) plano = await confirmar(plano);
  expect(banco.contacts).toHaveLength(3);
  expect(banco.crm_leads).toHaveLength(3);
  expect(banco.crm_tasks).toHaveLength(3);
  expect(abrir).toHaveBeenCalledTimes(2);
  expect(mover).toHaveBeenCalledOnce();
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(audit).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "contact.created",
      actorUserId: usuario,
      organizationId: org,
    }),
  );
  for (let i = 0; i < 9; i += 3) {
    const [f, n, t] = plano.dados.conferidos.slice(i, i + 3);
    expect(banco.crm_leads).toContainEqual(
      expect.objectContaining({ id: n!.id, contact_id: f!.id, stage_id: etapa }),
    );
    expect(banco.crm_tasks).toContainEqual(
      expect.objectContaining({
        id: t!.id,
        contact_id: f!.id,
        lead_id: n!.id,
        assigned_to: usuario,
        due_date: "2099-05-09T13:00:00.000Z",
      }),
    );
  }
});
it("reaproveita por telefone equivalente, confere o fuso e não cria cartão para tarefa isolada", async () => {
  banco.contacts!.push(contato({ name: "Marcos", phone_number: "+551199990001" }));
  const [p] = await propor([marcos], [ligar], "America/Manaus");
  const feito = await confirmar(await confirmar(p!));
  expect(feito.dados.conferidos[0]?.id).toBe(banco.contacts![1]!.id);
  expect(banco.crm_tasks![0]).toMatchObject({
    lead_id: null,
    due_date: "2099-05-09T14:00:00.000Z",
  });
  expect(abrir).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
});
it("recusa identificadores conflitantes, homônimos e dados faltantes sem iniciar o lote", async () => {
  banco.contacts!.push(contato({ name: "Joana", phone_number: marcos.telefone }));
  await expect(propor([bia, { ...joana, telefone: marcos.telefone }])).rejects.toThrow(
    "mesma ficha",
  );
  await expect(propor([{ ...joana, email: null }])).rejects.toThrow("Joana");
  await expect(propor([joana, { ...bia, email: null }])).rejects.toThrow("Bia");
  await expect(propor([joana, joana])).rejects.toThrow("repetidos");
  await expect(propor([{ ...bia, se_ausente: "perguntar" }])).rejects.toThrow("novo cadastro");
  expect(rpc).not.toHaveBeenCalled();
  expect(abrir).not.toHaveBeenCalled();
});
it.each([
  { is_personal: true },
  { is_anonymized: true },
  { is_merged_into: randomUUID() },
  { organization_id: randomUUID() },
])("ignora cadastro fora do alcance %j", async (extra) => {
  Object.assign(banco.contacts![0]!, extra);
  await expect(propor([joana])).rejects.toThrow("Não encontrei");
});
it("barra ficha alterada, permissão perdida, módulo desligado e disparo entre revisão e clique", async () => {
  const [p] = await propor([joana, marcos]);
  banco.contacts![0]!.updated_at = "2026-12-02T00:00:00Z";
  await expect(confirmar(p!)).rejects.toThrow("mudaram");
  banco.contacts![0]!.updated_at = instante;
  vi.mocked(requireRole).mockResolvedValueOnce({ ok: false } as never);
  await expect(confirmar(p!)).rejects.toThrow("permissão");
  const [novo] = await propor([marcos]);
  vi.mocked(assistenteHabilitado).mockResolvedValueOnce(false);
  await expect(confirmar(novo!)).rejects.toThrow("desligado");
  banco.followup_flow_pointers!.push(
    linha({ status: "active", "trigger_config->>kind": "stage_change" }),
  );
  await expect(confirmar(novo!)).rejects.toThrow("disparar");
  expect(banco.contacts).toHaveLength(1);
});
it("mantém a ficha isolada sem mensagem e exige nova revisão se outro contato tomar o identificador", async () => {
  const [p] = await propor([bia], []);
  banco.contacts!.push(contato({ name: bia.nome, email: bia.email }));
  await expect(confirmar(p!)).rejects.toThrow("mudaram");
  await expect(avancar(c, p!.dados, false, url)).rejects.toThrow("confirmar a ficha");
  const [novo] = await propor([marcos], []);
  expect((await confirmar(novo!)).dados.conferidos).toHaveLength(1);
  expect(rpc.mock.calls.map(([, args]) => args.p_event_type)).toEqual(["contact.created"]);
  expect(abrir).not.toHaveBeenCalled();
  expect(tarefa).not.toHaveBeenCalled();
});

it("não usa só o nome de um cliente existente para um novo cadastro", async () => {
  await expect(propor([{ ...joana, email: null, se_ausente: "cadastrar" }])).rejects.toThrow(
    "Joana",
  );
  expect(rpc).not.toHaveBeenCalled();
});

it("separa revisões mantendo cada dependência no mesmo grupo e detecta repetição entre grupos", async () => {
  const pessoas = Array.from({ length: 5 }, (_, i) => ({
    ...bia,
    nome: "Cliente " + i,
    email: "cliente" + i + "@example.test",
  }));
  const planos = await propor(pessoas);
  expect(planos.map((p) => p.dados.passos.length)).toEqual([12, 3]);
  for (const plano of planos) {
    for (const [i, passo] of plano.dados.passos.entries()) {
      if (passo.tipo === "tarefa") expect(passo.negocio).toBe(i - 1);
    }
  }
  await expect(propor([...pessoas, pessoas[0]!])).rejects.toThrow("repetidos");
  expect(rpc).not.toHaveBeenCalled();
});

it("recusa suporte em leitura, automação de contato e recibo de outra ficha antes da gravação seguinte", async () => {
  const [p] = await propor([marcos]);
  vi.mocked(requireSupportWrite).mockResolvedValueOnce(
    fail("forbidden", "Somente leitura.", 403, { requestId }),
  );
  await expect(confirmar(p!)).rejects.toThrow("permissão");
  banco.automation_rules!.push(linha({ is_active: true, trigger_event: "contact.created" }));
  await expect(confirmar(p!)).rejects.toThrow("disparar");
  expect(banco.contacts).toHaveLength(1);
  banco.automation_rules!.length = 0;
  const salvo = await confirmar(p!);
  const recebido = integrarRevisao(salvo);
  expect(planoValido(recebido, org, usuario)).toBe(true);
  recebido.dados.conferidos[0]!.id = cliente;
  expect(planoValido(recebido, org, usuario)).toBe(false);
  salvo.dados.conferidos[0]!.id = cliente;
  await expect(avancar(c, salvo.dados, true, url)).rejects.toThrow("mudaram");
  expect(abrir).not.toHaveBeenCalled();
  expect(tarefa).not.toHaveBeenCalled();
});

vi.mock("../fila-do-operador", () => ({ membrosDaEquipe: vi.fn() }));
vi.mock("./fila-do-operador", () => ({
  membrosDaEquipe: (...args: Parameters<typeof membrosDaEquipe>) => membrosDaEquipe(...args),
}));

const usar = { tipo: "usar_negocio", funil: "Comercial" };
const vendedor = { user_id: randomUUID(), full_name: "Amanda Nunes" };
const paraVendedor = { ...ligar, para_vendedor: true };

function prepararEquipe() {
  vi.mocked(membrosDaEquipe).mockResolvedValue([vendedor]);
  Object.assign(banco.crm_stages![1]!, { is_archived: false, is_lost: false, is_won: false });
  banco.crm_leads![0]!.owner_user_id = vendedor.user_id;
}

it("usa o cartão existente e cria a tarefa para seu vendedor sem mover nem abrir outro", async () => {
  prepararEquipe();
  const [inicial] = await propor([joana], [usar, paraVendedor]);
  expect(inicial!.dados.passos[2]).toMatchObject({
    tipo: "tarefa",
    responsavel: { id: vendedor.user_id, nome: vendedor.full_name },
    negocio: 1,
  });
  let plano = inicial!;
  for (let i = 0; i < 3; i++) plano = await confirmar(plano);
  expect(banco.crm_tasks).toMatchObject([
    { assigned_to: vendedor.user_id, lead_id: banco.crm_leads![0]!.id },
  ]);
  expect(mover).not.toHaveBeenCalled();
  expect(abrir).not.toHaveBeenCalled();
});

it("mantém a escolha explícita do responsável sem depender do vendedor", async () => {
  prepararEquipe();
  const [inicial] = await propor([joana], [{ ...ligar, responsavel: vendedor.full_name }]);
  await confirmar(await confirmar(inicial!));
  expect(banco.crm_tasks).toMatchObject([{ assigned_to: vendedor.user_id, lead_id: null }]);
});

it("recusa o primeiro passo se o nome do destinatário passar a ser ambíguo", async () => {
  prepararEquipe();
  const [inicial] = await propor([marcos], [{ ...ligar, responsavel: vendedor.full_name }]);
  vi.mocked(membrosDaEquipe).mockResolvedValue([vendedor, { ...vendedor, user_id: randomUUID() }]);
  await expect(confirmar(inicial!)).rejects.toThrow();
  expect(tarefa).not.toHaveBeenCalled();
  expect(banco.contacts).toHaveLength(1);
});

it("bloqueia o repasse se o vendedor sair da equipe entre a revisão e a gravação", async () => {
  prepararEquipe();
  const [inicial] = await propor([joana], [usar, paraVendedor]);
  const pronto = await confirmar(await confirmar(inicial!));
  vi.mocked(membrosDaEquipe).mockResolvedValue([]);
  await expect(confirmar(pronto)).rejects.toThrow();
  expect(tarefa).not.toHaveBeenCalled();
});

it("não troca o destinatário aprovado quando o cartão muda de dono", async () => {
  prepararEquipe();
  const [inicial] = await propor([joana], [usar, paraVendedor]);
  const pronto = await confirmar(await confirmar(inicial!));
  banco.crm_leads![0]!.owner_user_id = usuario;
  await expect(confirmar(pronto)).rejects.toThrow();
  expect(tarefa).not.toHaveBeenCalled();
});

it("recusa a tarefa sem vendedor, sem vínculo ou com dois destinatários", async () => {
  prepararEquipe();
  banco.crm_leads![0]!.owner_user_id = null;
  await expect(propor([joana], [usar, paraVendedor])).rejects.toThrow(/vendedor/);
  await expect(propor([joana], [paraVendedor])).rejects.toThrow(/vendedor/);
  await expect(
    propor([joana], [usar, { ...paraVendedor, responsavel: vendedor.full_name }]),
  ).rejects.toThrow(/único/);
  banco.crm_leads = [];
  await expect(propor([joana], [usar, ligar])).rejects.toThrow(/negócio aberto/);
  expect(abrir).not.toHaveBeenCalled();
});

it("retém ordem, prazos e vínculos de grupos com pedidos paralelos e contatos distintos", async () => {
  const a = await propor([marcos]);
  const b = await propor([bia], [negocio, { ...ligar, hora: "11:00" }]);
  const grupos = reunirGrupos(
    new Map([
      [2, b],
      [1, a],
    ]),
  );
  expect(grupos).toEqual([...a, ...b]);
  for (const g of grupos) expect(g.dados.passos[2]).toMatchObject({ tipo: "tarefa", negocio: 1 });
  const outra = await propor([marcos], [ligar]);
  expect(() =>
    reunirGrupos(
      new Map([
        [1, a],
        [2, outra],
      ]),
    ),
  ).toThrow(/mesmo contato/);
  expect(() =>
    reunirGrupos(
      new Map([
        [1, a],
        [2, [{ dados: { ...b[0]!.dados, org: randomUUID() } }]],
      ]),
    ),
  ).toThrow();
});

it("prepara grupos diferentes juntos e recusa sobreposição antes de gravar", async () => {
  prepararEquipe();
  const grupo = (pessoa: PessoaDoPedido, passos: unknown[]) => ({
    publico: { por: "pessoas", pessoas: [pessoa] },
    passos,
  });
  const preparar = (grupos: unknown[]) => {
    const p = objetivoPorGrupos.parse({
      objetivo: "Separar os retornos",
      grupos_comerciais: grupos,
      cadastros: null,
      atendimentos: null,
    });
    return prepararObjetivo(c, "/app/tasks", "UTC", { ...p, comercial: p.grupos_comerciais });
  };
  const primeiro = grupo(joana, [usar, paraVendedor]);
  const segundo = grupo(bia, [negocio, ligar]);
  const planos = await preparar([primeiro, segundo]);
  expect(planos).toHaveLength(2);
  expect(planos[0]!.dados.passos[2]).toMatchObject({
    tipo: "tarefa",
    negocio: 1,
    responsavel: { id: vendedor.user_id },
  });
  expect(planos[1]!.dados.passos[2]).not.toHaveProperty("responsavel");
  await expect(preparar([primeiro, grupo(joana, [ligar])])).rejects.toThrow(/repetidos/);
  await expect(preparar([primeiro, grupo(bia, [usar, paraVendedor])])).rejects.toThrow();
  expect(tarefa).not.toHaveBeenCalled();
  expect(abrir).not.toHaveBeenCalled();
});

it("combina campos distintos na mesma ficha e rejeita duas correções do mesmo campo", async () => {
  banco.contacts![0]!.display_name = null;
  const proporCorrecao = (passos: unknown[]) =>
    prepararObjetivo(
      c,
      "/app/contacts",
      "UTC",
      pedidoComposto.parse({
        objetivo: "Corrigir cadastro na feira",
        comercial: { publico: { por: "nomes", nomes: ["Joana"] }, passos },
        cadastros: null,
        atendimentos: null,
      }),
    );
  const nome = { tipo: "tratamento", depois: "Jô" };
  const email = { tipo: "tratamento", campo: "email", depois: "jo@example.test" };
  const [plano] = await proporCorrecao([nome, email]);
  expect(plano!.dados.passos).toMatchObject([
    { ...nome, contato: { id: cliente } },
    { ...email, contato: { id: cliente } },
  ]);
  await expect(
    proporCorrecao([nome, { ...nome, campo: "display_name", depois: "Jojô" }]),
  ).rejects.toThrow("repetidos");
  await expect(proporCorrecao([email, { ...email, depois: "outra@example.test" }])).rejects.toThrow(
    "repetidos",
  );
  expect(banco.contacts![0]).toMatchObject({ email: joana.email, display_name: null });
  expect(rpc).not.toHaveBeenCalled();
});
