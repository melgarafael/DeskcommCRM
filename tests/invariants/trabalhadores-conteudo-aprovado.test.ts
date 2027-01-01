import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { z } from "zod";

import { capacidadesPadraoDoOnboarding } from "@/lib/ai/agents/capacidades-padrao";
import type * as Audiencia from "@/lib/campanhas/consulta-de-audiencia";
import { montarEscada } from "@/lib/followup/modelos/escada";
import { createAdminClient } from "@/lib/supabase/admin";
import { OPERACOES, type ChaveDeOperacao } from "@/lib/trabalhadores/contratos";
import { operacaoDe } from "@/lib/trabalhadores/operacoes";
import type { CtxOperacao, Operacao } from "@/lib/trabalhadores/operacoes/tipos";
import { cabeNoMandato } from "@/lib/trabalhadores/propostas/criar";

import { aplicarTudo, bancoDasOperacoes, propor } from "../support/operacoes-pg";
import { agenteNoAr, versaoDoAgente } from "../support/propostas-pg";
import { abrirEmpresa, instalar, linhas, pessoa, pool, valor } from "./trabalhadores-apoio";

/** O que a pessoa lê no "depois" é tudo o que a operação grava, no Postgres real. Só dados fictícios. */

vi.mock("@/lib/audit", async (original) => ({ ...(await original<object>()), audit: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/campanhas/consulta-de-audiencia", async (original) => ({
  ...(await original<typeof Audiencia>()),
  // Pagina por `range`, que o adaptador não fala. A consulta tem teste próprio.
  contatosQueRecusaramMarketingNaPlataforma: async () => new Set<string>(),
}));

if (!process.env.TEST_DB_CONTAINER) throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
process.env.SUPABASE_DB_URL = `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`;
process.env.ANTHROPIC_API_KEY = "chave-ficticia";
pg.types.setTypeParser(1184, (v) => v);
pg.types.setTypeParser(1700, Number);
pg.types.setTypeParser(1082, (v) => v); // `date`, como o PostgREST devolve.

const admin = bancoDasOperacoes(pool);
type Linha = Record<string, unknown>;
const op = (chave: ChaveDeOperacao) => operacaoDe(chave) as Operacao;

const [UMA, DUAS, TRES] = capacidadesPadraoDoOnboarding() as [string, string, string];
const PROMPT = "Atenda a loja com educação. A loja abre às nove.";
const grafoDe = (texto: string) =>
  montarEscada({ toques: [{ texto, rotulo: "Mensagem 1" }], prazoDeRespostaMs: 86_400_000, sim: { rotulo: "Aceitou", padrao: "sim" }, notaDeResposta: "Respondeu." });
/** O mesmo fluxo com a IA escrevendo a mensagem. */
const grafoDaIa = () => {
  const g = grafoDe("Oi!");
  return { ...g, nodes: g.nodes.map((n) => (n.type === "action" ? { ...n, config: { mode: "ai_message", prompt_hint: "Retome a conversa." } } : n)) };
};

async function empresa() {
  const e = await abrirEmpresa();
  const agente: Record<"agente" | "versao" | "canal" | "modelo", string> = await agenteNoAr(e.org, e.autor, PROMPT);
  await pool.query(
    `insert into public.ai_provider_credentials (organization_id, provider, label, api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, validated_at)
     values ($1, 'anthropic', 'Fictícia', '\\x00', '\\x00', '\\x00', '0000', now())`,
    [e.org],
  );
  const cliente = await pessoa(e.org);
  const [lead] = await linhas<{ pipeline_id: string }>("select pipeline_id from public.crm_leads where id = $1", [cliente.negocio]);
  const funil = lead!.pipeline_id;
  await pool.query(
    `insert into public.crm_stages (organization_id, pipeline_id, name, slug, position, is_won, is_lost)
     values ($1, $2, 'Dois', 'dois', 2, false, false), ($1, $2, 'Três', 'tres', 3, false, false), ($1, $2, 'Ganho', 'ganho', 4, true, false), ($1, $2, 'Perda', 'perda', 5, false, true)`,
    [e.org, funil],
  );
  const etapas = await linhas<{ id: string; is_won: boolean; is_lost: boolean }>(
    "select id, is_won, is_lost from public.crm_stages where pipeline_id = $1 and id <> (select stage_id from public.crm_leads where id = $2) order by position",
    [funil, cliente.negocio],
  );
  const ctx: CtxOperacao = { admin, orgId: e.org, ator: { userId: e.autor }, requestId: "req-teste" };
  const colega = await valor<string>("insert into auth.users (id, email) values (gen_random_uuid(), gen_random_uuid() || '@ficticio.test') returning id");
  await pool.query("insert into public.user_organizations (organization_id, user_id, role, accepted_at) values ($1, $2, 'manager', now())", [e.org, colega]);
  const aberta = etapas.filter((x) => !x.is_won && !x.is_lost).map((x) => x.id);
  return { ...e, ctx, agente, cliente, funil, colega, aberta, ganho: etapas.find((x) => x.is_won)!.id, perda: etapas.find((x) => x.is_lost)!.id };
}
/** Outro cliente, com o negócio no funil do cenário. */
async function outroCliente(e: Cenario) {
  const cliente = await pessoa(e.org);
  await pool.query("update public.crm_leads set pipeline_id = $2, stage_id = $3 where id = $1", [cliente.negocio, e.funil, e.aberta[0]]);
  return cliente;
}
type Cenario = Awaited<ReturnType<typeof empresa>>;
/** Versão publicada não muda: aqui o tempo passa com a trava desligada. */
const naVersao = async (agente: string, campos: Linha) => {
  const db = await pool.connect();
  try {
    await db.query("set session_replication_role = replica");
    await db.query(
      `update public.ai_agent_versions
          set followup = coalesce($2, followup), pipeline_ids = coalesce($3::uuid[], pipeline_ids),
              channel_session_id = coalesce($4::uuid, channel_session_id), tool_ids = coalesce($5::text[], tool_ids),
              knowledge_source_ids = coalesce($6::uuid[], knowledge_source_ids)
        where agent_id = $1 and status = 'published'`,
      [agente, campos.followup ? JSON.stringify(campos.followup) : null, campos.funis ?? null, campos.canal ?? null, campos.ferramentas ?? null, campos.materiais ?? null],
    );
  } finally {
    await db.query("set session_replication_role = origin");
    db.release();
  }
};
const aplicar = async (c: Cenario, chave: ChaveDeOperacao, conteudo: unknown) => {
  const p = await propor(c.ctx, op(chave), conteudo);
  const itens = await aplicarTudo(c.ctx, op(chave), p);
  expect(itens.map((i) => [i.alvo_tipo, i.situacao, i.motivo ?? null])).toEqual(itens.map((i) => [i.alvo_tipo, "aplicado", null]));
  return itens;
};
const linhaDe = async (tabela: string, id: unknown) => (await linhas<{ l: Linha }>(`select to_jsonb(t) as l from public.${tabela} t where id = $1`, [id]))[0]!.l;

let c: Cenario;
let plataforma: string;
beforeAll(async () => {
  plataforma = await instalar();
  vi.mocked(createAdminClient).mockReturnValue(admin as never);
  c = await empresa();
}, 60_000);
afterAll(() => pool.end());

