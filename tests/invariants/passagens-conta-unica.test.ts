/**
 * PASSAGEM PARA PESSOA TEM UMA CONTA SÓ (migration 9799).
 *
 * Uso lia o evento, Atrito a atividade do negócio e Evolução o aviso somado ao
 * evento: três números para o mesmo fato. A definição agora é uma: uma por
 * linha do registro `passagens_de_atendimento`.
 *
 * As três passagens da organização A são semeadas para separar as fontes: a primeira
 * está também no evento, no aviso e na atividade; as outras duas só no registro. Quem
 * voltar a contar qualquer fonte antiga recebe 1 onde o certo é 3.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  TITULO_RISCO_NO_TETO,
  TITULO_URGENCIA_NO_TETO,
} from "@/lib/agent-engine/agent/fim/titulos-do-teto";

import { sql } from "./psql-transporte";

const ORG_A = randomUUID();
const ORG_B = randomUUID();
const ORG_SO_ANTIGA = randomUUID();
const ORG_NOVA = randomUUID();
/** Modo de visibilidade padrão: o atendente não vê a conversa do colega. */
const ORG_PADRAO = randomUUID();
const ORG_PESSOAL = randomUUID();
const ORGS = [ORG_A, ORG_B, ORG_SO_ANTIGA, ORG_NOVA, ORG_PADRAO, ORG_PESSOAL];
const USUARIO_A = randomUUID();
const ATENDENTE = randomUUID();
const COLEGA = randomUUID();
const DESDE = "2026-08-01T00:00:00Z";
const ATE = "2026-09-01T00:00:00Z";
const PRIMEIRA = "2026-08-01T10:00:00Z";
const CRIADO_EM_DA_TERCEIRA = "2026-08-20T15:00:00Z";
const ASSINATURAS = [
  "public.fn_passagens_para_pessoa(uuid, timestamptz, timestamptz)",
  "public.fn_passagens_registro_desde(uuid, timestamptz, timestamptz)",
];

interface Passagens {
  total: number;
  por_dia: Record<string, number>;
  registro_desde: string | null;
}

function ultimaLinha(saida: string): string {
  return saida.split("\n").filter(Boolean).at(-1) ?? "";
}

let prefixo = "";
/** Roda as consultas de `fn` como a pessoa (RLS valendo). */
function como<T>(pessoa: string, fn: () => T): T {
  prefixo = `set role authenticated; select set_config('request.jwt.claims', '{"sub":"${pessoa}","role":"authenticated"}', false);`;
  try {
    return fn();
  } finally {
    prefixo = "";
  }
}

function json<T>(expressao: string, sessao = prefixo): T {
  return JSON.parse(ultimaLinha(sql(`${sessao}\nselect (${expressao})::text;`))) as T;
}
const passagens = (org: string, desde: string, ate: string) =>
  json<Passagens>(`public.fn_passagens_para_pessoa('${org}', '${desde}', '${ate}')`);
const usoDeIa = (org: string, desde: string, ate: string) =>
  json<{ handoffs: Record<string, number>; passagens_registro_desde: string | null }>(
    `public.fn_uso_de_ia('${org}', '${desde}', '${ate}')`,
  );
const atrito = (org: string, desde: string, ate: string) =>
  json<{ cliente: { pedidos_de_humano: number; passagens_registro_desde: string | null } }>(
    `public.fn_atrito_metrics('${org}', '${desde}', '${ate}')`,
  );
const podeExecutar = (papel: string) =>
  ASSINATURAS.map(
    (f) => ultimaLinha(sql(`select has_function_privilege('${papel}', '${f}', 'execute');`)) === "t",
  );
const registroDesde = (org: string, desde: string, ate: string) =>
  json<string | null>(
    `coalesce(to_jsonb(public.fn_passagens_registro_desde('${org}', '${desde}', '${ate}')), 'null')`,
  );

