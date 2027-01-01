import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { moveLeadHandler } from "@/app/api/v1/leads/_handler";
import type * as Audiencia from "@/lib/campanhas/consulta-de-audiencia";
import { hashDoEndereco } from "@/lib/campanhas/exclusoes";
import { selecionarRegrasDoEvento } from "@/lib/automation/engine";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  agendaJornada,
  agendaTipo,
  funilCriar,
  funilEtapas,
  negociosInscrever,
  negociosMover,
  negociosTarefa,
  operacaoMontar,
  retornoFluxo,
  retornoReverter,
} from "@/lib/trabalhadores/operacoes/crm";
import type { CtxOperacao } from "@/lib/trabalhadores/operacoes/tipos";
import { agenteAlterar, agenteCriar, agenteReverter } from "@/lib/trabalhadores/operacoes/agente";
import { grafoDoRetorno } from "@/lib/trabalhadores/operacoes/retorno";
import { temEfeitoDesconhecido } from "@/lib/trabalhadores/propostas/comum";
import { cabeNoMandato } from "@/lib/trabalhadores/propostas/criar";

import { aplicarTudo, bancoDasOperacoes, propor } from "../support/operacoes-pg";

/**
 * As operações do módulo Trabalhadores contra o Postgres real: a prévia, a conferência
 * de novo na hora, a repetição e a fronteira entre empresas. Só o transporte do
 * supabase-js é dublê.
 */