/** Os campos de um esquema, até a folha. Estes são lidos inteiros: têm esquema próprio, e a prévia os mostra como vieram. */
const INTEIROS = ["grafo", "gatilho", "jornada"];
function camposDe(raiz: z.ZodType): string[] {
  const achados = new Set<string>();
  const andar = (esquema: unknown, caminho: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a definição interna do zod não tem tipo comum
    const def = (esquema as any)._zod.def;
    if (INTEIROS.includes(caminho.split(".").at(-1)!)) return void achados.add(caminho);
    if (def.type === "object") {
      for (const [nome, filho] of Object.entries(def.shape as Linha)) andar(filho, caminho ? `${caminho}.${nome}` : nome);
    } else if (def.type === "array") andar(def.element, caminho);
    else if (def.type === "union") def.options.forEach((o: unknown) => andar(o, caminho));
    else if (def.type === "pipe") andar(def.in, caminho);
    else if (def.innerType) andar(def.innerType, caminho);
    else achados.add(caminho);
  };
  andar(raiz, "");
  return [...achados];
}

/** Troca um campo no conteúdo. Lista: mexe no primeiro. */
function com(base: Linha, caminho: string, novo: unknown): Linha {
  const copia = structuredClone(base);
  let alvo: Linha = copia;
  const partes = caminho.split(".");
  for (const parte of partes.slice(0, -1)) {
    const filho = (alvo[parte] ??= {});
    alvo = (Array.isArray(filho) ? filho[0] : filho) as Linha;
  }
  alvo[partes.at(-1)!] = novo;
  return copia;
}

interface Prova {
  base: Linha;
  /** Só dizem em quem ou em que se mexe: aparecem como o alvo do item. */
  alvos?: string[];
  /** Outro valor para cada campo, ou os dois conteúdos inteiros quando um valor só não basta. */
  outros: Record<string, unknown>;
}
class Par { constructor(readonly um: Linha, readonly outro: Linha) {} }

const TIPO = { name: "Avaliação", category: "consulta", duration_minutes: 30, location_kind: "in_person" };
const ESCADA = { mensagens: [{ depois_de_minutos: 60, texto: "Oi! Ainda faz sentido?" }], espera_da_resposta_minutos: 60, resposta_de_aceite: "sim" };
const ETAPA = { chave: "chegou", nome: "Chegou", tipo: "aberta", descricao: "Quem acabou de chegar", probabilidade: 10, horas: 24 };
const JORNADA = { timezone: "America/Sao_Paulo", windows: [{ dow: 1, start: "09:00", end: "18:00" }] };
const FECHAMENTO = [{ chave: "fechou", nome: "Fechou", tipo: "ganho" }, { chave: "saiu", nome: "Saiu", tipo: "perda" }];

const doFunil: Prova = {
  base: { nome: "Consultas", descricao: "Pedidos de consulta", etapas: [ETAPA, ...FECHAMENTO] },
  outros: {
    nome: "Retornos", descricao: "Outra descrição", "etapas.chave": "entrou", "etapas.nome": "Entrou", "etapas.tipo": "ganho",
    "etapas.descricao": "Outro texto", "etapas.probabilidade": 20, "etapas.horas": 48,
  },
};
const doTipo = (): Record<string, unknown> => ({
  name: "Retorno", category: "retorno", duration_minutes: 45, slot_interval_minutes: 15, location_kind: "phone", description: "Texto", location_details: "Sala 2",
  default_owner_user_id: c.colega, requires_confirmation: true, buffer_before_minutes: 5, buffer_after_minutes: 10, minimum_notice_minutes: 30,
  booking_window_days: 10, reminder_enabled: true, reminder_email_enabled: true, levar_dados_do_negocio: true, reminder_channel_session_id: c.agente.canal,
  reminder_meta_template_id: randomUUID(), default_price_cents: 1500, reminder_minutes_before: 60, reminder_extra_offsets_minutes: [180],
});
const doRetorno = (gatilho: unknown): Prova => ({
  base: { nome: "Retomar", escada: ESCADA, ao_assumir: "pause" },
  outros: {
    nome: "Cobrar", ao_assumir: "cancel", gatilho, publicar: false,
    grafo: new Par({ nome: "Retomar", grafo: grafoDe("Um texto") }, { nome: "Retomar", grafo: grafoDe("Outro texto") }),
    "escada.mensagens.depois_de_minutos": 120, "escada.mensagens.texto": "Outro texto", "escada.espera_da_resposta_minutos": 120,
    "escada.resposta_de_aceite": "quero",
  },
});
const doAgente: Prova = {
  base: { nome: "Atendente", descricao: "Recebe os clientes", instrucoes: "Atenda com cordialidade.", capacidades: [] },
  outros: { nome: "Vendedor", descricao: "Outra", instrucoes: "Venda com cordialidade.", capacidades: [UMA], materiais: [randomUUID()] },
};
const dentro = (nome: string, { base, outros }: Prova, lista: boolean, noBase = base): Prova => ({
  base: { [nome]: lista ? [noBase] : noBase },
  outros: Object.fromEntries(
    Object.entries(outros).map(([k, v]) => [
      `${nome}.${k}`, v instanceof Par ? new Par({ [nome]: lista ? [v.um] : v.um }, { [nome]: lista ? [v.outro] : v.outro }) : v,
    ]),
  ),
});

