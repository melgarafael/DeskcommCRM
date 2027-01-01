import type { SupabaseClient } from "@supabase/supabase-js";

import { moduloLigado } from "@/lib/instalacao/modulos";
import { diaNoFuso, esperandoDesde, limitesDoDia } from "@/lib/operacao/regras";
import { buscaEmLotes, BYTES_DE_VALORES_POR_LOTE } from "@/lib/supabase/em-lotes";
import { lerPaginado } from "@/lib/supabase/pagina";

import { fusoDaEmpresa, ler, semPessoal } from "../analise/banco";
import type { ChaveDeMetrica, EventoDeRotina, TipoDeVinculo } from "../contratos";
import { agentesForaDoRecorte, contatosAoAlcance, conversasAoAlcance, negociosAoAlcance, type Recorte } from "../ferramentas/alcance";
import { calcularMetrica, conversasEsperando } from "../metricas/calcular";
import { reguaDaEspera } from "../metricas/espera";
import { diaMais } from "../metricas/medir";
import { LIMIAR_DO_EVENTO } from "../respostas";

export interface PedidoDeDeteccao {
  admin: SupabaseClient;
  orgId: string;
  rotinaId: string;
  parametros: Record<string, string | number | boolean>;
  /** Quantos alvos cabem na tarefa. */
  limite: number;
  agora?: Date;
}
export interface DisparoDetectado {
  /** Identifica o acontecimento: a mesma chave na mesma rotina nunca cria duas tarefas. */
  chave: string;
  vinculos: { tipo: TipoDeVinculo; alvo_id: string }[];
  quantidade: number;
}

interface Contexto extends PedidoDeDeteccao {
  agora: Date;
  /** Fato anterior à rotina não dispara nos eventos de acontecimento; situação que ainda dura, dispara. */
  criadaEm: string;
  /** O que a rotina escolheu, quando vale; `limiar` põe o padrão do evento no lugar do que falta. */
  escolhido: number | null;
  limiar: number;
  recorte: Recorte;
}
type Fatos = (c: Contexto) => Promise<DisparoDetectado[]>;

const DIA_MS = 86_400_000;
const MINUTO_MS = 60_000;
const fato = (chave: string, tipo: TipoDeVinculo, alvo_id: string): DisparoDetectado => ({
  chave, vinculos: [{ tipo, alvo_id }], quantidade: 1,
});
const antes = (c: Contexto, ms: number) => new Date(c.agora.getTime() - ms).toISOString();
/** Acontecimentos: desde que a rotina existe, com folga de dois dias para o relógio que ficou parado. */
const desdeQuando = (c: Contexto) => new Date(Math.max(Date.parse(c.criadaEm), c.agora.getTime() - 2 * DIA_MS)).toISOString();
const texto = (valor: unknown): string | null => (typeof valor === "string" && valor !== "" ? valor : null);

async function todas<T>(onde: string, pagina: Parameters<typeof lerPaginado<T>>[0]): Promise<T[]> {
  // Leitura cortada não é falha aqui: a ordem põe o mais novo na frente, e o resto entra nas próximas rodadas.
  const { linhas, erro } = await lerPaginado<T>(pagina);
  if (erro) throw new Error(`${onde}: ${erro}`);
  return linhas;
}
async function emLotes<T>(onde: string, ...args: Parameters<typeof buscaEmLotes<T>>): Promise<T[]> {
  const { data, error } = await buscaEmLotes<T>(...args);
  if (error) throw new Error(`${onde}: ${error.message}`);
  return data;
}

interface ItemAplicado {
  alvo_id: string | null;
  aplicado_em: string | null;
  recibo: { alvo_id?: string | null; detalhe?: { versao_id?: string; rascunho_id?: string } } | null;
}
/** Mudança feita por um trabalhador no mesmo momento: é efeito dele, não acontecimento novo. */
const perto = (a: string | null, b: string) => a !== null && Math.abs(Date.parse(a) - Date.parse(b)) <= 5 * MINUTO_MS;