/** Contato + conversa próprios (sem negócio) e uma passagem por data. */
function semearPassagens(org: string, datas: string[], responsavel?: string): { contato: string; conversa: string } {
  const [sessao, contato, conversa] = [randomUUID(), randomUUID(), randomUUID()];
  sql(`
    insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
      values ('${sessao}', '${org}', 'passagens-${sessao}', '\\x00'::bytea);
    insert into contacts (id, organization_id, display_name) values ('${contato}', '${org}', 'Contato');
    insert into conversations (id, organization_id, contact_id, channel_session_id, assigned_to_user_id)
      values ('${conversa}', '${org}', '${contato}', '${sessao}', ${responsavel ? `'${responsavel}'` : "null"});
    insert into passagens_de_atendimento
      (organization_id, contact_id, conversation_id, motor, origem, motivo_codigo, body, criado_em) values
      ${datas
        .map((em) => `('${org}', '${contato}', '${conversa}', 'engine', 'pedido_explicito', 'requested_human', 'resumo', '${em}')`)
        .join(", ")};
  `);
  return { contato, conversa };
}

const aviso = (org: string, titulo: string, em: string) =>
  sql(`insert into agent_inbox_items (organization_id, kind, severity, title, created_at)
       values ('${org}', 'handoff', 'critical', '${titulo}', '${em}');`);

const evento = (org: string, em: string) =>
  sql(`insert into event_log (organization_id, event_type, entity_kind, created_at)
       values ('${org}', 'ai.handoff_triggered', 'conversation', '${em}');`);

beforeAll(() => {
  sql(`
    insert into auth.users (id, email) values
      ${[USUARIO_A, ATENDENTE, COLEGA].map((u) => `('${u}', 'passagens-${u}@invariant.test')`).join(", ")};
    insert into organizations (id, slug, legal_name, display_name) values
      ${ORGS.map((o) => `('${o}', 'passagens-${o}', 'Passagens', 'Passagens')`).join(", ")};
    insert into user_organizations (user_id, organization_id, role, accepted_at)
      values ('${USUARIO_A}', '${ORG_A}', 'manager', now()),
             ('${ATENDENTE}', '${ORG_PADRAO}', 'agent', now()),
             ('${COLEGA}', '${ORG_PADRAO}', 'agent', now()),
             ('${USUARIO_A}', '${ORG_PESSOAL}', 'manager', now()),
             ('${ATENDENTE}', '${ORG_PESSOAL}', 'agent', now());
  `);

  const { contato, conversa } = semearPassagens(ORG_A, [PRIMEIRA]);
  semearPassagens(ORG_A, ["2026-08-10T23:30:00Z", CRIADO_EM_DA_TERCEIRA]);

  // A primeira passagem nos outros três lugares, como o produto grava: a atividade e o
  // evento instantes ANTES da linha do registro, o aviso logo depois.
  const [funil, etapa, negocio] = [randomUUID(), randomUUID(), randomUUID()];
  sql(`
    insert into crm_pipelines (id, organization_id, name, slug)
      values ('${funil}', '${ORG_A}', 'Passagens', 'passagens-inv');
    insert into crm_stages (id, organization_id, pipeline_id, name, slug, position)
      values ('${etapa}', '${ORG_A}', '${funil}', 'Novo', 'novo', 1000);
    insert into crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title)
      values ('${negocio}', '${ORG_A}', '${funil}', '${etapa}', '${contato}', 'Negócio');
    insert into crm_lead_activities (organization_id, lead_id, source_module, type, performed_at)
      values ('${ORG_A}', '${negocio}', 'ai', 'handoff_triggered', '2026-08-01T09:59:57Z');
    insert into agent_inbox_items (organization_id, kind, severity, title, ref_kind, ref_id, created_at)
      values ('${ORG_A}', 'handoff', 'critical', 'Assumir', 'conversation', '${conversa}', '2026-08-01T10:00:01Z');
  `);
  evento(ORG_A, "2026-08-01T09:59:58Z");
  // Sinal de antes do registro existir.
  evento(ORG_A, "2026-07-10T12:00:00Z");

  semearPassagens(ORG_B, [1, 2, 3, 4, 5].map((d) => `2026-08-0${d}T12:00:00Z`));
  evento(ORG_SO_ANTIGA, "2026-08-05T12:00:00Z");

  // A primeira passagem é do colega; a do atendente veio depois. O evento sem conversa é
  // legível por qualquer pessoa da organização.
  semearPassagens(ORG_PADRAO, [PRIMEIRA], COLEGA);
  semearPassagens(ORG_PADRAO, ["2026-08-15T12:00:00Z"], ATENDENTE);
  evento(ORG_PADRAO, "2026-08-01T09:59:58Z");
  evento(ORG_PADRAO, "2026-07-10T12:00:00Z");
});