const PROVAS: Record<ChaveDeOperacao, () => Prova | Promise<Prova>> = {
  "negocios.mover": () => {
    const [na, para] = [c.aberta[0]!, c.aberta[1]!];
    const mover = (extra: Linha) => ({ negocio_ids: [c.cliente.negocio], etapa_id: na, ...extra });
    return {
      base: mover({ nota: "Pediu para esperar" }),
      alvos: ["negocio_ids"],
      outros: {
        etapa_id: para, nota: "Outra nota",
        motivo_da_perda: new Par(mover({ etapa_id: c.perda, motivo_da_perda: "price" }), mover({ etapa_id: c.perda, motivo_da_perda: "competitor" })),
        motivo_do_ganho: new Par(mover({ etapa_id: c.ganho, motivo_do_ganho: "Preço" }), mover({ etapa_id: c.ganho, motivo_do_ganho: "Prazo" })),
      },
    };
  },
  "negocios.tarefa": () => ({
    base: { negocio_ids: [c.cliente.negocio], titulo: "Ligar" },
    alvos: ["negocio_ids"],
    outros: { titulo: "Visitar", descricao: "Levar a proposta", vence_em: "2027-01-10T12:00:00Z", prioridade: "high", responsavel_id: c.colega },
  }),
  "negocios.inscrever": async () => {
    const fluxo = async (nome: string) => (await aplicar(c, "retorno.fluxo", { nome, escada: ESCADA }))[0]!.recibo!.alvo_id;
    const ritmo = { por_dia: 10, hora_inicio: 9, hora_fim: 17, fuso: "America/Sao_Paulo" };
    return {
      base: { negocio_ids: [c.cliente.negocio], fluxo_id: await fluxo("Sequência um"), ritmo },
      alvos: ["negocio_ids"],
      outros: {
        fluxo_id: await fluxo("Sequência dois"), canal_id: c.agente.canal, "ritmo.por_dia": 11, "ritmo.hora_inicio": 10, "ritmo.hora_fim": 18,
        "ritmo.fuso": "America/Manaus",
      },
    };
  },
  "funil.criar": () => doFunil,
  "funil.etapas": () => {
    const mudancas = { nome: "Outro nome", descricao: "Texto", probabilidade: 33, horas: 12, avisar_equipe: true, agente_id: c.agente.agente };
    const [criar, alterar] = [
      { funil_id: c.funil, criar: [{ chave: "nova", nome: "Nova" }] },
      { funil_id: c.funil, alterar: [{ etapa_id: c.aberta[0], nome: "Nome de antes" }] },
    ];
    return {
      base: criar,
      // A chave só liga uma parte da planta à outra, e aqui ninguém a cita.
      alvos: ["funil_id", "alterar.etapa_id", "criar.chave"],
      outros: {
        ...Object.fromEntries(Object.entries(mudancas).map(([k, v]) => [`criar.${k}`, v])),
        "criar.depois_de": c.aberta[0],
        ...Object.fromEntries(Object.entries(mudancas).map(([k, v]) => [`alterar.${k}`, new Par(alterar, com(alterar, `alterar.${k}`, v))])),
      },
    };
  },
  "agenda.tipo": async () => {
    const id = (await aplicar(c, "agenda.tipo", { criar: { ...TIPO, name: "Já existe" } }))[0]!.recibo!.alvo_id;
    const alterar = { tipo_id: id, alterar: { name: "Nome novo" } };
    return {
      base: { criar: TIPO, ativo: false },
      alvos: ["tipo_id"],
      outros: {
        ativo: true,
        ...Object.fromEntries(Object.entries(doTipo()).map(([k, v]) => [`criar.${k}`, v])),
        ...Object.fromEntries(Object.entries(doTipo()).map(([k, v]) => [`alterar.${k}`, new Par(alterar, com(alterar, `alterar.${k}`, v))])),
      },
    };
  },
  "agenda.jornada": () => ({
    base: { jornadas: [{ jornada: JORNADA }] },
    alvos: ["jornadas.pessoa_id"],
    outros: { "jornadas.jornada": { ...JORNADA, timezone: "America/Manaus" } },
  }),
  "retorno.fluxo": () => ({ ...doRetorno({ kind: "stage_change", params: { stage_id: c.aberta[0] } }), alvos: ["fluxo_id"] }),
  "retorno.reverter": async () => {
    const [um] = await aplicar(c, "retorno.fluxo", { nome: "Com versões", escada: ESCADA });
    const [dois] = await aplicar(c, "retorno.fluxo", { fluxo_id: um!.recibo!.alvo_id, nome: "Com versões", grafo: grafoDe("Outro texto") });
    return { base: { fluxo_id: um!.recibo!.alvo_id, versao_id: um!.recibo!.versao }, alvos: ["fluxo_id"], outros: { versao_id: dois!.recibo!.versao } };
  },
  "operacao.montar": () => {
    const funil = { funil: doFunil.base };
    const partes = [
      dentro("funil", doFunil, false),
      dentro("tipos_de_agendamento", { base: { criar: TIPO }, outros: { ativo: true, ...Object.fromEntries(Object.entries(doTipo()).map(([k, v]) => [`criar.${k}`, v])) } }, true),
      dentro("jornadas", { base: { jornada: JORNADA }, outros: { jornada: { ...JORNADA, timezone: "America/Manaus" } } }, true),
      dentro("agente", doAgente, false),
      dentro("retornos", doRetorno({ kind: "entrou_na_etapa", etapa: "chegou" }), true),
    ];
    return {
      base: Object.assign({}, funil, ...partes.map((p) => p.base)) as Linha,
      alvos: ["jornadas.pessoa_id"],
      outros: Object.assign({}, ...partes.map((p) => p.outros)) as Record<string, unknown>,
    };
  },
  "agente.criar": () => doAgente,
  "agente.alterar": async () => {
    const ligado = randomUUID();
    await naVersao(c.agente.agente, { ferramentas: [DUAS], materiais: [ligado] });
    const agente = { agent_id: c.agente.agente };
    const texto = (instrucoes: Linha) => ({ ...agente, instrucoes });
    const troca = (s: Linha) => texto({ substituicoes: [{ procurar: "nove", substituir_por: "dez", ...s }] });
    const configuracao = { ...agente, configuracoes: { tamanho_maximo_da_parte: 500, ferramentas_adicionar: [UMA] } };
    const configuracoes: Linha = {
      voz_ligada: true, voz_quando: "sempre", ferramentas_adicionar: [TRES], ferramentas_remover: [DUAS], materiais_adicionar: [randomUUID()], materiais_remover: [ligado],
      palavras_para_humano: ["socorro"], pode_chamar_humano: false, assunto_juridico_para_humano: false, dividir_mensagens: true,
      tamanho_maximo_da_parte: 300, ver_imagens: false,
    };
    return {
      base: configuracao,
      alvos: ["agent_id"],
      outros: {
        "instrucoes.novo_prompt": new Par(texto({ novo_prompt: "Um texto inteiro novo." }), texto({ novo_prompt: "Outro texto inteiro novo." })),
        "instrucoes.anexar_ao_final": new Par(texto({ anexar_ao_final: "Um." }), texto({ anexar_ao_final: "Dois." })),
        "instrucoes.substituicoes.procurar": new Par(troca({}), troca({ procurar: "educação" })),
        "instrucoes.substituicoes.substituir_por": new Par(troca({}), troca({ substituir_por: "oito" })),
        "instrucoes.substituicoes.todas": new Par(troca({}), troca({ procurar: "loja", todas: true })),
        "configuracoes.provedor": new Par(
          com(configuracao, "configuracoes.modelo", "claude-opus-4-7"),
          com(com(configuracao, "configuracoes.modelo", "gpt-5"), "configuracoes.provedor", "openai"),
        ),
        "configuracoes.modelo": "claude-opus-4-7",
        ...Object.fromEntries(Object.entries(configuracoes).map(([k, v]) => [`configuracoes.${k}`, v])),
      },
    };
  },
  "agente.reverter": async () => {
    const versoes = [randomUUID(), randomUUID()];
    for (const [i, id] of versoes.entries()) {
      await versaoDoAgente({
        org: c.org, agente: c.agente.agente, id, numero: 10 + i, prompt: `Instruções da versão ${i}.`, modelo: c.agente.modelo, canal: c.agente.canal,
        autor: c.autor, status: "superseded",
      });
    }
    return { base: { agent_id: c.agente.agente, versao_id: versoes[0] }, alvos: ["agent_id"], outros: { versao_id: versoes[1] } };
  },
  "memoria.anotar": () => ({
    base: { titulo: "Horário", texto: "A loja abre às nove." },
    outros: { titulo: "Abertura", texto: "A loja abre às dez.", valida_ate: "2027-01-31" },
  }),
};

describe("todo campo do pedido aparece no que a pessoa aprova", () => {
  it.each(OPERACOES.map((o) => [o] as const))("%s", async (chave) => {
    const { base, alvos = [], outros } = await PROVAS[chave]();
    expect([...Object.keys(outros), ...alvos].sort()).toEqual(camposDe(op(chave).conteudo as z.ZodType).sort());
    const depois = async (conteudo: Linha) => {
      const { itens, impedimentos } = await op(chave).prever(c.ctx, op(chave).conteudo.parse(conteudo));
      expect(itens.length, JSON.stringify([conteudo, impedimentos])).toBeGreaterThan(0);
      return JSON.stringify(itens.map((i) => i.depois));
    };
    const sumiram: string[] = [];
    for (const [campo, outro] of Object.entries(outros)) {
      const [um, dois] = outro instanceof Par ? [outro.um, outro.outro] : [base, com(base, campo, outro)];
      if ((await depois(um)) === (await depois(dois))) sumiram.push(campo);
    }
    expect(sumiram).toEqual([]);
  });

  it("negócios: com o nome combinado de cada campo", async () => {
    const [mover, tarefa, inscrever] = await Promise.all(
      (["negocios.mover", "negocios.tarefa", "negocios.inscrever"] as const).map(async (chave) => {
        const { base } = await PROVAS[chave === "negocios.inscrever" ? "negocios.tarefa" : chave]();
        const fluxo = await valor<string>("select id from public.followup_flow_pointers where organization_id = $1 and name = 'Sequência um'", [c.org]);
        const conteudo = chave === "negocios.inscrever" ? { negocio_ids: base.negocio_ids, fluxo_id: fluxo } : base;
        return Object.keys((await op(chave).prever(c.ctx, op(chave).conteudo.parse(conteudo))).itens[0]!.depois).sort();
      }),
    );
    expect(mover).toEqual(["etapa_id", "motivo_da_perda", "motivo_do_ganho", "nota"]);
    expect(tarefa).toEqual(["contato_id", "descricao", "prioridade", "responsavel_id", "titulo", "vence_em"]);
    expect(inscrever).toEqual(["agente", "canal_id", "contato_id", "fluxo_id", "ritmo", "vaga"]);
  });
});