const negocioParado: Fatos = async (c) => {
  const { admin, orgId } = c;
  const limite = antes(c, c.limiar * DIA_MS);
  const funil = c.recorte.pipeline_id;
  const leads = await todas<{ id: string; created_at: string; last_activity_at: string | null }>("negócios parados", (de, ate, contar) => {
    let consulta = semPessoal(admin)
      .from("crm_leads").select("id, created_at, last_activity_at", contar ? { count: "exact" } : undefined)
      .eq("organization_id", orgId).eq("status", "open").is("nao_comercial_em", null).not("contact_id", "is", null)
      .or(`last_activity_at.lte.${limite},and(last_activity_at.is.null,created_at.lte.${limite})`);
    if (funil) consulta = consulta.eq("pipeline_id", funil);
    return consulta.order("last_activity_at", { ascending: false, nullsFirst: false }).order("id").range(de, ate);
  });
  const itens = await emLotes<ItemAplicado>("itens dos negócios", leads.map((l) => l.id), (lote) =>
    admin
      .from("trabalhadores_itens").select("alvo_id, aplicado_em, recibo")
      .eq("organization_id", orgId).eq("alvo_tipo", "negocio").in("alvo_id", lote).not("aplicado_em", "is", null),
  );
  const nossos = new Map<string, string[]>();
  for (const i of itens) nossos.set(i.alvo_id!, [...(nossos.get(i.alvo_id!) ?? []), i.aplicado_em!]);
  return leads.flatMap((l) => {
    const base = l.last_activity_at ?? l.created_at;
    // O último movimento foi de um trabalhador: só volta a disparar depois que outra pessoa mexer.
    if (nossos.get(l.id)?.some((em) => perto(em, base))) return [];
    return [fato(`negocio_parado:${l.id}:${Date.parse(base)}`, "negocio", l.id)];
  });
};

const clienteAguardando: Fatos = async (c) => {
  const { longa } = await reguaDaEspera(c.admin, c.orgId, c.agora, c.escolhido);
  return (await conversasEsperando(c.admin, c.orgId, c.agora))
    .filter(longa)
    .map((conversa) => fato(`cliente_aguardando:${conversa.id}:${Date.parse(esperandoDesde(conversa)!)}`, "conversa", conversa.id));
};

const orcamentoSemResposta: Fatos = async (c) => {
  const { admin, orgId } = c;
  if (!(await moduloLigado(admin, "propostas", orgId))) return [];
  const enviados = await todas<{ id: string; contact_id: string; lead_id: string | null; sent_at: string }>("orçamentos", (de, ate, contar) =>
    semPessoal(admin)
      .from("crm_proposals").select("id, contact_id, lead_id, sent_at", contar ? { count: "exact" } : undefined)
      .eq("organization_id", orgId).eq("status", "enviada").not("contact_id", "is", null)
      .lte("sent_at", antes(c, c.limiar * DIA_MS)).gte("sent_at", antes(c, 90 * DIA_MS))
      .order("sent_at", { ascending: false }).order("id").range(de, ate)
      .returns<{ id: string; contact_id: string; lead_id: string | null; sent_at: string }[]>(),
  );
  const conversas = await emLotes<{ contact_id: string; last_inbound_at: string | null }>(
    "respostas aos orçamentos", [...new Set(enviados.map((o) => o.contact_id))],
    (lote) =>
      admin
        .from("conversations").select("contact_id, last_inbound_at")
        .eq("organization_id", orgId).in("contact_id", lote).not("last_inbound_at", "is", null),
  );
  const ultima = new Map<string, number>();
  for (const l of conversas) ultima.set(l.contact_id, Math.max(ultima.get(l.contact_id) ?? 0, Date.parse(l.last_inbound_at!)));
  return enviados
    .filter((o) => (ultima.get(o.contact_id) ?? 0) <= Date.parse(o.sent_at))
    .map((o) =>
      o.lead_id
        ? fato(`orcamento_sem_resposta:${o.id}`, "negocio", o.lead_id)
        : fato(`orcamento_sem_resposta:${o.id}`, "contato", o.contact_id));
};

const faltaNaAgenda: Fatos = async (c) => {
  const { admin, orgId } = c;
  const faltas = await todas<{ id: string; contact_id: string }>("faltas", (de, ate, contar) =>
    admin
      .from("calendar_appointments").select("id, contact_id", contar ? { count: "exact" } : undefined)
      .eq("organization_id", orgId).eq("status", "no_show").not("contact_id", "is", null)
      .gte("updated_at", desdeQuando(c)).gte("starts_at", antes(c, 30 * DIA_MS))
      .order("updated_at", { ascending: false }).order("id").range(de, ate).returns<{ id: string; contact_id: string }[]>(),
  );
  const podem = new Set(
    (await emLotes<{ id: string }>("contatos das faltas", [...new Set(faltas.map((f) => f.contact_id))], (lote) =>
      semPessoal(admin).from("contacts").select("id").eq("organization_id", orgId).eq("is_anonymized", false).in("id", lote),
    )).map((p) => p.id),
  );
  return faltas.filter((f) => podem.has(f.contact_id)).map((f) => fato(`falta_na_agenda:${f.id}`, "contato", f.contact_id));
};