vi.mock("@/lib/audit", async (original) => ({ ...(await original<object>()), audit: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
const pagina = vi.hoisted(() => ({ tamanho: 1000 }));
vi.mock("@/lib/supabase/pagina", async (original) => ({
  ...(await original<object>()),
  get TAMANHO_DA_PAGINA() {
    return pagina.tamanho;
  },
}));
const recusas = vi.hoisted(() => ({ naPlataforma: new Set<string>() }));
vi.mock("@/lib/campanhas/consulta-de-audiencia", async (original) => ({
  ...(await original<typeof Audiencia>()),
  // Pagina por `range`, que o adaptador não fala. A consulta tem teste próprio.
  contatosQueRecusaramMarketingNaPlataforma: async () => recusas.naPlataforma,
}));

if (!process.env.TEST_DB_CONTAINER) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}
const URL_DO_BANCO = `postgresql://postgres:postgres@127.0.0.1:${Number(process.env.TEST_DB_PORT ?? 54329)}/postgres`;
process.env.SUPABASE_DB_URL = URL_DO_BANCO;
// O CAS por `updated_at` compara microssegundos; `Date` só guarda milissegundos.
pg.types.setTypeParser(1184, (v) => v);
// `numeric` chega como número pelo PostgREST; como texto, a posição da etapa concatenaria.
pg.types.setTypeParser(1700, Number);

const pool = new pg.Pool({ connectionString: URL_DO_BANCO, max: 12 });
const admin = bancoDasOperacoes(pool);

async function um<T = Record<string, unknown>>(sql: string, valores: unknown[] = []): Promise<T> {
  const { rows } = await pool.query(sql, valores);
  return rows[0] as T;
}
const contar = async (sql: string, valores: unknown[] = []) => Number((await um<{ n: string }>(`select count(*) n from ${sql}`, valores)).n);

interface Empresa {
  ctx: CtxOperacao;
  org: string;
  pessoa: string;
  colega: string;
  canal: string;
  funil: string;
  etapas: Record<string, string>;
}

let numero = 0;
async function criarEmpresa(nome: string): Promise<Empresa> {
  const [org, pessoa, colega, canal] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()] as [string, string, string, string];
  await pool.query("insert into organizations (id, slug, legal_name, display_name) values ($1, $2, $3, $3)", [org, nome, nome]);
  for (const u of [pessoa, colega]) {
    await pool.query("insert into auth.users (id, email) values ($1, $2)", [u, `${u}@invariant.test`]);
    await pool.query(
      "insert into user_organizations (organization_id, user_id, role, accepted_at) values ($1, $2, 'manager', now())",
      [org, u],
    );
  }
  await pool.query(
    `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
     values ($1, $2, $3, 'WORKING', '\\x00'::bytea)`,
    [canal, org, `op-${nome}`],
  );
  const funil = (await um<{ id: string }>("select id from crm_pipelines where organization_id = $1", [org])).id;
  const { rows } = await pool.query<{ id: string; slug: string }>("select id, slug from crm_stages where pipeline_id = $1", [funil]);
  return {
    org,
    pessoa,
    colega,
    canal,
    funil,
    etapas: Object.fromEntries(rows.map((r) => [r.slug, r.id])),
    ctx: { admin, orgId: org, ator: { userId: pessoa }, requestId: `req-${nome}` },
  };
}

interface Negocio {
  id: string;
  contato: string;
  conversa: string;
}
async function criarNegocio(e: Empresa, etapa = "carrinho_abandonado"): Promise<Negocio> {
  numero += 1;
  const n = { id: randomUUID(), contato: randomUUID(), conversa: randomUUID() };
  await pool.query("insert into contacts (id, organization_id, name, phone_number) values ($1, $2, $3, $4)", [
    n.contato,
    e.org,
    `Cliente ${numero}`,
    `+55119000${String(numero).padStart(5, "0")}`,
  ]);
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group, last_inbound_at)
     values ($1, $2, $3, $4, 'open', false, now() - interval '3 days')`,
    [n.conversa, e.org, n.contato, e.canal],
  );
  await pool.query(
    `insert into crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, status, position_in_stage)
     values ($1, $2, $3, $4, $5, $6, 'open', $7)`,
    [n.id, e.org, e.funil, e.etapas[etapa], n.contato, `Negócio ${numero}`, numero * 1000],
  );
  return n;
}
const criarNegocios = async (e: Empresa, quantos: number) => {
  const lista: Negocio[] = [];
  for (let i = 0; i < quantos; i++) lista.push(await criarNegocio(e));
  return lista;
};
const respondeu = (n: Negocio) =>
  pool.query("update conversations set last_inbound_at = now() where id = $1", [n.conversa]);
const assumiu = (n: Negocio, quem: string) =>
  pool.query("update conversations set assigned_to_user_id = $2, assignee_kind = 'user', assigned_at = now() where id = $1", [
    n.conversa,
    quem,
  ]);
const motivos = (itens: Array<{ situacao: string; motivo?: string | null }>) =>
  itens.filter((i) => i.situacao !== "aplicado").map((i) => i.motivo).sort();

const ESCADA = { mensagens: [{ texto: "Oi! Ainda faz sentido?" }, { depois_de_minutos: 1440, texto: "Posso ajudar em algo?" }] };

let a: Empresa;
let b: Empresa;

beforeAll(async () => {
  vi.mocked(createAdminClient).mockReturnValue(admin as never);
  a = await criarEmpresa("op-a");
  b = await criarEmpresa("op-b");
}, 60_000);

afterAll(async () => {
  await pool.end();
});

describe("negocios.mover", () => {
  it("10 negócios, 2 respostas e 1 pessoa que assumiu depois da prévia: 7 movem, 3 saem com motivo, repetir não refaz", async () => {
    const lista = await criarNegocios(a, 10);
    const proposta = await propor(a.ctx, negociosMover, {
      negocio_ids: lista.map((n) => n.id),
      etapa_id: a.etapas.aguardando_pagamento,
    });
    expect(proposta.itens.filter((i) => i.situacao === "pendente")).toHaveLength(10);

    await respondeu(lista[1] as Negocio);
    await respondeu(lista[4] as Negocio);
    await assumiu(lista[7] as Negocio, a.colega);

    const itens = await aplicarTudo(a.ctx, negociosMover, proposta);
    expect(motivos(itens)).toEqual(["assumido_por_pessoa", "respondeu", "respondeu"]);
    const ids = lista.map((n) => n.id);
    const naEtapa = () => contar("crm_leads where id = any($1) and stage_id = $2", [ids, a.etapas.aguardando_pagamento]);
    expect(await naEtapa()).toBe(7);

    const eventos = () => contar("event_log where entity_id = any($1) and event_type = 'lead.stage_changed'", [ids]);
    const antes = await eventos();
    for (const item of itens.filter((i) => i.situacao === "aplicado")) {
      expect(await negociosMover.localizar(a.ctx, proposta, item)).toMatchObject({ alvo_id: item.alvo_id });
      await negociosMover.aplicar(a.ctx, proposta, item);
      expect(await negociosMover.conferir(a.ctx, proposta, item)).toEqual({ ok: false, situacao: "pulado", motivo: "ja_no_destino" });
    }
    expect(await eventos()).toBe(antes);
    expect(await naEtapa()).toBe(7);
  });

  it("quem já está lá, foi encerrado, é pessoal ou pediu para não receber nem entra", async () => {
    const [ok, la, ganho, pessoal, bloqueado, recusou] = (await criarNegocios(a, 6)) as [Negocio, Negocio, Negocio, Negocio, Negocio, Negocio];
    await pool.query("update crm_leads set stage_id = $2 where id = $1", [la.id, a.etapas.enviado]);
    await pool.query("update crm_leads set stage_id = $2, status = 'won' where id = $1", [ganho.id, a.etapas.pago]);
    await pool.query("update contacts set is_personal = true where id = $1", [pessoal.contato]);
    await pool.query("update contacts set is_blocked = true where id = $1", [bloqueado.contato]);
    recusas.naPlataforma.add(recusou.contato);
    const p = await propor(a.ctx, negociosMover, {
      negocio_ids: [ok, la, ganho, pessoal, bloqueado, recusou].map((n) => n.id),
      etapa_id: a.etapas.enviado,
    });
    expect(p.itens.map((i) => (i as { motivo?: string | null }).motivo)).toEqual([
      null,
      "ja_no_destino",
      "encerrado",
      "contato_pessoal",
      "pediu_para_nao_receber",
      "pediu_para_nao_receber",
    ]);
  });

  it("etapa mudada por outra mão tira o negócio, e a precondição barra a corrida depois da conferência", async () => {
    const [n] = (await criarNegocios(a, 1)) as [Negocio];
    const p = await propor(a.ctx, negociosMover, { negocio_ids: [n.id], etapa_id: a.etapas.enviado });
    await pool.query("update crm_leads set stage_id = $2 where id = $1", [n.id, a.etapas.em_separacao]);
    const item = p.itens[0]!;
    expect(await negociosMover.conferir(a.ctx, p, item)).toEqual({ ok: false, situacao: "pulado", motivo: "mudou_de_etapa" });
    await expect(negociosMover.aplicar(a.ctx, p, item)).rejects.toMatchObject({ code: "lead_stage_changed_concurrent" });
    expect(await contar("crm_leads where id = $1 and stage_id = $2", [n.id, a.etapas.em_separacao])).toBe(1);
  });

  it("`expected_updated_at` velho não escreve; o atual escreve", async () => {
    const [n] = (await criarNegocios(a, 1)) as [Negocio];
    const visto = (await um<{ updated_at: string }>("select updated_at from crm_leads where id = $1", [n.id])).updated_at;
    await pool.query("update crm_leads set title = 'Outro título', updated_at = clock_timestamp() where id = $1", [n.id]);
    const ctx = { organization_id: a.org, actor: { type: "user" as const, id: a.pessoa }, requestId: "req-cas" };
    const mover = (expected_updated_at: string) =>
      moveLeadHandler(admin, ctx, n.id, { to_stage_id: a.etapas.enviado as string, expected_updated_at });
    await expect(mover(visto)).rejects.toMatchObject({ status: 409 });
    const agora = (await um<{ updated_at: string }>("select updated_at from crm_leads where id = $1", [n.id])).updated_at;
    await expect(mover(agora)).resolves.toMatchObject({ stage_id: a.etapas.enviado });
  });

  it("a prévia mostra a regra, a sequência e o aviso da etapa, com quantidade, e não escreve nada", async () => {
    const e = await criarEmpresa("op-efeitos");
    const lista = await criarNegocios(e, 3);
    const destino = e.etapas.aguardando_pagamento as string;
    await pool.query("update crm_stages set avisar_na_central = true where id = $1", [destino]);
    const regra = (nome: string, acao: string) =>
      pool.query(
        `insert into automation_rules (organization_id, name, trigger_event, is_active, conditions, actions)
         values ($1, $2, 'lead.stage_changed', true, $3, $4)`,
        [
          e.org,
          nome,
          JSON.stringify([{ field: "lead.stage_id", op: "eq", value: destino }]),
          JSON.stringify([{ type: acao, config: {} }]),
        ],
      );
    await regra("Avisa o cliente", "send_whatsapp_message");
    const fluxo = await propor(e.ctx, retornoFluxo, {
      nome: "Cobrança gentil",
      escada: ESCADA,
      gatilho: { kind: "stage_change", params: { stage_id: destino } },
    });
    await aplicarTudo(e.ctx, retornoFluxo, fluxo);

    const retrato = async () => [
      await contar("event_log where organization_id = $1", [e.org]),
      await contar("automation_rule_runs where organization_id = $1", [e.org]),
      await contar("followup_enrollments where organization_id = $1", [e.org]),
      await contar("crm_leads where organization_id = $1 and stage_id = $2", [e.org, destino]),
    ];
    const antes = await retrato();
    const conteudo = { negocio_ids: lista.map((n) => n.id), etapa_id: destino };
    const p = await propor(e.ctx, negociosMover, conteudo);
    expect(p.efeitos).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ classe: "aviso_interno", codigo: "aviso_de_entrada_na_etapa", quantidade: 3 }),
        expect.objectContaining({ classe: "fala_com_cliente", codigo: "regra_de_automacao", quantidade: 3, origem: "Avisa o cliente" }),
        expect.objectContaining({ classe: "fala_com_cliente", codigo: "sequencia_da_etapa", quantidade: 3, origem: "Cobrança gentil" }),
      ]),
    );
    expect(await retrato()).toEqual(antes);

    await regra("A IA escolhe", "ai_decide");
    const incerta = await negociosMover.prever(e.ctx, negociosMover.conteudo.parse(conteudo));
    expect(incerta.efeitos).toContainEqual(expect.objectContaining({ classe: "desconhecido", quantidade: 3, origem: "A IA escolhe" }));
  });

  it("a etapa que liga um roteiro de atendimento diz qual, para quem tem contato, e não cabe na permissão da tarefa", async () => {
    const e = await criarEmpresa("op-roteiro");
    const lista = await criarNegocios(e, 2);
    const destino = e.etapas.aguardando_pagamento as string;
    const roteiro = async (nome: string, etapa: string, status = "active") => {
      const [fluxo, versao] = [randomUUID(), randomUUID()];
      const grafo = { ...grafoDoRetorno({ escada: { ...ESCADA, espera_da_resposta_minutos: 60, resposta_de_aceite: "sim" } }), settings: { etapas_do_funil: [etapa] } };
      await pool.query("insert into followup_flow_pointers (id, organization_id, name, surface, draft_graph) values ($1, $2, $3, 'atendimento', $4)", [fluxo, e.org, nome, JSON.stringify(grafo)]);
      await pool.query("insert into followup_flow_versions (id, organization_id, pointer_id, graph) values ($1, $2, $3, $4)", [versao, e.org, fluxo, JSON.stringify(grafo)]);
      await pool.query("update followup_flow_pointers set active_version_id = $2, status = $3 where id = $1", [fluxo, versao, status]);
    };
    await roteiro("Roteiro de cobrança", destino);
    await roteiro("Roteiro de outra etapa", e.etapas.enviado as string);
    const mover = (etapa_id: string) =>
      negociosMover.prever(e.ctx, negociosMover.conteudo.parse({ negocio_ids: lista.map((n) => n.id), etapa_id }));
    const p = await mover(destino);
    expect(p.efeitos).toEqual([
      expect.objectContaining({ classe: "muda_atendimento_da_ia", codigo: "roteiro_da_etapa", quantidade: 2, origem: "Roteiro de cobrança" }),
    ]);
    expect(cabeNoMandato(negociosMover, p)).toBe(false);

    // Controles: sem contato não há a quem atender, e roteiro desligado não liga nada.
    await pool.query("update crm_leads set contact_id = null where id = $1", [lista[0]!.id]);
    expect((await mover(destino)).efeitos).toEqual([expect.objectContaining({ codigo: "roteiro_da_etapa", quantidade: 1 })]);
    await pool.query("update followup_flow_pointers set status = 'draft' where organization_id = $1", [e.org]);
    expect((await mover(destino)).efeitos).toEqual([]);
  });

  it("negócio ganho avisa a gestão; o perdido, só quem responde por ele", async () => {
    const e = await criarEmpresa("op-encerrado");
    const lista = await criarNegocios(e, 2);
    await pool.query("update crm_leads set owner_user_id = $2 where id = $1", [lista[0]!.id, e.colega]);
    const aviso = async (mais: object) =>
      (await negociosMover.prever(e.ctx, negociosMover.conteudo.parse({ negocio_ids: lista.map((n) => n.id), ...mais }))).efeitos.filter((x) => x.codigo === "aviso_de_negocio_encerrado");
    expect(await aviso({ etapa_id: e.etapas.pago })).toEqual([expect.objectContaining({ classe: "aviso_interno", quantidade: 2 })]);
    expect(await aviso({ etapa_id: e.etapas.cancelado, motivo_da_perda: "price" })).toEqual([expect.objectContaining({ classe: "aviso_interno", quantidade: 1 })]);
    expect(await aviso({ etapa_id: e.etapas.enviado })).toEqual([]);
  });

  it("o que vem depois da primeira regra também aparece: responsável trocado, data marcada e etapa parada", async () => {
    const e = await criarEmpresa("op-encadeada");
    const lista = await criarNegocios(e, 2);
    const destino = e.etapas.aguardando_pagamento as string;
    const regra = (nome: string, gatilho: string, acoes: string[], config: object = {}, ativa = true) =>
      pool.query(
        `insert into automation_rules (organization_id, name, trigger_event, trigger_config, is_active, conditions, actions)
         values ($1, $2, $3, $4, $5, '[]', $6)`,
        [e.org, nome, gatilho, JSON.stringify(config), ativa, JSON.stringify(acoes.map((type) => ({ type, config: {} })))],
      );
    await regra("Saúda pelo novo dono", "lead.assigned", ["send_whatsapp_message"]);
    await regra("Lembra a data", "lead.date_field_due", ["send_whatsapp_message"]);
    await regra("Cobra quem parou", "lead.stage_stale", ["send_whatsapp_message"], { dias: 3, pipeline_id: e.funil, stage_id: destino });
    await regra("Parada em outra etapa", "lead.stage_stale", ["send_whatsapp_message"], { dias: 3, pipeline_id: e.funil, stage_id: e.etapas.enviado });
    await regra("Desligada", "lead.stage_stale", ["send_whatsapp_message"], { dias: 3 }, false);
    const prever = async () =>
      (await negociosMover.prever(e.ctx, negociosMover.conteudo.parse({ negocio_ids: lista.map((n) => n.id), etapa_id: destino }))).efeitos
        .map((x) => [x.classe, x.codigo, x.quantidade, x.origem]).sort();
    const parada = ["saida_futura", "regra_de_etapa_parada", 2, "Cobra quem parou"];
    // Sem regra que troque o responsável ou marque a data, as duas primeiras não rodam.
    expect(await prever()).toEqual([parada]);

    await regra("Distribui e agenda", "lead.stage_changed", ["assign_owner", "set_lead_date_field"]);
    expect(await prever()).toEqual([
      ["dispara_automacao", "regra_de_automacao", 2, "Distribui e agenda"],
      ["fala_com_cliente", "regra_de_automacao", 2, "Saúda pelo novo dono"],
      ["saida_futura", "regra_de_data_do_negocio", 2, "Lembra a data"],
      parada,
    ].sort());
  });

  it.each([
    ["ai_decide", "desconhecido"], ["acao_que_ainda_nao_existe", "desconhecido"], ["call_webhook", "sistema_externo"],
    ["send_whatsapp_message", "saida_futura"], ["add_tag", "dispara_automacao"], ["notify_team", "dispara_automacao"],
  ])("regra por etapa parada e por data com %s contam como %s, e o desconhecido barra a proposta", async (acao, classe) => {
    const e = await criarEmpresa(`op-depois-${acao.replaceAll("_", "-")}`);
    const lista = await criarNegocios(e, 2);
    const destino = e.etapas.aguardando_pagamento as string;
    const regra = (nome: string, gatilho: string, tipo: string, config: object = {}) =>
      pool.query(
        `insert into automation_rules (organization_id, name, trigger_event, trigger_config, is_active, conditions, actions)
         values ($1, $2, $3, $4, true, '[]', $5)`,
        [e.org, nome, gatilho, JSON.stringify(config), JSON.stringify([{ type: tipo, config: {} }])],
      );
    await regra("Parada", "lead.stage_stale", acao, { dias: 3, pipeline_id: e.funil, stage_id: destino });
    await regra("Marca a data", "lead.stage_changed", "set_lead_date_field");
    await regra("Na data", "lead.date_field_due", acao);
    const { efeitos, itens } = await negociosMover.prever(
      e.ctx, negociosMover.conteudo.parse({ negocio_ids: lista.map((n) => n.id), etapa_id: destino }),
    );
    expect(efeitos.filter((x) => x.origem !== "Marca a data").map((x) => [x.codigo, x.classe, x.quantidade]).sort()).toEqual([
      ["regra_de_data_do_negocio", classe, 2], ["regra_de_etapa_parada", classe, 2],
    ]);
    expect(temEfeitoDesconhecido({ efeitos, itens })).toBe(classe === "desconhecido");
  });

  it("página cheia de histórico recusa em vez de seguir sem quem respondeu", async () => {
    const lista = await criarNegocios(a, 3);
    const ids = lista.map((n) => n.id);
    const mover = { negocio_ids: ids, etapa_id: a.etapas.enviado };
    const p = await propor(a.ctx, negociosMover, mover);
    pagina.tamanho = 3;
    try {
      for (const [op, conteudo] of [[negociosMover, mover], [negociosTarefa, { negocio_ids: ids, titulo: "Ligar" }], [negociosInscrever, { negocio_ids: ids, fluxo_id: randomUUID() }]] as const) {
        const previa = await op.prever(a.ctx, op.conteudo.parse(conteudo) as never);
        expect(previa.impedimentos).toContainEqual(expect.objectContaining({ codigo: "historico_grande_demais" }));
      }
      // Um negócio de cada vez cabe na página: a conferência do item segue valendo.
      expect(await negociosMover.conferir(a.ctx, p, p.itens[0]!)).toEqual({ ok: true });
      pagina.tamanho = 1;
      await expect(negociosMover.conferir(a.ctx, p, p.itens[0]!)).rejects.toMatchObject({ status: 422, code: "historico_grande_demais" });
    } finally {
      pagina.tamanho = 1000;
    }
  });

  it("endereço excluído da empresa sai do lote", async () => {
    const e = await criarEmpresa("op-excluidos");
    const [fora, dentro] = (await criarNegocios(e, 2)) as [Negocio, Negocio];
    const telefone = (await um<{ phone_number: string }>("select phone_number from contacts where id = $1", [fora.contato])).phone_number;
    await pool.query("insert into campaign_suppressions (organization_id, recipient_address_hash, reason) values ($1, $2, 'manual')", [e.org, hashDoEndereco(telefone)]);
    const p = await propor(e.ctx, negociosTarefa, { negocio_ids: [fora.id, dentro.id], titulo: "Ligar" });
    expect(p.itens.map((i) => i.situacao)).toEqual(["pulado", "pendente"]);
    // De quem fica fora, a proposta não guarda como estava.
    expect(p.itens.map((i) => i.antes)).toEqual([null, expect.objectContaining({ etapa_id: e.etapas.carrinho_abandonado })]);
  });

  it("a seleção de regras usa o negócio como ele ficaria", async () => {
    const e = await criarEmpresa("op-selecao");
    const [n] = (await criarNegocios(e, 1)) as [Negocio];
    await pool.query(
      `insert into automation_rules (organization_id, name, trigger_event, is_active, conditions, actions)
       values ($1, 'Só no pago', 'lead.stage_changed', true, $2, '[{"type":"add_tag","config":{}}]')`,
      [e.org, JSON.stringify([{ field: "lead.status", op: "eq", value: "won" }])],
    );
    const evento = {
      id: randomUUID(),
      organization_id: e.org,
      event_type: "lead.stage_changed",
      entity_kind: "crm_lead",
      entity_id: n.id,
      payload: { pipeline_id: e.funil, from_stage_id: e.etapas.carrinho_abandonado, to_stage_id: e.etapas.pago, status: "won" },
      metadata: {},
      consumed_by: [],
      attempts: 0,
    };
    const nomes = (r: Awaited<ReturnType<typeof selecionarRegrasDoEvento>>) => ("fim" in r ? [] : r.applicable.map((x) => x.name));
    expect(nomes(await selecionarRegrasDoEvento(admin, evento))).toEqual([]);
    expect(nomes(await selecionarRegrasDoEvento(admin, evento, { status: "won", stage_id: e.etapas.pago }))).toEqual(["Só no pago"]);
  });
});

describe("negocios.tarefa", () => {
  it("uma tarefa por negócio elegível; repetir não cria a segunda", async () => {
    const lista = await criarNegocios(a, 3);
    const p = await propor(a.ctx, negociosTarefa, { negocio_ids: lista.map((n) => n.id), titulo: "Ligar para o cliente", responsavel_id: a.colega });
    await respondeu(lista[0] as Negocio);
    const itens = await aplicarTudo(a.ctx, negociosTarefa, p);
    expect(motivos(itens)).toEqual(["respondeu"]);
    const tarefas = () => contar("crm_tasks where lead_id = any($1) and assigned_to = $2", [lista.map((n) => n.id), a.colega]);
    expect(await tarefas()).toBe(2);
    for (const item of itens.filter((i) => i.situacao === "aplicado")) {
      expect(await negociosTarefa.aplicar(a.ctx, p, item)).toMatchObject({ alvo_id: item.recibo?.alvo_id });
    }
    expect(await tarefas()).toBe(2);
  });
});

describe("negocios.inscrever", () => {
  it("quem está com uma pessoa fica fora; a saída é a partir de amanhã; repetir não inscreve de novo", async () => {
    const e = await criarEmpresa("op-inscrever");
    const lista = await criarNegocios(e, 5);
    await assumiu(lista[0] as Negocio, e.colega);
    const fluxo = await propor(e.ctx, retornoFluxo, { nome: "Retomar", escada: ESCADA });
    const [doFluxo] = await aplicarTudo(e.ctx, retornoFluxo, fluxo);
    const p = await propor(e.ctx, negociosInscrever, { negocio_ids: lista.map((n) => n.id), fluxo_id: doFluxo?.recibo?.alvo_id });
    expect(p.efeitos).toEqual([expect.objectContaining({ classe: "fala_com_cliente", quantidade: 4, origem: "Retomar" })]);
    expect(p.itens.map((i) => i.depois.vaga)).toEqual([undefined, 0, 1, 2, 3]);

    await respondeu(lista[1] as Negocio);
    await assumiu(lista[2] as Negocio, e.colega);
    const itens = await aplicarTudo(e.ctx, negociosInscrever, p);
    expect(motivos(itens)).toEqual(["assumido_por_pessoa", "assumido_por_pessoa", "respondeu"]);
    const vivas = () => contar("followup_enrollments where organization_id = $1", [e.org]);
    expect(await vivas()).toBe(2);
    expect(await contar("followup_enrollments where organization_id = $1 and next_eval_at <= now()", [e.org])).toBe(0);
    for (const item of itens.filter((i) => i.situacao === "aplicado")) {
      expect(await negociosInscrever.aplicar(e.ctx, p, item)).toEqual(item.recibo);
    }
    expect(await vivas()).toBe(2);
  });

  it("com um canal pedido, sai pela conversa dele; quem não conversa por ele fica fora", async () => {
    const e = await criarEmpresa("op-canal");
    const [doisNumeros, soDoOutro] = (await criarNegocios(e, 2)) as [Negocio, Negocio];
    const [canal, conversa] = [randomUUID(), randomUUID()];
    await pool.query(
      `insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted) values ($1, $2, 'op-canal-2', 'WORKING', '\\x00'::bytea)`,
      [canal, e.org],
    );
    // A conversa pelo canal pedido é a mais antiga das duas.
    await pool.query(
      `insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group, last_inbound_at, last_message_at)
       values ($1, $2, $3, $4, 'open', false, now() - interval '9 days', now() - interval '9 days')`,
      [conversa, e.org, doisNumeros.contato, canal],
    );
    await pool.query("update conversations set last_message_at = now() - interval '3 days' where id = $1", [doisNumeros.conversa]);
    const [fluxo] = await aplicarTudo(e.ctx, retornoFluxo, await propor(e.ctx, retornoFluxo, { nome: "Retomar", escada: ESCADA }));
    const p = await propor(e.ctx, negociosInscrever, {
      negocio_ids: [doisNumeros.id, soDoOutro.id], fluxo_id: fluxo?.recibo?.alvo_id, canal_id: canal,
    });
    expect(p.itens).toMatchObject([{ situacao: "pendente", motivo: null }, { situacao: "pulado", motivo: "sem_conversa_no_canal" }]);
    await aplicarTudo(e.ctx, negociosInscrever, p);
    const { rows } = await pool.query("select contact_id, conversation_id, service_boundary ->> 'conversation_id' as sai_por from followup_enrollments where organization_id = $1", [e.org]);
    expect(rows).toEqual([{ contact_id: doisNumeros.contato, conversation_id: conversa, sai_por: conversa }]);
  });

  it("texto trocado depois da prévia recusa: quem aprovou não leu o que sairia", async () => {
    const e = await criarEmpresa("op-versao");
    const [n] = (await criarNegocios(e, 1)) as [Negocio];
    const criado = await propor(e.ctx, retornoFluxo, { nome: "Retomar", escada: ESCADA });
    const id = (await aplicarTudo(e.ctx, retornoFluxo, criado))[0]?.recibo?.alvo_id as string;
    const p = await propor(e.ctx, negociosInscrever, { negocio_ids: [n.id], fluxo_id: id });
    const troca = await propor(e.ctx, retornoFluxo, { fluxo_id: id, nome: "Retomar", escada: { mensagens: [{ texto: "Outro texto" }] } });
    const versaoAnterior = troca.base.versao_ativa;
    const [trocado] = await aplicarTudo(e.ctx, retornoFluxo, troca);
    expect(trocado?.situacao).toBe("aplicado");
    expect(await negociosInscrever.conferir(e.ctx, p, p.itens[0]!)).toMatchObject({ situacao: "recusado", motivo: "mudou_desde_a_previa" });

    // Publicar de novo o mesmo conteúdo não faz versão nova, e dá para voltar.
    expect(await retornoFluxo.aplicar(e.ctx, troca, trocado!)).toMatchObject({ versao: trocado?.recibo?.versao });
    expect(await contar("followup_flow_versions where pointer_id = $1", [id])).toBe(2);
    const volta = await propor(e.ctx, retornoReverter, { fluxo_id: id, versao_id: versaoAnterior });
    await aplicarTudo(e.ctx, retornoReverter, volta);
    expect(await contar("followup_flow_pointers where id = $1 and active_version_id = $2", [id, versaoAnterior])).toBe(1);
    // Com a versão de volta, o que a pessoa aprovou voltou a ser o que sai.
    expect(await negociosInscrever.conferir(e.ctx, p, p.itens[0]!)).toEqual({ ok: true });
  });
});

describe("funil e agenda", () => {
  it("cria o funil uma vez, completa a criação interrompida e recusa nome repetido na prévia", async () => {
    const e = await criarEmpresa("op-funil");
    const p = await propor(e.ctx, funilCriar, { nome: "Consultas" });
    const item = p.itens[0]!;
    const recibo = await funilCriar.aplicar(e.ctx, p, item);
    expect(await funilCriar.aplicar(e.ctx, p, item)).toEqual(recibo);
    expect(await contar("crm_pipelines where organization_id = $1 and name = 'Consultas'", [e.org])).toBe(1);
    expect(await contar("crm_stages where pipeline_id = $1", [recibo.alvo_id])).toBe(4);

    await pool.query("delete from crm_stages where pipeline_id = $1", [recibo.alvo_id]);
    expect(await funilCriar.localizar(e.ctx, p, item)).toBeNull();
    expect(await funilCriar.conferir(e.ctx, p, item)).toEqual({ ok: true });
    await funilCriar.aplicar(e.ctx, p, item);
    expect(await contar("crm_stages where pipeline_id = $1", [recibo.alvo_id])).toBe(4);

    const outra = await funilCriar.prever(e.ctx, funilCriar.conteudo.parse({ nome: "consultas" }));
    expect(outra.impedimentos).toEqual([expect.objectContaining({ codigo: "nome_de_funil_recusado" })]);
  });

  it("ajusta etapa, cria outra no lugar pedido e desfaz o ajuste; mudança de outra pessoa barra", async () => {
    const e = await criarEmpresa("op-etapas");
    const etapa = e.etapas.enviado as string;
    const ajuste = { funil_id: e.funil, alterar: [{ etapa_id: etapa, nome: "A caminho", horas: 48 }] };
    const p = await propor(e.ctx, funilEtapas, ajuste);
    await aplicarTudo(e.ctx, funilEtapas, p);
    const nome = async () => (await um<{ name: string }>("select name from crm_stages where id = $1", [etapa])).name;
    expect(await nome()).toBe("A caminho");
    expect(await funilEtapas.localizar(e.ctx, p, p.itens[0]!)).toMatchObject({ alvo_id: etapa });
    await funilEtapas.reverter?.(e.ctx, p, p.itens[0]!);
    expect(await nome()).toBe("Enviado");

    // O mesmo campo em duas entradas da mesma etapa é dito antes de aprovar, com valor igual ou não. Campos diferentes valem.
    const duas = async (segunda: Record<string, unknown>) => {
      const alterar = [{ etapa_id: etapa, horas: 24, probabilidade: 33 }, { etapa_id: etapa, ...segunda }];
      return (await funilEtapas.prever(e.ctx, funilEtapas.conteudo.parse({ funil_id: e.funil, alterar }))).impedimentos;
    };
    const repetida = [{ codigo: "chave_repetida", onde: "alterar.1", detalhe: "Enviado" }];
    expect(await duas({ horas: 24, avisar_equipe: true })).toEqual(repetida);
    expect(await duas({ horas: 48 })).toEqual(repetida);
    expect(await duas({ avisar_equipe: true })).toEqual([]);

    const criar = await propor(e.ctx, funilEtapas, {
      funil_id: e.funil,
      criar: [{ nome: "Conferência", depois_de: e.etapas.carrinho_abandonado, descricao: "Pedido em conferência" }],
    });
    await aplicarTudo(e.ctx, funilEtapas, criar);
    await funilEtapas.aplicar(e.ctx, criar, criar.itens[0]!);
    const { rows } = await pool.query("select name from crm_stages where pipeline_id = $1 order by position limit 2", [e.funil]);
    expect(rows.map((r) => (r as { name: string }).name)).toEqual(["Carrinho abandonado", "Conferência"]);
    expect(await contar("crm_stages where pipeline_id = $1", [e.funil])).toBe(9);

    // O agente da etapa vale para quem entra. Quem já está nela não muda de mão, e por isso não é contado.
    const agente = (await um<{ id: string }>("insert into ai_agents (organization_id, name, system_prompt) values ($1, 'Fictício', 'Fictício') returning id", [e.org])).id;
    const jaNela = await criarNegocio(e, "enviado");
    const comAgente = await propor(e.ctx, funilEtapas, { funil_id: e.funil, alterar: [{ etapa_id: etapa, agente_id: agente }] });
    expect(comAgente.efeitos).toEqual([{ classe: "muda_atendimento_da_ia", codigo: "agente_da_etapa", quantidade: null }]);
    await pool.query("delete from crm_leads where id = $1", [jaNela.id]);

    const tarde = await propor(e.ctx, funilEtapas, ajuste);
    await pool.query("update crm_stages set name = 'Despachado' where id = $1", [etapa]);
    expect(await funilEtapas.conferir(e.ctx, tarde, tarde.itens[0]!)).toMatchObject({ motivo: "mudou_desde_a_previa" });
  });

  it("a edição salva na tela enquanto o tipo de agendamento é gravado não é sobrescrita, nem ao aplicar nem ao desfazer", async () => {
    const e = await criarEmpresa("op-agenda-duas");
    const [criado] = await aplicarTudo(e.ctx, agendaTipo, await propor(e.ctx, agendaTipo, { criar: { name: "Retorno", category: "consulta", duration_minutes: 30, location_kind: "in_person" } }));
    const id = criado?.recibo?.alvo_id as string;
    const duracao = async () => (await um<{ duration_minutes: number }>("select duration_minutes from calendar_event_types where id = $1", [id])).duration_minutes;
    // A pessoa salva depois de o trabalhador ler e antes de ele gravar: a gravação espera a trava dela.
    const comEdicaoNoMeio = async (minutos: number, gravar: () => Promise<unknown>) => {
      const pessoa = await pool.connect();
      try {
        await pessoa.query("begin");
        const { pid } = (await pessoa.query("select pg_backend_pid() pid")).rows[0] as { pid: number };
        await pessoa.query("update calendar_event_types set duration_minutes = $2 where id = $1", [id, minutos]);
        const fim = gravar().then(() => null, (erro: unknown) => erro);
        await vi.waitFor(async () => expect(await contar("pg_stat_activity where $1::int = any(pg_blocking_pids(pid))", [pid])).toBe(1), { timeout: 5000 });
        await pessoa.query("commit");
        return await fim;
      } finally {
        await pessoa.query("rollback");
        pessoa.release();
      }
    };

    const p = await propor(e.ctx, agendaTipo, { tipo_id: id, alterar: { duration_minutes: 45 } });
    expect(await comEdicaoNoMeio(60, () => agendaTipo.aplicar(e.ctx, p, p.itens[0]!))).toMatchObject({ status: 409, details: { motivo: "mudou_desde_a_previa" } });
    // Salva logo antes da gravação, sem disputar a trava: também fica.
    await expect(agendaTipo.aplicar(e.ctx, p, p.itens[0]!)).rejects.toMatchObject({ details: { motivo: "mudou_desde_a_previa" } });
    expect(await duracao()).toBe(60);

    const outra = await propor(e.ctx, agendaTipo, { tipo_id: id, alterar: { duration_minutes: 45 } });
    await aplicarTudo(e.ctx, agendaTipo, outra);
    expect(await comEdicaoNoMeio(90, () => agendaTipo.reverter!(e.ctx, outra, outra.itens[0]!))).toMatchObject({ status: 409, details: { motivo: "mudou_desde_a_aplicacao" } });
    expect(await duracao()).toBe(90);

    // Sem ninguém no meio, aplica e desfaz.
    const livre = await propor(e.ctx, agendaTipo, { tipo_id: id, alterar: { duration_minutes: 45 } });
    await aplicarTudo(e.ctx, agendaTipo, livre);
    expect(await duracao()).toBe(45);
    await agendaTipo.reverter!(e.ctx, livre, livre.itens[0]!);
    expect(await duracao()).toBe(90);
  });

  it("tipo nasce desligado, lembrete ligado vira efeito, e a jornada volta ao que era", async () => {
    const e = await criarEmpresa("op-agenda");
    const base = { name: "Avaliação", category: "consulta", duration_minutes: 30, location_kind: "in_person" };
    const p = await propor(e.ctx, agendaTipo, { criar: base });
    expect(p.efeitos).toEqual([]);
    const [tipo] = await aplicarTudo(e.ctx, agendaTipo, p);
    await agendaTipo.aplicar(e.ctx, p, p.itens[0]!);
    expect(await contar("calendar_event_types where organization_id = $1 and name = 'Avaliação' and not is_active and not reminder_enabled", [e.org])).toBe(1);

    const lembrete = await propor(e.ctx, agendaTipo, { tipo_id: tipo?.recibo?.alvo_id, alterar: { reminder_enabled: true } });
    expect(lembrete.efeitos).toEqual([expect.objectContaining({ classe: "saida_futura", codigo: "lembrete_do_agendamento" })]);
    // O e-mail é um caminho do lembrete: com o lembrete desligado, ligá-lo não faz sair nada.
    const soEmail = async () => (await propor(e.ctx, agendaTipo, { tipo_id: tipo?.recibo?.alvo_id, alterar: { reminder_email_enabled: true } })).efeitos.map((x) => x.codigo);
    expect(await soEmail()).toEqual([]);
    await pool.query("update calendar_event_types set reminder_enabled = true where id = $1", [tipo?.recibo?.alvo_id]);
    expect(await soEmail()).toEqual(["lembrete_do_agendamento"]);
    await pool.query("update calendar_event_types set reminder_enabled = false where id = $1", [tipo?.recibo?.alvo_id]);

    // O modelo só sai pelo número dono dele: vale o que o pedido traz e, no que ele não traz, o que está gravado.
    const [canal, outro] = [randomUUID(), randomUUID()];
    for (const id of [canal, outro]) {
      await pool.query("insert into channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values ($1, $2, $3, '\\x00')", [id, e.org, id]);
    }
    const modelo = async (de: string) =>
      (await um<{ id: string }>(
        `insert into meta_templates (organization_id, waba_id, name, language, status, components, contract_hash, channel_session_id)
         values ($1, 'w', $2::text, 'pt_BR', 'APPROVED', '[{"type":"BODY","text":"Seu horário está marcado."}]', 'x', ($2::text)::uuid) returning id`, [e.org, de])).id;
    const [dele, alheio] = [await modelo(canal), await modelo(outro)];
    await pool.query("update calendar_event_types set reminder_channel_session_id = $2 where id = $1", [tipo?.recibo?.alvo_id, canal]);
    const impedimentos = async (alterar: Record<string, unknown>) =>
      (await agendaTipo.prever(e.ctx, agendaTipo.conteudo.parse({ tipo_id: tipo?.recibo?.alvo_id, alterar }) as never)).impedimentos.map((i) => i.codigo);
    expect(await impedimentos({ reminder_meta_template_id: dele })).toEqual([]);
    expect(await impedimentos({ reminder_meta_template_id: alheio })).toEqual(["lembrete_recusado"]);
    expect(await impedimentos({ reminder_meta_template_id: alheio, reminder_channel_session_id: outro })).toEqual([]);

    const jornada = { timezone: "America/Sao_Paulo", windows: [{ dow: 1, start: "09:00", end: "18:00" }] };
    const j = await propor(e.ctx, agendaJornada, { jornadas: [{ pessoa_id: e.colega, jornada }] });
    await aplicarTudo(e.ctx, agendaJornada, j);
    const gravada = async () => (await um<{ schedule: unknown }>("select schedule from attendant_availability where user_id = $1", [e.colega])).schedule;
    expect(await gravada()).toEqual(jornada);
    await agendaJornada.reverter?.(e.ctx, j, j.itens[0]!);
    // Ela nunca tinha tido disponibilidade: volta a não ter.
    expect(await contar("attendant_availability where user_id = $1", [e.colega])).toBe(0);
  });
});

describe("o que mudou entre a conferência e a escrita", () => {
  it("a recusa do resto do sistema chega com o motivo exato, não com o código geral", async () => {
    const e = await criarEmpresa("op-corrida");
    const motivoDe = (escrita: Promise<unknown>) => escrita.then(() => "escreveu", (erro: { details?: { motivo?: string } }) => erro.details?.motivo);
    const vistos: unknown[] = [];

    const tipo = { criar: { name: "Avaliação", category: "consulta", duration_minutes: 30, location_kind: "in_person" } };
    const [umTipo, outroTipo] = [await propor(e.ctx, agendaTipo, tipo), await propor(e.ctx, agendaTipo, tipo)];
    await aplicarTudo(e.ctx, agendaTipo, umTipo);
    vistos.push(await motivoDe(agendaTipo.aplicar(e.ctx, outroTipo, outroTipo.itens[0]!)));

    const fluxos = [await propor(e.ctx, retornoFluxo, { nome: "Retomar", escada: ESCADA }), await propor(e.ctx, retornoFluxo, { nome: "Retomar", escada: ESCADA })];
    const [criado] = await aplicarTudo(e.ctx, retornoFluxo, fluxos[0]!);
    vistos.push(await motivoDe(retornoFluxo.aplicar(e.ctx, fluxos[1]!, fluxos[1]!.itens[0]!)));

    const [segundo] = await aplicarTudo(e.ctx, retornoFluxo, await propor(e.ctx, retornoFluxo, { nome: "Outro", escada: ESCADA }));
    const [n] = (await criarNegocios(e, 1)) as [Negocio];
    const [por, tambemPor] = await Promise.all([criado, segundo].map((f) => propor(e.ctx, negociosInscrever, { negocio_ids: [n.id], fluxo_id: f?.recibo?.alvo_id })));
    await aplicarTudo(e.ctx, negociosInscrever, por!);
    vistos.push(await motivoDe(negociosInscrever.aplicar(e.ctx, tambemPor!, tambemPor!.itens[0]!)));

    const jornada = { timezone: "America/Sao_Paulo", windows: [{ dow: 1, start: "09:00", end: "18:00" }] };
    const j = await propor(e.ctx, agendaJornada, { jornadas: [{ pessoa_id: e.colega, jornada }] });
    await pool.query("update user_organizations set revoked_at = now() where user_id = $1", [e.colega]);
    vistos.push(await motivoDe(agendaJornada.aplicar(e.ctx, j, j.itens[0]!)));
    expect(vistos).toEqual(["nome_de_tipo_repetido", "nome_de_fluxo_repetido", "ja_em_sequencia", "pessoa_fora_da_equipe"]);
  });
});

describe("operacao.montar", () => {
  const PLANTA = {
    funil: {
      nome: "Atendimento",
      etapas: [
        { chave: "chegou", nome: "Chegou" },
        { chave: "orcamento", nome: "Orçamento enviado", horas: 48 },
        { chave: "fechou", nome: "Fechou", tipo: "ganho" },
        { chave: "desistiu", nome: "Desistiu", tipo: "perda" },
      ],
    },
    tipos_de_agendamento: [{ criar: { name: "Primeira visita", category: "consulta", duration_minutes: 50, location_kind: "in_person" } }],
    jornadas: [{ jornada: { timezone: "America/Sao_Paulo", windows: [{ dow: 2, start: "08:00", end: "12:00" }] } }],
    agente: { nome: "Recepção", instrucoes: "Atenda com cordialidade e marque a consulta." },
    retornos: [{ nome: "Retomar orçamento", escada: ESCADA }],
  };

  it("em empresa vazia cria tudo, sem falar com ninguém, e repetir não duplica", async () => {
    const e = await criarEmpresa("op-montar");
    await pool.query(
      `insert into ai_models (provider, model_id, display_name, supports_tools, is_default_for_provider)
       values ('anthropic', 'modelo-ficticio', 'Modelo fictício', true, false) on conflict do nothing`,
    );
    await pool.query(
      `insert into ai_provider_credentials (organization_id, provider, label, api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, validated_at)
       values ($1, 'anthropic', 'Fictícia', '\\x00', '\\x00', '\\x00', '0000', now())`,
      [e.org],
    );
    const p = await propor(e.ctx, operacaoMontar, PLANTA);
    expect(p.efeitos.filter((x) => ["fala_com_cliente", "saida_futura", "desconhecido"].includes(x.classe))).toEqual([]);
    const itens = await aplicarTudo(e.ctx, operacaoMontar, p);
    expect(itens.map((i) => [i.alvo_tipo, i.situacao, i.motivo])).toEqual([
      ["funil", "aplicado", null],
      ["tipo_de_agendamento", "aplicado", null],
      ["jornada", "aplicado", null],
      ["fluxo_de_retorno", "aplicado", null],
      ["agente", "aplicado", null],
    ]);
    const conferir = async () => {
      expect(await contar("crm_pipelines where organization_id = $1 and name = 'Atendimento'", [e.org])).toBe(1);
      expect(await contar("calendar_event_types where organization_id = $1 and name = 'Primeira visita' and not is_active and not reminder_enabled", [e.org])).toBe(1);
      expect(await contar("ai_agents where organization_id = $1 and name = 'Recepção' and paused_at is not null and published_version_id is null", [e.org])).toBe(1);
      expect(await contar("ai_agent_versions where organization_id = $1 and status = 'draft' and channel_session_id is null", [e.org])).toBe(1);
      expect(await contar("followup_flow_pointers where organization_id = $1 and status = 'active' and trigger_config->>'kind' = 'manual'", [e.org])).toBe(1);
      expect(await contar("messages where organization_id = $1", [e.org])).toBe(0);
      expect(await contar("followup_enrollments where organization_id = $1", [e.org])).toBe(0);
    };
    await conferir();
    for (const item of itens) await operacaoMontar.aplicar(e.ctx, p, item);
    await conferir();
  });

  it("retorno por etapa cita a etapa pela chave, resolve pelo recibo e avisa que vai falar", async () => {
    const e = await criarEmpresa("op-chaves");
    const planta = {
      funil: PLANTA.funil,
      retornos: [{ nome: "Cobrar orçamento", escada: ESCADA, gatilho: { kind: "entrou_na_etapa", etapa: "orcamento" } }],
    };
    const p = await propor(e.ctx, operacaoMontar, planta);
    expect(p.efeitos).toEqual([expect.objectContaining({ classe: "saida_futura", codigo: "gatilho_stage_change", quantidade: null })]);
    const itens = await aplicarTudo(e.ctx, operacaoMontar, p);
    const etapa = await um<{ id: string }>("select id from crm_stages where organization_id = $1 and name = 'Orçamento enviado'", [e.org]);
    expect(
      await contar("followup_flow_pointers where id = $1 and trigger_config->'params'->>'stage_id' = $2 and active_version_id is not null", [
        itens[1]?.recibo?.alvo_id,
        etapa.id,
      ]),
    ).toBe(1);

    const errada = operacaoMontar.conteudo.parse({ ...planta, retornos: [{ ...planta.retornos[0], gatilho: { kind: "entrou_na_etapa", etapa: "nao_ha" } }] });
    const prevista = await operacaoMontar.prever(e.ctx, errada);
    expect(prevista.impedimentos).toContainEqual(expect.objectContaining({ codigo: "etapa_nao_encontrada", onde: "retornos.0.gatilho" }));
  });

  it("sem chave de IA, só o agente fica de fora", async () => {
    const e = await criarEmpresa("op-sem-chave");
    const p = await propor(e.ctx, operacaoMontar, { funil: { nome: "Vendas" }, agente: PLANTA.agente });
    const itens = await aplicarTudo(e.ctx, operacaoMontar, p);
    expect(itens.map((i) => [i.alvo_tipo, i.situacao, i.motivo])).toEqual([
      ["funil", "aplicado", null],
      ["agente", "pulado", "sem_modelo_de_ia"],
    ]);
  });
});

describe("materiais do agente", () => {
  const AGENTE = { nome: "Recepção", instrucoes: "Atenda com cordialidade." };
  const material = async (org: string, trechos = 1, ativo = true) =>
    (await um<{ id: string }>(
      "insert into ai_knowledge_sources (organization_id, source_type, name, chunks_count, is_active) values ($1, 'faq', 'Preços ' || gen_random_uuid(), $2, $3) returning id",
      [org, trechos, ativo],
    )).id;
  const comChave = async (nome: string) => {
    const e = await criarEmpresa(nome);
    await pool.query(
      `insert into ai_provider_credentials (organization_id, provider, label, api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, validated_at)
       values ($1, 'anthropic', 'Fictícia', '\\x00', '\\x00', '\\x00', '0000', now())`,
      [e.org],
    );
    return e;
  };
  /** O agente criado pela proposta, publicado por uma pessoa. */
  const noAr = async (e: Empresa, materiais: string[]) => {
    const [item] = await aplicarTudo(e.ctx, agenteCriar, await propor(e.ctx, agenteCriar, { ...AGENTE, materiais }));
    const { alvo_id, detalhe } = item!.recibo!;
    // O número quem escolhe é a pessoa, e sem ele não se publica.
    await pool.query("update ai_agent_versions set channel_session_id = $2 where id = $1", [detalhe!.versao_id, e.canal]);
    await pool.query("select * from fn_publish_ai_agent_version($1, $2, $3, false, null)", [e.org, alvo_id, detalhe!.versao_id]);
    return alvo_id as string;
  };
  const ligados = async (agente: string) =>
    (await um<{ ids: string[] }>("select v.knowledge_source_ids as ids from ai_agents a join ai_agent_versions v on v.id = a.published_version_id where a.id = $1", [agente])).ids;

  it("o agente nasce ligado ao que foi pedido, uma vez cada", async () => {
    const e = await comChave("op-material");
    const id = await material(e.org);
    const p = await propor(e.ctx, agenteCriar, { ...AGENTE, materiais: [id, id.toUpperCase()] });
    expect(p.itens[0]!.depois.knowledge_source_ids).toEqual([id]);
    const [item] = await aplicarTudo(e.ctx, agenteCriar, p);
    expect((await um<{ ids: string[] }>("select knowledge_source_ids as ids from ai_agent_versions where agent_id = $1", [item!.recibo!.alvo_id])).ids).toEqual([id]);
  });

  it("de outra empresa, arquivado, inexistente ou sem preparo não entra", async () => {
    const [e, outra] = [await comChave("op-material-nao"), await criarEmpresa("op-material-outra")];
    const [bom, vazio] = [await material(e.org), await material(e.org, 0)];
    const recusa = async (id: string) =>
      (await agenteCriar.prever(e.ctx, agenteCriar.conteudo.parse({ ...AGENTE, materiais: [bom, id] }))).impedimentos;
    for (const id of [await material(outra.org), await material(e.org, 1, false), randomUUID()]) {
      expect(await recusa(id)).toEqual([{ codigo: "material_nao_encontrado", onde: "agente.materiais", detalhe: id }]);
    }
    expect(await recusa(vazio)).toEqual([{ codigo: "material_sem_preparo", onde: "agente.materiais", detalhe: vazio }]);
  });

  it("agente no ar: liga, desliga e desfaz; arquivado depois da prévia é recusado", async () => {
    const e = await comChave("op-material-no-ar");
    const [um_, dois, vazio] = [await material(e.org), await material(e.org), await material(e.org, 0)];
    const agent_id = await noAr(e, [um_]);
    const mudar = (configuracoes: Record<string, unknown>) => ({ agent_id, configuracoes });
    const troca = await propor(e.ctx, agenteAlterar, mudar({ materiais_adicionar: [dois], materiais_remover: [um_] }));
    expect(troca.itens[0]).toMatchObject({ antes: { knowledge_source_ids: [um_] }, depois: { knowledge_source_ids: [dois] } });
    const [item] = await aplicarTudo(e.ctx, agenteAlterar, troca);
    expect(await ligados(agent_id)).toEqual([dois]);
    await agenteAlterar.reverter!(e.ctx, troca, item!);
    expect(await ligados(agent_id)).toEqual([um_]);

    const impedida = async (c: Record<string, unknown>) =>
      (await agenteAlterar.prever(e.ctx, agenteAlterar.conteudo.parse(mudar(c)))).impedimentos.map((i) => i.codigo);
    expect(await impedida({ materiais_adicionar: [um_] })).toEqual(["ja_esta_assim"]);
    expect(await impedida({ materiais_adicionar: [vazio] })).toEqual(["material_sem_preparo"]);
    // Só o material novo precisa de preparo: o que já estava ligado não impede outra mudança nem a volta de versão.
    const trechos = (n: number) => pool.query("update ai_knowledge_sources set chunks_count = $2 where id = any($1)", [[um_, dois], n]);
    await trechos(0);
    expect(await impedida({ ver_imagens: false })).toEqual([]);
    const versao_id = item!.recibo!.detalhe!.versao_id as string;
    const volta = await agenteReverter.prever(e.ctx, { agent_id, versao_id });
    expect(volta.impedimentos).toEqual([]);
    expect(volta.itens[0]!.depois.knowledge_source_ids).toEqual([dois]);
    await trechos(1);
    // Na leitura direta o agente abre perguntas e respostas sem preparo; o que só existe em trechos, não.
    await pool.query("update ai_agents set config = '{\"knowledge_mode\":\"leitura_direta\"}' where id = $1", [agent_id]);
    expect(await impedida({ materiais_adicionar: [vazio] })).toEqual(["material_sem_preparo"]);
    await pool.query("insert into ai_faq_items (organization_id, knowledge_source_id, question, answer) values ($1, $2, 'Quanto custa?', 'R$ 10.')", [e.org, vazio]);
    expect(await impedida({ materiais_adicionar: [vazio] })).toEqual([]);

    const novo = await propor(e.ctx, agenteCriar, { ...AGENTE, nome: "Outra", materiais: [dois] });
    const liga = await propor(e.ctx, agenteAlterar, mudar({ materiais_adicionar: [dois] }));
    await pool.query("update ai_knowledge_sources set is_active = false where id = any($1)", [[um_, dois]]);
    for (const [op, p] of [[agenteCriar, novo], [agenteAlterar, liga]] as const) {
      expect(await op.conferir(e.ctx, p as never, p.itens[0]!)).toEqual({ ok: false, situacao: "recusado", motivo: "material_nao_encontrado" });
    }
    // O arquivado que ficou marcado sai no mesmo pedido.
    expect(await impedida({ ver_imagens: false })).toEqual(["material_nao_encontrado"]);
    expect(await impedida({ ver_imagens: false, materiais_remover: [um_] })).toEqual([]);
  });
});

describe("duas empresas", () => {
  it("nada de uma empresa entra na prévia nem na aplicação da outra", async () => {
    const [meu] = (await criarNegocios(a, 1)) as [Negocio];
    const [alheio] = (await criarNegocios(b, 1)) as [Negocio];
    const tarefa = await propor(a.ctx, negociosTarefa, { negocio_ids: [meu.id, alheio.id], titulo: "Conferir" });
    expect(tarefa.itens.map((i) => (i as { motivo?: string | null }).motivo)).toEqual([null, "nao_encontrado"]);

    const impedida = async (op: typeof negociosMover | typeof funilEtapas | typeof retornoReverter | typeof agendaTipo | typeof agendaJornada | typeof negociosInscrever, c: unknown) =>
      (await op.prever(a.ctx, op.conteudo.parse(c) as never)).impedimentos.map((i) => i.codigo);
    expect(await impedida(negociosMover, { negocio_ids: [meu.id], etapa_id: b.etapas.enviado })).toContain("etapa_nao_encontrada");
    expect(await impedida(funilEtapas, { funil_id: b.funil, criar: [{ nome: "Nova" }] })).toContain("funil_nao_encontrado");
    expect(await impedida(agendaJornada, { jornadas: [{ pessoa_id: b.pessoa, jornada: {} }] })).toContain("pessoa_fora_da_equipe");

    const fluxo = await propor(b.ctx, retornoFluxo, { nome: "Da outra empresa", escada: ESCADA });
    const [doB] = await aplicarTudo(b.ctx, retornoFluxo, fluxo);
    const fluxo_id = doB?.recibo?.alvo_id;
    expect(await impedida(negociosInscrever, { negocio_ids: [meu.id], fluxo_id })).toContain("fluxo_nao_encontrado");
    expect(await impedida(retornoReverter, { fluxo_id, versao_id: doB?.recibo?.versao })).toContain("fluxo_nao_encontrado");

    // A proposta de uma empresa, aplicada com o contexto da outra, não acha o que mudar.
    const mover = await propor(b.ctx, negociosMover, { negocio_ids: [alheio.id], etapa_id: b.etapas.enviado });
    const item = mover.itens[0]!;
    expect(await negociosMover.conferir(a.ctx, mover, item)).toMatchObject({ ok: false });
    await expect(negociosMover.aplicar(a.ctx, mover, item)).rejects.toMatchObject({ status: 404 });
    expect(await contar("crm_leads where id = $1 and stage_id = $2", [alheio.id, b.etapas.carrinho_abandonado])).toBe(1);
  });
});