/**
 * Colunas que a pessoa não precisa ler, cada uma com o porquê. O resto da linha gravada, preenchido por nós ou pelo
 * banco, tem de estar no "depois". Coluna nova com valor padrão reprova aqui até alguém decidir.
 */
const DE_TODA_LINHA = ["id", "organization_id", "created_at", "updated_at", "created_by"];
const TECNICAS: Record<string, string[]> = {
  crm_tasks: [
    "status", // Toda tarefa nasce aberta.
    "lead_id", // O alvo do item.
    "source_kind", // A missão de onde a proposta saiu.
  ],
  crm_pipelines: [
    "slug", // Sai do nome.
    "position", // Vai para o fim da lista.
    "is_archived", // Nasce ativo.
    "is_client_pipeline", // Desligado: funil comum.
    "settings", // Vazio, conferido no teste do funil.
  ],
  crm_stages: ["slug", "position", "pipeline_id", "is_archived", "requires_human", "last_change_actor_kind", "last_change_actor_id", "last_change_at"],
  calendar_event_types: [
    "slug", "position",
    // Serviço com vaga e agenda externa: desligados, e só a tela liga.
    "service_enabled", "booking_mode", "service_timezone", "service_publication_mode", "service_revision", "google_event_uses_slot",
    // Vazios: o lembrete sai com o texto padrão, e sempre com o link.
    "reminder_bodies", "reminder_sem_link_offsets_minutes",
  ],
  attendant_availability: [
    "user_id", // O alvo do item.
    "capacity_unlimited", "online_any_time", // Desligados: vale a capacidade que aparece.
  ],
  followup_flow_pointers: ["surface", "active_version_id"],
  ai_agents: [
    "kind", "priority", "is_default", "operation_mode", "operation_revision", "channel", // Um agente comum.
    "is_active", // Quem liga e desliga é a pausa, que aparece.
    "config", "guardrails", // Do formato antigo: este agente lê a versão.
    "system_prompt", "model", // Cópia do que está na versão.
  ],
  ai_agent_versions: ["agent_id", "version_number", "status"],
  org_memory_entries: ["source", "status"],
};
/** O que a linha traz de valor e a proposta não disse. Nulo é ausência. */
const naoDito = (tabela: string, linha: Linha, dito: Linha) =>
  Object.fromEntries(
    Object.entries(linha).filter(
      ([k, v]) => v !== null && ![...DE_TODA_LINHA, ...TECNICAS[tabela]!].includes(k) && !(k in dito && iguais(v, dito[k])),
    ),
  );
const ordenado = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(ordenado)
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, ordenado(x)]))
  : v;
const iguais = (a: unknown, b: unknown) => JSON.stringify(ordenado(a)) === JSON.stringify(ordenado(b));
/** Nada além do dito, e o dito gravado como dito. */
const exata = (tabela: string, linha: Linha, dito: Linha) => {
  expect(naoDito(tabela, linha, dito)).toEqual({});
  for (const [k, v] of Object.entries(dito)) expect([tabela, k, ordenado(linha[k] ?? null)]).toEqual([tabela, k, ordenado(v ?? null)]);
};
const comNovas = ({ nome, descricao, ...resto }: Linha) => ({ name: nome, description: descricao, ...resto });