const respostaForaDoConhecimento: Fatos = async (c) => {
  const { admin, orgId } = c;
  const desde = desdeQuando(c);
  const [passagens, buscas] = await Promise.all([
    todas<{ conversation_id: string; em: string }>("passagens por falta de resposta", (de, ate, contar) =>
      admin
        .from("passagens_de_atendimento").select("conversation_id, em:criado_em", contar ? { count: "exact" } : undefined)
        .eq("organization_id", orgId).eq("motivo_codigo", "low_confidence").gte("criado_em", desde)
        .order("criado_em", { ascending: false }).order("id").range(de, ate),
    ),
    todas<{ job_id: string; created_at: string }>("buscas sem resultado", (de, ate, contar) =>
      admin
        .from("knowledge_searches").select("job_id, created_at", contar ? { count: "exact" } : undefined)
        .eq("organization_id", orgId).eq("hits", 0).neq("author_kind", "human").not("job_id", "is", null).gte("created_at", desde)
        .order("created_at", { ascending: false }).order("id").range(de, ate).returns<{ job_id: string; created_at: string }[]>(),
    ),
  ]);
  const turnos = new Map(
    (await emLotes<{ job_id: string; conversation_id: string }>("turnos das buscas", [...new Set(buscas.map((b) => b.job_id))], (lote) =>
      admin
        .from("agent_turn_traces").select("job_id, conversation_id")
        .eq("organization_id", orgId).in("job_id", lote).not("conversation_id", "is", null)
        .returns<{ job_id: string; conversation_id: string }[]>(),
    )).map((t) => [t.job_id, t.conversation_id]),
  );
  const fuso = await fusoDaEmpresa(admin, orgId);
  const casos = [
    ...passagens,
    ...buscas.flatMap((b) => {
      const conversation_id = turnos.get(b.job_id);
      return conversation_id ? [{ conversation_id, em: b.created_at }] : [];
    }),
  ];
  const podem = new Set(
    (await emLotes<{ id: string }>("conversas sem resposta", [...new Set(casos.map((x) => x.conversation_id))], (lote) =>
      semPessoal(admin).from("conversations").select("id").eq("organization_id", orgId).eq("is_group", false).in("id", lote),
    )).map((v) => v.id),
  );
  // Uma vez por conversa por dia: dez perguntas sem resposta na mesma tarde são o mesmo assunto.
  const porChave = new Map(
    casos.filter((x) => podem.has(x.conversation_id)).map((x) => {
      const f = fato(`resposta_fora_do_conhecimento:${x.conversation_id}:${diaNoFuso(new Date(x.em), fuso)}`, "conversa", x.conversation_id);
      return [f.chave, f];
    }),
  );
  return [...porChave.values()];
};

const versaoPublicada: Fatos = async (c) => {
  const { admin, orgId } = c;
  const versoes = await todas<{ id: string; agent_id: string; published_at: string }>("versões publicadas", (de, ate, contar) =>
    admin
      .from("ai_agent_versions").select("id, agent_id, published_at", contar ? { count: "exact" } : undefined)
      .eq("organization_id", orgId).eq("status", "published").gte("published_at", desdeQuando(c))
      .order("published_at", { ascending: false }).order("id").range(de, ate)
      .returns<{ id: string; agent_id: string; published_at: string }[]>(),
  );
  if (versoes.length === 0) return [];
  const itens = await todas<ItemAplicado>("itens de agente", (de, ate, contar) =>
    admin
      .from("trabalhadores_itens").select("alvo_id, aplicado_em, recibo", contar ? { count: "exact" } : undefined)
      .eq("organization_id", orgId).eq("alvo_tipo", "agente").not("recibo", "is", null)
      .order("created_at", { ascending: false }).order("id").range(de, ate),
  );
  // Quem só mexeu no rascunho não publicou: a publicação é de uma pessoa, mesmo logo depois.
  const nossa = (v: { id: string; agent_id: string; published_at: string }) =>
    itens.some((i) => !i.recibo?.detalhe?.rascunho_id && (
      i.recibo?.detalhe?.versao_id === v.id || ((i.alvo_id ?? i.recibo?.alvo_id) === v.agent_id && perto(i.aplicado_em, v.published_at))));
  // O canal é do agente, e o funil, da versão: os dois ids são conferidos.
  const limitada = c.recorte.pipeline_id || c.recorte.canal_id;
  const fora = limitada ? await agentesForaDoRecorte(c, versoes.flatMap((v) => [v.agent_id, v.id]), c.recorte) : new Set<string>();
  return versoes.filter((v) => !nossa(v) && !fora.has(v.agent_id) && !fora.has(v.id)).map((v) => fato(`versao_publicada:${v.id}`, "versao_de_agente", v.id));
};