afterAll(() => {
  sql(`
    delete from organizations where id in (${ORGS.map((o) => `'${o}'`).join(", ")});
    delete from auth.users where id in ('${USUARIO_A}', '${ATENDENTE}', '${COLEGA}');
  `);
});

describe("uma por linha do registro", () => {
  it("uma passagem conta uma vez, mesmo gravada em quatro lugares", () => {
    expect(passagens(ORG_A, DESDE, ATE).total).toBe(3);
  });

  it("os dias são UTC e somam o total", () => {
    expect(passagens(ORG_A, DESDE, ATE).por_dia).toEqual({
      "2026-08-01": 1,
      "2026-08-10": 1,
      "2026-08-20": 1,
    });
  });

  it("Uso e Atrito dão o mesmo total da função", () => {
    const uso = usoDeIa(ORG_A, DESDE, ATE);
    expect(Object.values(uso.handoffs).reduce((s, n) => s + n, 0)).toBe(3);
    expect(atrito(ORG_A, DESDE, ATE).cliente.pedidos_de_humano).toBe(3);
  });

  it("o fim da janela é exclusivo", () => {
    expect(passagens(ORG_A, DESDE, CRIADO_EM_DA_TERCEIRA).total).toBe(2);
  });

  it("em Uso o fim da janela continua inclusivo", () => {
    const uso = usoDeIa(ORG_A, DESDE, CRIADO_EM_DA_TERCEIRA);
    expect(Object.values(uso.handoffs).reduce((s, n) => s + n, 0)).toBe(3);
  });

  it("período sem passagem devolve zero e nenhum dia", () => {
    expect(passagens(ORG_A, "2026-06-01T00:00:00Z", "2026-06-30T00:00:00Z")).toEqual({
      total: 0,
      por_dia: {},
      registro_desde: null,
    });
  });
});