describe("a linha gravada é a que a pessoa leu, com o que o banco preenche sozinho", () => {
  let e: Cenario;
  beforeAll(async () => { e = await empresa(); });

  async function funilIgual(id: unknown, depois: Linha) {
    const { etapas, vocabulary, ...funil } = depois as { etapas: Linha[]; vocabulary: string[] } & Linha;
    const linha = await linhaDe("crm_pipelines", id);
    expect(Object.values(linha.vocabulary as Linha).sort()).toEqual([...vocabulary].sort());
    expect(Object.values(linha.settings as Linha).flatMap((v) => (Array.isArray(v) ? v : []))).toEqual([]);
    exata("crm_pipelines", { ...linha, vocabulary: null }, comNovas(funil));
    const gravadas = await linhas<{ l: Linha }>("select to_jsonb(s) as l from public.crm_stages s where pipeline_id = $1 order by position", [id]);
    expect(gravadas).toHaveLength(etapas.length);
    gravadas.forEach(({ l }, i) => {
      const { chave: _chave, ...etapa } = etapas[i]!;
      exata("crm_stages", l, etapa);
    });
  }
  async function agenteIgual(id: unknown, versao: unknown, depois: Linha, funilId: string | null) {
    const { nome, descricao, instrucoes, capacidades, modelo, pausado, com_numero, funil: _funil, ...config } = depois as Linha & { modelo: Linha };
    const agente = await linhaDe("ai_agents", id);
    expect([agente.paused_at !== null, agente.published_version_id]).toEqual([pausado, null]);
    exata("ai_agents", { ...agente, paused_at: null }, { name: nome, description: descricao });
    const linha = await linhaDe("ai_agent_versions", versao);
    expect(linha.channel_session_id !== null).toBe(com_numero);
    exata("ai_agent_versions", linha, { ...config, ...modelo, system_prompt: instrucoes, tool_ids: capacidades, ...(funilId ? { pipeline_ids: [funilId] } : {}) });
  }
  const fluxoIgual = async (id: unknown, { nome, grafo, gatilho, ao_assumir, is_active, ...resto }: Linha) => {
    const linha = await linhaDe("followup_flow_pointers", id);
    exata("followup_flow_pointers", linha, {
      name: nome, draft_graph: grafo, trigger_config: gatilho, handoff_policy: ao_assumir, status: is_active ? "active" : "disabled", ...resto,
    });
    expect(ordenado((await linhaDe("followup_flow_versions", linha.active_version_id)).graph)).toEqual(ordenado(grafo));
  };

  it("funil.criar, com as etapas de fábrica e com as pedidas, e o primeiro funil da empresa", async () => {
    for (const conteudo of [{ nome: "De fábrica" }, { nome: "Pedido", etapas: [ETAPA, ...FECHAMENTO] }]) {
      const [item] = await aplicar(e, "funil.criar", conteudo);
      await funilIgual(item!.recibo!.alvo_id, item!.depois);
      expect(item!.depois.is_default).toBe(false);
    }
    const nova = await empresa();
    await pool.query("update public.crm_pipelines set is_archived = true, is_default = false where organization_id = $1", [nova.org]);
    const p = await propor(nova.ctx, op("funil.criar"), { nome: "O primeiro" });
    expect(p.itens[0]!.depois.is_default).toBe(true);
    // Outro funil entrou antes: este não nasceria mais como o padrão que a pessoa leu.
    await aplicar(nova, "funil.criar", { nome: "Chegou antes" });
    expect(await op("funil.criar").conferir(nova.ctx, p, p.itens[0]!)).toMatchObject({ situacao: "recusado", motivo: "mudou_desde_a_previa" });
  });

  it("funil.etapas: a etapa nova e a ajustada", async () => {
    const [nova, ajustada] = [
      (await aplicar(e, "funil.etapas", { funil_id: e.funil, criar: [{ nome: "Conferência", depois_de: e.aberta[0] }] }))[0]!,
      e.aberta[1]!,
    ];
    const { depois_de, ...depois } = nova.depois;
    const linha = await linhaDe("crm_stages", nova.recibo!.alvo_id);
    exata("crm_stages", linha, { is_won: false, is_lost: false, ...depois });
    expect(await valor("select id from public.crm_stages where pipeline_id = $1 and position < $2 order by position desc limit 1", [e.funil, linha.position])).toBe(depois_de);

    const antes = await linhaDe("crm_stages", ajustada);
    const [item] = await aplicar(e, "funil.etapas", { funil_id: e.funil, alterar: [{ etapa_id: ajustada, nome: "Outro nome", horas: 12 }] });
    const agora = await linhaDe("crm_stages", ajustada);
    exata("crm_stages", agora, { ...antes, ...item!.depois, updated_at: agora.updated_at, last_change_at: agora.last_change_at, last_change_actor_kind: agora.last_change_actor_kind, last_change_actor_id: agora.last_change_actor_id });
  });

  it("agenda.tipo novo e agenda.jornada de quem ainda não tinha disponibilidade", async () => {
    const [tipo] = await aplicar(e, "agenda.tipo", { criar: TIPO });
    exata("calendar_event_types", await linhaDe("calendar_event_types", tipo!.recibo!.alvo_id), tipo!.depois);

    const jornada = { jornadas: [{ pessoa_id: e.colega, jornada: JORNADA }] };
    const antiga = await propor(e.ctx, op("agenda.jornada"), jornada);
    const [item] = await aplicar(e, "agenda.jornada", jornada);
    const id = await valor("select id from public.attendant_availability where user_id = $1", [e.colega]);
    const { jornada: schedule, ...plantao } = item!.depois;
    exata("attendant_availability", await linhaDe("attendant_availability", id), { schedule, ...plantao });
    // Quem ganhou disponibilidade no meio do caminho não é mais quem a pessoa leu.
    await pool.query("update public.attendant_availability set schedule = '{}', is_available = true where id = $1", [id]);
    expect(await op("agenda.jornada").conferir(e.ctx, antiga, antiga.itens[0]!)).toMatchObject({ motivo: "mudou_desde_a_previa" });
  });

  it("retorno.fluxo novo, alterado e religado, e retorno.reverter", async () => {
    const [novo] = await aplicar(e, "retorno.fluxo", { nome: "Retomar", escada: ESCADA });
    const id = novo!.recibo!.alvo_id;
    await fluxoIgual(id, novo!.depois);
    await pool.query("update public.followup_flow_pointers set status = 'disabled' where id = $1", [id]);
    // O mesmo texto em um fluxo desligado: publicar liga, e isso é a mudança.
    const [religado] = await aplicar(e, "retorno.fluxo", { fluxo_id: id, nome: "Retomar", escada: ESCADA });
    expect([religado!.antes!.is_active, religado!.depois.is_active]).toEqual([false, true]);
    await fluxoIgual(id, { send_when_assigned: false, ...religado!.depois });

    await aplicar(e, "retorno.fluxo", { fluxo_id: id, nome: "Retomar", grafo: grafoDe("Outro texto") });
    const [volta] = await aplicar(e, "retorno.reverter", { fluxo_id: id, versao_id: novo!.recibo!.versao });
    const ativa = await valor("select active_version_id from public.followup_flow_pointers where id = $1", [id]);
    expect(ativa).toBe(volta!.depois.versao_id);
    expect(ordenado((await linhaDe("followup_flow_versions", ativa)).graph)).toEqual(ordenado(volta!.depois.grafo));
  });

  it("operacao.montar e agente.criar: cada parte da planta, e o agente com tudo o que a versão traz", async () => {
    const itens = await aplicar(e, "operacao.montar", {
      funil: { nome: "Da planta", etapas: [ETAPA, ...FECHAMENTO] },
      tipos_de_agendamento: [{ criar: { ...TIPO, name: "Da planta" } }],
      retornos: [{ nome: "Da planta", escada: ESCADA, gatilho: { kind: "entrou_na_etapa", etapa: "chegou" } }],
      agente: { nome: "Da planta", instrucoes: "Atenda com cordialidade." },
    });
    const de = (tipo: string) => itens.find((i) => i.alvo_tipo === tipo)!;
    const funil = de("funil").recibo!;
    await funilIgual(funil.alvo_id, de("funil").depois);
    exata("calendar_event_types", await linhaDe("calendar_event_types", de("tipo_de_agendamento").recibo!.alvo_id), de("tipo_de_agendamento").depois);
    const { etapa_da_planta, ...fluxo } = de("fluxo_de_retorno").depois;
    const stage_id = (funil.detalhe!.etapas as Record<string, string>)[etapa_da_planta as string];
    await fluxoIgual(de("fluxo_de_retorno").recibo!.alvo_id, { ...fluxo, gatilho: { kind: "stage_change", params: { stage_id } } });
    const agente = de("agente");
    expect(agente.depois.funil).toBe("Da planta");
    await agenteIgual(agente.recibo!.alvo_id, agente.recibo!.detalhe!.versao_id, agente.depois, funil.alvo_id);

    const [sozinho] = await aplicar(e, "agente.criar", { nome: "Sozinho", instrucoes: "Atenda com cordialidade." });
    expect((sozinho!.depois.capacidades as string[]).length).toBeGreaterThan(0);
    await agenteIgual(sozinho!.recibo!.alvo_id, sozinho!.recibo!.detalhe!.versao_id, sozinho!.depois, null);
  });

  it("sem o funil da planta o agente não nasce: ele atenderia todos os funis", async () => {
    const p = await propor(e.ctx, op("operacao.montar"), { funil: { nome: "Recusado" }, agente: { nome: "Do recusado", instrucoes: "Atenda com cordialidade." } });
    await aplicar(e, "funil.criar", { nome: "Recusado" });
    const itens = await aplicarTudo(e.ctx, op("operacao.montar"), p);
    expect(itens.map((i) => [i.situacao, i.motivo])).toEqual([["recusado", "nome_de_funil_recusado"], ["pulado", "depende_do_funil"]]);
  });

  it("agente.alterar e agente.reverter: da versão no ar para a nova só muda o que apareceu, inclusive o que só vai na cópia", async () => {
    const { agente, modelo, canal } = e.agente;
    const publicada = () => valor<string>("select published_version_id from public.ai_agents where id = $1", [agente]);
    const mudou = async (fazer: () => ReturnType<typeof aplicar>) => {
      const antes = await linhaDe("ai_agent_versions", await publicada());
      const [item] = await fazer();
      const agora = await linhaDe("ai_agent_versions", await publicada());
      const ciclo = [...DE_TODA_LINHA, "version_number", "status", "published_at", "superseded_at", "provisioning_origin"];
      const campos = Object.keys(agora).filter((k) => !ciclo.includes(k) && !iguais(antes[k], agora[k]));
      expect(Object.keys(item!.depois).sort()).toEqual(campos.sort());
      for (const k of campos) expect([k, ordenado(agora[k])]).toEqual([k, ordenado(item!.depois[k])]);
      return campos;
    };
    const material = await valor<string>("insert into public.ai_knowledge_sources (organization_id, source_type, name, chunks_count) values ($1, 'faq', 'Preços', 1) returning id", [e.org]);
    expect(await mudou(() => aplicar(e, "agente.alterar", {
      agent_id: agente, instrucoes: { anexar_ao_final: "Avise o prazo." }, configuracoes: { ver_imagens: false, materiais_adicionar: [material] },
    }))).toEqual(["image_vision_enabled", "knowledge_source_ids", "system_prompt"]);
    const velha = randomUUID();
    await versaoDoAgente({ org: e.org, agente, id: velha, numero: 50, prompt: "Texto da versão antiga.", modelo, canal, autor: e.autor, status: "draft" });
    await pool.query("update public.ai_agent_versions set reserve_provider = 'openai', reserve_model = 'gpt-5-mini', multimodal_input = false, video_frames_enabled = true where id = $1", [velha]);
    expect(await mudou(() => aplicar(e, "agente.reverter", { agent_id: agente, versao_id: velha })))
      .toEqual(["image_vision_enabled", "knowledge_source_ids", "multimodal_input", "reserve_model", "reserve_provider", "system_prompt", "video_frames_enabled"]);
  });

  it("memoria.anotar", async () => {
    const [item] = await aplicar(e, "memoria.anotar", { titulo: "Horário", texto: "A loja abre às nove.", valida_ate: "2027-01-31" });
    const { titulo, texto, valida_ate } = item!.depois;
    exata("org_memory_entries", await linhaDe("org_memory_entries", item!.recibo!.alvo_id), { title: titulo, body: texto, valid_until: valida_ate });
  });

  it("negocios.tarefa e negocios.mover", async () => {
    const [tarefa] = await aplicar(e, "negocios.tarefa", { negocio_ids: [e.cliente.negocio], titulo: "Ligar", descricao: "Levar a proposta" });
    const d = tarefa!.depois;
    exata("crm_tasks", await linhaDe("crm_tasks", tarefa!.recibo!.alvo_id), {
      title: d.titulo, description: d.descricao, due_date: d.vence_em, priority: d.prioridade, assigned_to: d.responsavel_id, contact_id: d.contato_id,
    });

    const antes = await linhaDe("crm_leads", e.cliente.negocio);
    const [item] = await aplicar(e, "negocios.mover", { negocio_ids: [e.cliente.negocio], etapa_id: e.perda, motivo_da_perda: "price", nota: "Achou caro" });
    const agora = await linhaDe("crm_leads", e.cliente.negocio);
    const mudou = Object.keys(agora).filter((k) => !iguais(antes[k], agora[k]) && !["updated_at", "position_in_stage"].includes(k)).sort();
    // Ficar encerrado, desde quando e a partir de qual etapa é o que a etapa de perda quer dizer.
    expect(mudou.filter((k) => !["status", "closed_at", "stage_changed_at", "last_activity_at", "lost_from_stage_id"].includes(k))).toEqual(["lost_reason", "stage_id"]);
    expect([agora.stage_id, agora.lost_reason]).toEqual([item!.depois.etapa_id, item!.depois.motivo_da_perda]);
    const linhaDoTempo = await linhas<{ reason: string }>("select reason from public.crm_lead_activities where lead_id = $1", [e.cliente.negocio]);
    expect(linhaDoTempo.map((l) => l.reason).join("|")).toContain(item!.depois.nota);
  });
});