/** Abaixo disso, uma semana a mais ou a menos muda tudo por acaso. */
const BASE_MINIMA = { passados_para_pessoa: 20, taxa_de_fechamento: 10 } as const;

const semMudanca = new Map<string, number>();

/** Compara a última semana civil completa (segunda a domingo, no fuso da empresa) com a anterior. */
const semanaContraSemana = (evento: EventoDeRotina, metrica: keyof typeof BASE_MINIMA, sentido: 1 | -1): Fatos => async (c) => {
  const { admin, orgId } = c;
  const fuso = await fusoDaEmpresa(admin, orgId);
  const hoje = diaNoFuso(c.agora, fuso);
  const diaDaSemana = (new Date(`${hoje}T00:00:00Z`).getUTCDay() + 6) % 7;
  const segunda = diaMais(hoje, -diaDaSemana);
  const chave = `${evento}:${diaMais(segunda, -7)}`;
  if ((await jaDisparados(c, [chave])).size > 0) return [];
  // O relógio pergunta a cada minuto, e semana encerrada quase não muda: "não" vale por uma hora.
  const pergunta = [c.rotinaId, chave, c.limiar, c.recorte.pipeline_id, c.recorte.canal_id].join(":");
  if ((semMudanca.get(pergunta) ?? 0) > c.agora.getTime()) return [];
  const taxa = (deDia: string, ateDia: string) =>
    proporcaoDaSemana(c, metrica, limitesDoDia(deDia, fuso).inicio.toISOString(), limitesDoDia(ateDia, fuso).inicio.toISOString(), fuso);
  const atual = await taxa(diaMais(segunda, -7), segunda);
  const anterior = await taxa(diaMais(segunda, -14), diaMais(segunda, -7));
  if (atual !== null && anterior !== null) {
    const variacao = anterior === 0 ? (atual > 0 ? 100 : 0) : ((atual - anterior) / anterior) * 100;
    if (variacao * sentido >= c.limiar) return [{ chave, vinculos: [], quantidade: 1 }];
  }
  if (semMudanca.size > 1000) semMudanca.clear();
  semMudanca.set(pergunta, c.agora.getTime() + 60 * MINUTO_MS);
  return [];
};

async function proporcaoDaSemana(c: Contexto, metrica: ChaveDeMetrica & keyof typeof BASE_MINIMA, de: string, ate: string, fuso: string) {
  const r = await calcularMetrica(c.admin, c.orgId, {
    metrica, de, ate, fuso, pipelineId: c.recorte.pipeline_id, canalId: c.recorte.canal_id, agora: c.agora,
  });
  if (r.numerador === null || r.denominador === null || r.denominador < BASE_MINIMA[metrica]) return null;
  return r.numerador / r.denominador;
}

const FATOS: Record<EventoDeRotina, Fatos> = {
  negocio_parado: negocioParado,
  cliente_aguardando: clienteAguardando,
  resposta_fora_do_conhecimento: respostaForaDoConhecimento,
  aumento_de_transferencias: semanaContraSemana("aumento_de_transferencias", "passados_para_pessoa", 1),
  queda_de_conversao: semanaContraSemana("queda_de_conversao", "taxa_de_fechamento", -1),
  versao_publicada: versaoPublicada,
  orcamento_sem_resposta: orcamentoSemResposta,
  falta_na_agenda: faltaNaAgenda,
};