describe("desde quando a conta vale", () => {
  it("sinal antigo antes do primeiro registro avisa desde quando vale, nas três funções", () => {
    const desde = "2026-07-01T00:00:00Z";
    const esperado = Date.parse(PRIMEIRA);
    const r = passagens(ORG_A, desde, ATE);
    expect(r.registro_desde).toMatch(/^2026-08-01/);
    expect(Date.parse(r.registro_desde!)).toBe(esperado);
    expect(Date.parse(usoDeIa(ORG_A, desde, ATE).passagens_registro_desde!)).toBe(esperado);
    expect(Date.parse(atrito(ORG_A, desde, ATE).cliente.passagens_registro_desde!)).toBe(esperado);
  });

  it("sem sinal antigo não há aviso", () => {
    expect(passagens(ORG_A, DESDE, ATE).registro_desde).toBeNull();
    expect(usoDeIa(ORG_A, DESDE, ATE).passagens_registro_desde).toBeNull();
    expect(atrito(ORG_A, DESDE, ATE).cliente.passagens_registro_desde).toBeNull();
  });

  it("só sinal antigo e nenhum registro: o período inteiro é anterior", () => {
    const r = passagens(ORG_SO_ANTIGA, DESDE, ATE);
    expect(r.total).toBe(0);
    expect(Date.parse(r.registro_desde!)).toBe(Date.parse(ATE));
  });

  it("a data é da empresa: o atendente que não vê a passagem do colega recebe a mesma resposta", () => {
    const doAtendente = (desde: string) => como(ATENDENTE, () => passagens(ORG_PADRAO, desde, ATE));
    // A visibilidade segue valendo na conta: ele só conta a dele.
    expect(doAtendente(DESDE).total).toBe(1);
    expect(passagens(ORG_PADRAO, DESDE, ATE).total).toBe(2);

    expect(doAtendente(DESDE).registro_desde).toBeNull();
    expect(Date.parse(doAtendente("2026-07-01T00:00:00Z").registro_desde!)).toBe(Date.parse(PRIMEIRA));
  });

  it.each([TITULO_URGENCIA_NO_TETO, TITULO_RISCO_NO_TETO])(
    "o aviso de resposta retida pelo teto de envio não é passagem: %s",
    (titulo) => {
      aviso(ORG_NOVA, titulo, "2026-08-05T12:00:00Z");
      expect(passagens(ORG_NOVA, DESDE, ATE).registro_desde).toBeNull();
    },
  );

  it("o aviso de passagem de verdade continua contando como sinal antigo", () => {
    aviso(ORG_SO_ANTIGA, "Assumir a conversa", "2026-05-05T12:00:00Z");
    const ate = "2026-06-01T00:00:00Z";
    expect(Date.parse(passagens(ORG_SO_ANTIGA, "2026-05-01T00:00:00Z", ate).registro_desde!)).toBe(
      Date.parse(ate),
    );
  });

  it("empresa sem passagem nenhuma não recebe aviso", () => {
    expect(passagens(ORG_NOVA, DESDE, ATE)).toEqual({ total: 0, por_dia: {}, registro_desde: null });
  });
});

describe("isolamento e acesso", () => {
  it("a pessoa da A vê as três dela", () => {
    expect(como(USUARIO_A, () => passagens(ORG_A, DESDE, ATE)).total).toBe(3);
  });

  it("pessoa da org A que pede a B recebe zero, e a B tem dados", () => {
    expect(como(USUARIO_A, () => passagens(ORG_B, DESDE, ATE)).total).toBe(0);
    expect(passagens(ORG_B, DESDE, ATE).total).toBe(5);
  });

  it("contato pessoal: a passagem dele conta só para quem o marcou (9795)", () => {
    const { contato } = semearPassagens(ORG_PESSOAL, [PRIMEIRA], ATENDENTE);
    const total = (pessoa: string) => como(pessoa, () => passagens(ORG_PESSOAL, DESDE, ATE)).total;
    // Controle: sem a marca, a gestora também conta.
    expect([total(ATENDENTE), total(USUARIO_A)]).toEqual([1, 1]);
    sql(`update contacts set is_personal = true, personal_owner_user_id = '${ATENDENTE}' where id = '${contato}';`);
    expect([total(ATENDENTE), total(USUARIO_A)]).toEqual([1, 0]);
  });

  it("pessoa de outra organização não recebe a data, e o servidor recebe", () => {
    const desde = "2026-07-01T00:00:00Z";
    expect(como(USUARIO_A, () => registroDesde(ORG_PADRAO, desde, ATE))).toBeNull();
    expect(como(USUARIO_A, () => passagens(ORG_PADRAO, desde, ATE)).registro_desde).toBeNull();
    const doServidor = json<string | null>(
      `coalesce(to_jsonb(public.fn_passagens_registro_desde('${ORG_PADRAO}', '${desde}', '${ATE}')), 'null')`,
      `set role service_role; select set_config('request.jwt.claims', '{"role":"service_role"}', false);`,
    );
    expect(Date.parse(doServidor!)).toBe(Date.parse(PRIMEIRA));
  });

  it("anon não executa; quem entrou e o servidor executam", () => {
    expect(podeExecutar("anon")).toEqual([false, false]);
    expect(podeExecutar("authenticated")).toEqual([true, true]);
    expect(podeExecutar("service_role")).toEqual([true, true]);
  });
});