describe("quem escreve pela sequência é o agente que a pessoa viu", () => {
  let e: Cenario;
  let fluxo: string;
  let certo: string;
  let outroFunil: string;
  const arma = (ids: string[]) => ({ enabled: true, flow_pointer_ids: ids, send_window: null });
  const inscrever = (negocio = e.cliente.negocio) => propor(e.ctx, op("negocios.inscrever"), { negocio_ids: [negocio], fluxo_id: fluxo });

  beforeAll(async () => {
    e = await empresa();
    fluxo = (await aplicar(e, "retorno.fluxo", { nome: "Escrita pela IA", grafo: grafoDaIa() }))[0]!.recibo!.alvo_id!;
    outroFunil = (await aplicar(e, "funil.criar", { nome: "Outro funil" }))[0]!.recibo!.alvo_id!;
    // Três agentes usam a sequência. O de menor id é de outro funil, e o segundo, de outro número.
    const ids = [e.agente.agente, (await agenteNoAr(e.org, e.autor, PROMPT, "Dois")).agente, (await agenteNoAr(e.org, e.autor, PROMPT, "Três")).agente].sort();
    certo = ids[2]!;
    const numero = await valor<string>("select channel_session_id from public.conversations where id = $1", [e.cliente.conversa]);
    const livre = await valor<string>("select id from public.channel_sessions where organization_id = $1 and id <> $2 order by id limit 1", [e.org, numero]);
    for (const id of ids) await naVersao(id, { followup: arma([fluxo]), canal: id === ids[1] ? livre : numero, funis: id === ids[0] ? [outroFunil] : id === certo ? [e.funil] : [] });
    e.agente.canal = numero;
  });

  it("escolhe na proposta o agente do funil e do número do negócio, mostra, e é ele que fica na inscrição", async () => {
    const p = await inscrever();
    expect(p.itens[0]!.depois).toMatchObject({ agente: certo, canal_id: e.agente.canal });
    const [item] = await aplicarTudo(e.ctx, op("negocios.inscrever"), p);
    expect([item!.situacao, item!.motivo ?? null]).toEqual(["aplicado", null]);
    const linha = await linhaDe("followup_enrollments", item!.recibo!.alvo_id);
    expect([linha.agent_id, linha.pointer_id, linha.contact_id]).toEqual([certo, item!.depois.fluxo_id, item!.depois.contato_id]);
    expect(await valor("select channel_session_id from public.conversations where id = $1", [linha.conversation_id])).toBe(item!.depois.canal_id);
    const ritmo = item!.depois.ritmo as { hora_inicio: number; hora_fim: number; fuso: string };
    const hora = await valor<number>("select extract(hour from $1::timestamptz at time zone $2)::int", [linha.next_eval_at, ritmo.fuso]);
    expect(hora).toBeGreaterThanOrEqual(ritmo.hora_inicio);
    expect(hora).toBeLessThan(ritmo.hora_fim);
  });

  it("cliente sem conversa: o número por onde vai sair aparece antes, e a conversa nasce nele", async () => {
    const cliente = await outroCliente(e);
    await pool.query("delete from public.conversations where id = $1", [cliente.conversa]);
    const [simples] = await aplicar(e, "retorno.fluxo", { nome: "Para quem é novo", escada: ESCADA });
    const [item] = await aplicar(e, "negocios.inscrever", { negocio_ids: [cliente.negocio], fluxo_id: simples!.recibo!.alvo_id });
    expect(item!.depois.canal_id).toEqual(expect.any(String));
    expect(await linhas("select channel_session_id as c from public.conversations where contact_id = $1", [cliente.contato])).toEqual([{ c: item!.depois.canal_id }]);
  });

  it.each<[string, () => Promise<unknown>, () => Promise<unknown>]>([
    ["saiu do ar", () => pool.query("update public.ai_agents set paused_at = now() where id = $1", [certo]), () => pool.query("update public.ai_agents set paused_at = null where id = $1", [certo])],
    ["não usa mais a sequência", () => naVersao(certo, { followup: arma([]) }), () => naVersao(certo, { followup: arma([fluxo]) })],
    ["mudou de número", async () => naVersao(certo, { canal: (await agenteNoAr(e.org, e.autor, PROMPT, `Livre ${randomUUID()}`)).canal }), () => naVersao(certo, { canal: e.agente.canal })],
    ["mudou de funil", () => naVersao(certo, { funis: [outroFunil] }), () => naVersao(certo, { funis: [e.funil] })],
  ])("se ele %s, recusa; a proposta nova diz que não há quem escreva", async (_caso, mudar, voltar) => {
    const cliente = await outroCliente(e);
    await pool.query("update public.conversations set channel_session_id = $2 where id = $1", [cliente.conversa, e.agente.canal]);
    const p = await inscrever(cliente.negocio);
    expect(await op("negocios.inscrever").conferir(e.ctx, p, p.itens[0]!)).toEqual({ ok: true });
    await mudar();
    try {
      expect(await op("negocios.inscrever").conferir(e.ctx, p, p.itens[0]!)).toEqual({ ok: false, situacao: "recusado", motivo: "mudou_desde_a_previa" });
      expect((await inscrever(cliente.negocio)).itens[0]).toMatchObject({ situacao: "pulado", motivo: "sem_agente_na_sequencia" });
    } finally {
      await voltar();
    }
  });

  it("sequência só de texto fixo não precisa de agente, e a inscrição fica sem nenhum, como apareceu", async () => {
    const [simples] = await aplicar(e, "retorno.fluxo", { nome: "Texto fixo", escada: ESCADA });
    const cliente = await outroCliente(e);
    const [item] = await aplicar(e, "negocios.inscrever", { negocio_ids: [cliente.negocio], fluxo_id: simples!.recibo!.alvo_id });
    expect(item!.depois.agente).toBeNull();
    expect((await linhaDe("followup_enrollments", item!.recibo!.alvo_id)).agent_id).toBeNull();
  });
});