/** Os oito detectores. Só leem: servem ao relógio e à simulação da rotina. */
export const DETECTORES = Object.fromEntries(
  (Object.keys(FATOS) as EventoDeRotina[]).map((evento) => [evento, (p: PedidoDeDeteccao) => detectar(evento, p)]),
) as Record<EventoDeRotina, (pedido: PedidoDeDeteccao) => Promise<DisparoDetectado[]>>;

async function detectar(evento: EventoDeRotina, pedido: PedidoDeDeteccao): Promise<DisparoDetectado[]> {
  const vagas = await vagasNaTarefa(pedido);
  if (vagas === 0) return [];
  const { created_at } = await ler<{ created_at: string }>(
    "rotina",
    pedido.admin.from("trabalhadores_rotinas").select("created_at").eq("organization_id", pedido.orgId).eq("id", pedido.rotinaId).single(),
  );
  const limiar = LIMIAR_DO_EVENTO[evento];
  const pedidoNaTela = limiar ? Number(pedido.parametros[limiar.chave]) : 0;
  const escolhido = limiar && pedidoNaTela >= limiar.min && pedidoNaTela <= limiar.max ? pedidoNaTela : null;
  const contexto: Contexto = {
    ...pedido, agora: pedido.agora ?? new Date(), criadaEm: created_at,
    escolhido, limiar: escolhido ?? limiar?.padrao ?? 0,
    recorte: { pipeline_id: texto(pedido.parametros.pipeline_id), canal_id: texto(pedido.parametros.canal_id) },
  };
  const fatos = await FATOS[evento](contexto);
  const ja = await jaDisparados(pedido, fatos.map((f) => f.chave));
  return (await noRecorte(contexto, fatos.filter((f) => !ja.has(f.chave)))).slice(0, vagas);
}

const ALCANCE: Partial<Record<TipoDeVinculo, typeof conversasAoAlcance>> = {
  conversa: conversasAoAlcance, negocio: negociosAoAlcance, contato: contatosAoAlcance,
};
/** Só o que é do canal e do funil da rotina: o de fora não ocupa vaga na tarefa. */
async function noRecorte(c: Contexto, fatos: DisparoDetectado[]): Promise<DisparoDetectado[]> {
  if (!c.recorte.pipeline_id && !c.recorte.canal_id) return fatos;
  let ficam = fatos;
  for (const [tipo, aoAlcance] of Object.entries(ALCANCE)) {
    const ids = ficam.flatMap((f) => f.vinculos).filter((v) => v.tipo === tipo).map((v) => v.alvo_id);
    if (ids.length === 0) continue;
    const podem = await aoAlcance(c, ids, c.recorte);
    ficam = ficam.filter((f) => f.vinculos.every((v) => v.tipo !== tipo || podem.has(v.alvo_id)));
  }
  return ficam;
}

/** Tarefa que já começou não recebe alvo novo; a que espera na fila recebe até encher. O que não coube fica para a próxima. */
async function vagasNaTarefa({ admin, orgId, rotinaId, limite }: PedidoDeDeteccao): Promise<number> {
  const abertas = await ler<{ id: string; situacao: string }[]>(
    "tarefa da rotina",
    admin
      .from("trabalhadores_tarefas").select("id, situacao")
      .eq("organization_id", orgId).eq("rotina_id", rotinaId).in("situacao", ["na_fila", "em_execucao", "bloqueada"])
      .order("created_at", { ascending: false }).limit(1),
  );
  const aberta = abertas[0];
  if (!aberta) return limite;
  if (aberta.situacao !== "na_fila") return 0;
  const vinculos = await ler<unknown[]>(
    "alvos da tarefa",
    admin.from("trabalhadores_vinculos").select("id").eq("organization_id", orgId).eq("tarefa_id", aberta.id).limit(limite),
  );
  return limite - vinculos.length;
}

async function jaDisparados({ admin, orgId, rotinaId }: PedidoDeDeteccao, chaves: string[]): Promise<Set<string>> {
  const feitos = await emLotes<{ chave: string }>("disparos", chaves, (lote) =>
    admin
      .from("trabalhadores_disparos").select("chave")
      .eq("organization_id", orgId).eq("rotina_id", rotinaId).in("situacao", ["criou", "juntou"]).in("chave", lote),
    { bytesPorLote: BYTES_DE_VALORES_POR_LOTE },
  );
  return new Set(feitos.map((f) => f.chave));
}