describe("desfazer deixa a linha como estava, ligada ou desligada", () => {
  let e: Cenario;
  beforeAll(async () => { e = await empresa(); });
  /** O carimbo de quem mexeu por último anda mesmo; o resto da linha volta. */
  const CARIMBOS = ["updated_at", "last_change_at", "last_change_actor_kind", "last_change_actor_id"];
  const retrato = async (tabela: string, onde: string, id: string, fora: string[] = []) => {
    const [linha] = await linhas<{ l: Linha }>(`select to_jsonb(t) as l from public.${tabela} t where ${onde} = $1 and organization_id = $2`, [id, e.org]);
    return linha ? ordenado(Object.fromEntries(Object.entries(linha.l).filter(([k]) => ![...CARIMBOS, ...fora].includes(k)))) : null;
  };
  /** Aplica, confere que algo mudou, desfaz e devolve a linha antes e depois. */
  async function idaEVolta(chave: ChaveDeOperacao, conteudo: unknown, ler: () => Promise<unknown>) {
    const antes = await ler();
    const p = await propor(e.ctx, op(chave), conteudo);
    expect(p.itens.map((i) => i.situacao)).toEqual(["pendente"]);
    const [item] = await aplicarTudo(e.ctx, op(chave), p);
    expect([item!.situacao, item!.motivo ?? null]).toEqual(["aplicado", null]);
    expect(await ler()).not.toEqual(antes);
    await op(chave).reverter!(e.ctx, p, item!);
    expect(await ler()).toEqual(antes);
    return antes as Linha;
  }

  it.each(["active", "disabled"])("retorno.fluxo e retorno.reverter, com a sequência em %s e um rascunho aberto", async (status) => {
    const nome = `Volta ${status}`;
    const [novo] = await aplicar(e, "retorno.fluxo", { nome, escada: ESCADA });
    const id = novo!.recibo!.alvo_id!;
    const [segunda] = await aplicar(e, "retorno.fluxo", { fluxo_id: id, nome, grafo: grafoDe("Segunda versão") });
    await pool.query("update public.followup_flow_pointers set status = $2, draft_graph = $3 where id = $1", [id, status, JSON.stringify(grafoDe("Rascunho da equipe"))]);
    const ler = () => retrato("followup_flow_pointers", "id", id);
    const gatilho = { kind: "stage_change", params: { stage_id: e.aberta[0] } };
    const antes = await idaEVolta("retorno.fluxo", { fluxo_id: id, nome: `${nome} nova`, grafo: grafoDe("Outro texto"), gatilho, ao_assumir: "cancel" }, ler);
    expect([antes.status, antes.active_version_id]).toEqual([status, segunda!.recibo!.versao]);
    await idaEVolta("retorno.reverter", { fluxo_id: id, versao_id: novo!.recibo!.versao }, ler);
  });

  it.each([[true, false], [false, true]])("agenda.tipo com o lembrete em %s", async (de, para) => {
    const [tipo] = await aplicar(e, "agenda.tipo", { criar: { ...TIPO, name: `Volta ${de}`, reminder_enabled: de, requires_confirmation: de }, ativo: de });
    const id = tipo!.recibo!.alvo_id!;
    await idaEVolta(
      "agenda.tipo",
      { tipo_id: id, alterar: { reminder_enabled: para, reminder_email_enabled: true, requires_confirmation: para, description: "Outro", reminder_extra_offsets_minutes: [180] } },
      () => retrato("calendar_event_types", "id", id, ["service_revision"]),
    );
  });

  it.each([true, false])("funil.etapas com o aviso em %s", async (de) => {
    const id = e.aberta[0]!;
    await pool.query("update public.crm_stages set avisar_na_central = $2, agent_id = $3 where id = $1", [id, de, de ? e.agente.agente : null]);
    await idaEVolta(
      "funil.etapas",
      { funil_id: e.funil, alterar: [{ etapa_id: id, nome: "Outro nome", avisar_equipe: !de, agente_id: de ? null : e.agente.agente, probabilidade: 40, horas: 5, descricao: "Texto" }] },
      () => retrato("crm_stages", "id", id),
    );
  });

  it.each([
    ["nunca teve disponibilidade", null],
    ["tem o plantão ligado e nenhum horário", { ligado: true, horario: {} }],
    ["tem o plantão desligado e um horário", { ligado: false, horario: { ...JORNADA, timezone: "America/Manaus" } }],
  ])("agenda.jornada de quem %s", async (_caso, inicial) => {
    await pool.query("delete from public.attendant_availability where user_id = $1", [e.colega]);
    if (inicial) {
      await pool.query("insert into public.attendant_availability (organization_id, user_id, is_available, capacity, schedule) values ($1, $2, $3, 7, $4)", [
        e.org, e.colega, inicial.ligado, JSON.stringify(inicial.horario),
      ]);
    }
    await idaEVolta("agenda.jornada", { jornadas: [{ pessoa_id: e.colega, jornada: JORNADA }] }, () => retrato("attendant_availability", "user_id", e.colega));
  });

  it("agenda.jornada: o plantão que a pessoa ligou depois de aplicar não some ao desfazer", async () => {
    await pool.query("delete from public.attendant_availability where user_id = $1", [e.colega]);
    const p = await propor(e.ctx, op("agenda.jornada"), { jornadas: [{ pessoa_id: e.colega, jornada: JORNADA }] });
    const [item] = await aplicarTudo(e.ctx, op("agenda.jornada"), p);
    await pool.query("update public.attendant_availability set is_available = true where user_id = $1", [e.colega]);
    await op("agenda.jornada").reverter!(e.ctx, p, item!);
    expect(await retrato("attendant_availability", "user_id", e.colega)).toMatchObject({ is_available: true, schedule: {} });
  });

  it.each([["pausado", true], ["atendendo", false]])("agente.alterar e agente.reverter com o agente %s", async (_caso, pausado) => {
    const { agente, versao, modelo, canal } = await agenteNoAr(e.org, e.autor, PROMPT, `Volta ${pausado}`);
    await pool.query("update public.ai_agents set paused_at = case when $2 then now() end where id = $1", [agente, pausado]);
    const antiga = randomUUID();
    await versaoDoAgente({ org: e.org, agente, id: antiga, numero: 9, prompt: "Texto antigo.", modelo, canal, autor: e.autor, status: "superseded" });
    // Desfazer publica uma versão igual à de antes, com outro número: compara-se o agente e o conteúdo no ar.
    const ler = async () => {
      const noAr = await valor<string>("select published_version_id from public.ai_agents where id = $1", [agente]);
      return {
        agente: await retrato("ai_agents", "id", agente, ["published_version_id", "operation_revision"]),
        versao: await retrato("ai_agent_versions", "id", noAr, ["id", "version_number", "created_at", "created_by", "published_at", "superseded_at"]),
      };
    };
    expect(await valor("select published_version_id from public.ai_agents where id = $1", [agente])).toBe(versao);
    await idaEVolta("agente.alterar", { agent_id: agente, instrucoes: { anexar_ao_final: "Avise o prazo." }, configuracoes: { ver_imagens: false } }, ler);
    await idaEVolta("agente.reverter", { agent_id: agente, versao_id: antiga }, ler);
  });
});

describe("ganhar e perder um negócio com valor mensal", () => {
  const financeiro = (estado: "ativo" | "suspenso") => pool.query("update public.modulos_instalados set estado = $1 where modulo = 'financeiro'", [estado]);
  afterEach(() => financeiro("ativo"));
  beforeAll(async () => {
    await pool.query("select public.fn_modulo_instalar($1, gen_random_uuid(), 'financeiro')", [plataforma]);
  });
  interface Caso { suspenso?: boolean; opcao?: boolean; conta?: boolean; valor?: number | null; molde?: { ativo: boolean; pelaPerda: boolean } }
  async function cenario({ opcao = true, conta = true, valor: mensal = 15_000, molde }: Caso = {}) {
    const e = await empresa();
    await pool.query("update public.organizations set settings = settings || $2::jsonb where id = $1", [e.org, JSON.stringify({ financeiro: { recorrencia_no_ganho: opcao } })]);
    const contaId = conta || molde ? await valor<string>("insert into public.financial_accounts (organization_id, name) values ($1, 'Conta fictícia') returning id", [e.org]) : null;
    await pool.query("update public.crm_leads set recurring_value_cents = $2, recurring_period = $3, recurring_months = $4 where id = $1", [
      e.cliente.negocio, mensal, mensal ? "monthly" : null, mensal ? 12 : null,
    ]);
    if (molde) {
      await pool.query(
        `insert into public.recurring_entries (organization_id, crm_lead_id, name, account_id, direction, amount_cents, day_of_month, is_active, desativada_pela_perda)
         values ($1, $2, 'Recorrência fictícia', $3, 'in', 9000, 7, $4, $5)`,
        [e.org, e.cliente.negocio, contaId, molde.ativo, molde.pelaPerda],
      );
    }
    const cobranca = async () =>
      (await linhas<{ c: Linha }>(
        `select jsonb_build_object('valor_cents', amount_cents, 'dia_do_mes', day_of_month, 'ate', ends_on) as c
           from public.recurring_entries where crm_lead_id = $1 and is_active`, [e.cliente.negocio],
      ))[0]?.c ?? null;
    return { e, cobranca };
  }
  const mover = (e: Cenario, para: "ganho" | "perda") => ({
    negocio_ids: [e.cliente.negocio], etapa_id: e[para], ...(para === "perda" ? { motivo_da_perda: "price" } : {}),
  });

  it.each<[string, "ganho" | "perda", Caso, string | null]>([
    ["cria a cobrança", "ganho", {}, "cria_cobranca_mensal"],
    ["religa a que a perda tinha desligado", "ganho", { molde: { ativo: false, pelaPerda: true } }, "cria_cobranca_mensal"],
    ["não religa a que a equipe desligou", "ganho", { molde: { ativo: false, pelaPerda: false } }, null],
    ["segue com a que já está ligada", "ganho", { molde: { ativo: true, pelaPerda: false } }, null],
    ["não cria com a opção da empresa desligada", "ganho", { opcao: false }, null],
    ["não cria sem conta onde o dinheiro caia", "ganho", { conta: false }, null],
    ["não cria sem valor mensal", "ganho", { valor: null }, null],
    ["desliga a cobrança", "perda", { molde: { ativo: true, pelaPerda: false } }, "encerra_cobranca_mensal"],
    ["desliga mesmo com a opção da empresa desligada", "perda", { opcao: false, molde: { ativo: true, pelaPerda: false } }, "encerra_cobranca_mensal"],
    ["desliga também com o financeiro suspenso", "perda", { suspenso: true, molde: { ativo: true, pelaPerda: false } }, "encerra_cobranca_mensal"],
    ["não cria com o financeiro suspenso", "ganho", { suspenso: true }, null],
    ["não tem o que desligar", "perda", {}, null],
  ])("%s: a prévia diz o que o sistema faz, e com cobrança nenhuma permissão da tarefa basta", async (_nome, para, caso, codigo) => {
    const { e, cobranca } = await cenario(caso);
    await financeiro(caso.suspenso ? "suspenso" : "ativo");
    const antes = await cobranca();
    const previsao = await op("negocios.mover").prever(e.ctx, op("negocios.mover").conteudo.parse(mover(e, para)));
    expect(previsao.efeitos.filter((x) => x.codigo.endsWith("cobranca_mensal"))).toEqual(codigo ? [{ classe: "dispara_automacao", codigo, quantidade: 1 }] : []);
    expect(cabeNoMandato(op("negocios.mover"), previsao)).toBe(codigo === null);
    expect(await cobranca()).toEqual(antes);

    const [item] = await aplicar(e, "negocios.mover", mover(e, para));
    const depois = await cobranca();
    expect(iguais(antes, depois)).toBe(codigo === null);
    expect("cobranca_mensal" in item!.depois).toBe(codigo !== null);
    if (codigo) expect(ordenado([item!.antes!.cobranca_mensal, item!.depois.cobranca_mensal])).toEqual(ordenado([antes, depois]));
  });

  it("mover para a etapa que inicia uma sequência mostra o crédito de IA e os passos dela, como colocar nela", async () => {
    const { e } = await cenario({ valor: null });
    const gatilho = { kind: "stage_change", params: { stage_id: e.aberta[0] }, move_to_stage_on_reply: e.ganho };
    const [fluxo] = await aplicar(e, "retorno.fluxo", { nome: "Escrita pela IA", grafo: grafoDaIa(), gatilho });
    const id = fluxo!.recibo!.alvo_id;
    await naVersao(e.agente.agente, { followup: { enabled: true, flow_pointer_ids: [id], send_window: null } });
    const destino = { negocio_ids: [e.cliente.negocio], etapa_id: e.aberta[0] };
    const { efeitos } = await propor(e.ctx, op("negocios.mover"), destino);
    const daSequencia = { quantidade: 1, origem: "Escrita pela IA", origem_id: id };
    expect(efeitos).toEqual([
      { classe: "fala_com_cliente", codigo: "sequencia_da_etapa", ...daSequencia },
      { classe: "gasta_credito", codigo: "ia_escreve_a_mensagem", ...daSequencia },
      { classe: "dispara_automacao", codigo: "sequencia_move_o_negocio", ...daSequencia },
    ]);
  });

  it("se o valor mensal muda depois da prévia, o negócio não é movido com o valor que ninguém leu", async () => {
    const { e, cobranca } = await cenario();
    const p = await propor(e.ctx, op("negocios.mover"), mover(e, "ganho"));
    await pool.query("update public.crm_leads set recurring_value_cents = 99000 where id = $1", [e.cliente.negocio]);
    const [item] = await aplicarTudo(e.ctx, op("negocios.mover"), p);
    expect([item!.situacao, item!.motivo, await cobranca()]).toEqual(["recusado", "mudou_desde_a_previa", null]);
  });

  it("retorno que move o negócio quando o cliente responde avisa que move", async () => {
    const { e } = await cenario();
    const gatilho = { kind: "stage_change", params: { stage_id: e.aberta[0] } };
    const codigos = async (extra: Linha) =>
      (await propor(e.ctx, op("retorno.fluxo"), { nome: "Move ao responder", escada: ESCADA, gatilho: { ...gatilho, ...extra } })).efeitos.map((x) => x.codigo);
    expect(await codigos({})).toEqual(["gatilho_stage_change"]);
    expect(await codigos({ move_to_stage_on_reply: e.ganho })).toEqual(["gatilho_stage_change", "sequencia_move_o_negocio"]);
    const [fluxo] = await aplicar(e, "retorno.fluxo", { nome: "Move ao responder", escada: ESCADA, gatilho: { ...gatilho, move_to_stage_on_reply: e.ganho } });
    const inscrever = await propor(e.ctx, op("negocios.inscrever"), { negocio_ids: [e.cliente.negocio], fluxo_id: fluxo!.recibo!.alvo_id });
    expect(inscrever.efeitos.map((x) => x.codigo)).toEqual(["entra_na_sequencia", "sequencia_move_o_negocio"]);
  });
});
