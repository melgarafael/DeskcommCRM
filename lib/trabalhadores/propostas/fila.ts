import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

import { loadDisclosureTemplate } from "@/lib/agent-engine/guardrails/disclosure/template";
import { applyProposal, comTravaDaMelhoria } from "@/lib/ai/apply-proposal";
import { resolverAvisoSemPendentes } from "@/lib/ai/aviso-de-anotacao-pendente";
import { audit } from "@/lib/audit";
import { roleAtLeast, type Role } from "@/lib/auth/types";
import { codificarPagina, lerPagina } from "@/lib/cadencias/paginacao";
import { pessoaisEntre } from "@/lib/inbox/contato-e-pessoal";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { nomesDosAtendentesCom } from "@/lib/users/nome-do-atendente";

import type { ChaveDeOperacao, Decisao } from "../contratos";
import { nomesDasConversas } from "../analise/consulta";
import { ensaioDaProposta } from "../ensaio/ensaio";
import { exigirQueNadaSegure, exigirQueNadaSegureAMelhoria, oQueSeguraOAgente, protegidasDaProposta, type PerguntaProtegida } from "../ensaio/protegidas";
import { testeQueVolta } from "../ensaio/volta";
import { operacaoDe } from "../operacoes";
import { idDoItem } from "../operacoes/crm-comum";
import { lerSequenciaDaProposta } from "../operacoes/negocios-mensagens";
import { retornoNoTempo } from "../operacoes/retorno-no-tempo";
import type { EfeitoPrevisto } from "../operacoes/tipos";
import type {
  AndamentoDaProposta, CampoDeProposta, EfeitoDaProposta, FiltroDeProposta, ItemDaProposta, PropostaDetalhe, PropostaResumo,
} from "../respostas";
import { andamento } from "./aplicar";
import { camposPedidos } from "./pedidos";
import { auditar, chamar, comEfeito, impressaoAtual, ler, lerProposta, RecusaDeProposta, resumo, semConfirmacao, type LinhaDaProposta } from "./comum";

/** De onde veio a linha da fila. Cada origem tem o seu dono, e é ele quem grava a decisão. */
export type OrigemDaLinha = "trabalhador" | "melhoria_da_ia" | "anotacao_do_agente";

/** `tarefa_id` e `valida_ate` nulos nas sugestões que não nasceram de tarefa. */
export type LinhaDaFila = Omit<PropostaResumo, "tarefa_id" | "valida_ate"> & {
  tarefa_id: string | null;
  valida_ate: string | null;
  origem: OrigemDaLinha;
};
export type DetalheDaFila = Omit<PropostaDetalhe, "tarefa_id" | "valida_ate"> & Pick<LinhaDaFila, "tarefa_id" | "valida_ate" | "origem">;

export interface QuemDecide {
  userId: string;
  role: Role;
}

/** Quem pode decidir sugestão que não é proposta de trabalhador: o mesmo papel da tela de cada uma. */
const PAPEL_DA_ORIGEM = { melhoria_da_ia: "admin", anotacao_do_agente: "manager" } as const;

// Melhoria descartada guarda isso na própria evidência; a tabela não tem coluna de descarte.
const MELHORIA_PENDENTE = "applied_at is null and type in ('org_memory_entry', 'playbook_bullet') and not evidence ? 'descartada_em'";

interface LinhaCrua {
  id: string;
  tarefa_id: string | null;
  operacao: ChaveDeOperacao;
  titulo: string | null;
  situacao: LinhaDaFila["situacao"];
  reversivel: boolean;
  itens_total: number;
  itens_com_efeito: number;
  itens_sem_confirmacao: number;
  valida_ate: string | null;
  criada_em: string;
  origem: OrigemDaLinha;
}

const SITUACOES_DO_FILTRO: Record<FiltroDeProposta, string> = {
  pendentes: "p.situacao = 'em_revisao'",
  decididas: "p.situacao not in ('em_revisao', 'ajuste_pedido')",
  todas: "true",
};

export async function listarFila(
  pool: pg.Pool,
  orgId: string,
  quem: QuemDecide,
  pedido: { filtro: FiltroDeProposta; cursor?: string; limite: number },
): Promise<{ data: LinhaDaFila[]; meta: { cursor: string | null; has_more: boolean } }> {
  const depois = pedido.cursor ? lerPagina(pedido.cursor) : null;
  if (pedido.cursor && !depois) throw new RecusaDeProposta("conteudo_invalido");
  const sugestoes =
    pedido.filtro === "decididas"
      ? ""
      : `union all
         select id, null, case type when 'org_memory_entry' then 'memoria.anotar' else 'agente.alterar' end, left(content, 140), 'em_revisao',
                false, 1, 0, 0, null, proposed_at, 'melhoria_da_ia'
           from public.flywheel_distiller_proposals where organization_id = $1 and ${MELHORIA_PENDENTE}
         union all
         select id, null, 'memoria.anotar', title, 'em_revisao', false, 1, 0, 0, null, created_at, 'anotacao_do_agente'
           from public.org_memory_entries where organization_id = $1 and status = 'proposed'`;
  const { rows } = await pool.query<{ linha: LinhaCrua }>(
    `with fila as (
       select p.id, p.tarefa_id, p.operacao, case when p.redigido_em is null then p.titulo end as titulo, p.situacao, p.reversivel,
              (select count(*)::int from public.trabalhadores_itens i where i.organization_id = p.organization_id and i.proposta_id = p.id) as itens_total,
              (select count(*)::int from public.trabalhadores_itens i
                where i.organization_id = p.organization_id and i.proposta_id = p.id
                  and (i.situacao in ('aplicado', 'incerto') or i.motivo in ('ficou_pela_metade', 'nao_da_para_saber'))) as itens_com_efeito,
              (select count(*)::int from public.trabalhadores_itens i
                where i.organization_id = p.organization_id and i.proposta_id = p.id
                  and (i.situacao = 'incerto' or i.motivo = 'nao_da_para_saber')) as itens_sem_confirmacao,
              p.valida_ate, p.created_at as criada_em, 'trabalhador' as origem
         from public.trabalhadores_propostas p where p.organization_id = $1 and ${SITUACOES_DO_FILTRO[pedido.filtro]}
       ${sugestoes})
     select to_jsonb(f) as linha from fila f
      where $2::timestamptz is null or (f.criada_em, f.id) < ($2::timestamptz, $3::uuid)
      order by f.criada_em desc, f.id desc limit $4`,
    [orgId, depois?.instante ?? null, depois?.id ?? null, pedido.limite + 1],
  );
  const pagina = rows.slice(0, pedido.limite).map((r) => r.linha);
  const ultima = pagina.at(-1);
  const mais = rows.length > pedido.limite;
  return {
    data: pagina.map((l) => {
      const papel = l.origem === "trabalhador" ? (operacaoDe(l.operacao)?.papelParaAprovar ?? "admin") : PAPEL_DA_ORIGEM[l.origem];
      return { ...l, papel_para_aprovar: papel, posso_decidir: roleAtLeast(quem.role, papel) };
    }),
    meta: { cursor: mais && ultima ? codificarPagina(ultima.criada_em, ultima.id) : null, has_more: mais },
  };
}

// ── Detalhe ──────────────────────────────────────────────────────────────────

/** A tela traduz o código; o servidor não escreve a frase. */
const efeitoNaTela = (e: EfeitoPrevisto): EfeitoDaProposta => ({
  classe: e.classe, descricao: e.codigo, quantidade: e.quantidade,
  ...(e.origem ? { origem: e.origem } : {}), ...(e.origem_id ? { origem_id: e.origem_id } : {}),
});
/** O nome de uma regra ou sequência pode citar alguém: sai com o texto apagado. Fica o código, ou, no que ainda não tinha um, a posição dela na proposta: duas não viram uma. */
const semNome = (nomes: readonly string[]) => ({ classe, codigo, quantidade, origem, origem_id }: EfeitoPrevisto): EfeitoPrevisto => ({
  classe, codigo, quantidade, origem_id: origem_id ?? (origem ? `nova-${nomes.indexOf(origem) + 1}` : undefined),
});

/** O que o item deixou no sistema. O que ficou pela metade, ou sem resposta, também: é preciso abrir para conferir. */
function oQueFicou(i: LinhaDaProposta["itens"][number], conteudo: unknown): ItemDaProposta["feito"] {
  const funil_id = funilDe(conteudo);
  if (i.situacao === "aplicado" && i.recibo?.alvo_id) return { tipo: i.recibo.alvo_tipo, id: i.recibo.alvo_id, funil_id };
  if (i.motivo === "ficou_pela_metade" || i.motivo === "nao_da_para_saber") return { tipo: i.alvo_tipo, id: i.alvo_id ?? idDoItem(i, i.alvo_tipo), funil_id };
  return null;
}

/** Tudo o que uma mudança cita por id, e as colunas com o nome, na ordem de preferência. */
const TABELAS_COM_NOME: ReadonlyArray<readonly [string, ...string[]]> = [
  ["ai_agents", "name"],
  ["crm_pipelines", "name"],
  ["crm_stages", "name"],
  ["crm_leads", "title"],
  ["contacts", "display_name", "name"],
  ["followup_flow_pointers", "name"],
  ["calendar_event_types", "name"],
  ["ai_knowledge_sources", "name"],
  ["ai_provider_credentials", "label"],
  ["channel_sessions", "display_name", "phone_number"],
  ["ai_agent_versions", "version_number"],
  // Citados dentro do desenho de uma sequência e no lembrete: o modelo aprovado do canal e a resposta pronta da equipe.
  ["meta_templates", "name"],
  ["message_templates", "title"],
];
const COM_MARCA_DE_PESSOAL = ["crm_leads", "contacts"];
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;

/** O nome de cada id citado nos `valores`, só do que é desta empresa. Ficha pessoal ou anonimizada fica sem nome. */
async function nomesDosIds(admin: SupabaseClient, orgId: string, valores: unknown): Promise<Map<string, string>> {
  const ids = [...new Set((JSON.stringify(valores).match(UUID) ?? []).map((id) => id.toLowerCase()))];
  const nomes = new Map<string, string>();
  if (ids.length === 0) return nomes;
  const [pessoas] = await Promise.all([
    nomesDosAtendentesCom(admin, orgId, ids),
    ...TABELAS_COM_NOME.map(async ([tabela, ...colunas]) => {
      const { data, error } = await buscaEmLotes<Record<string, string | number | null>>(ids, (lote) => {
        const consulta = admin.from(tabela).select(`id, ${colunas.join(", ")}`).eq("organization_id", orgId).in("id", lote);
        return (tabela === "contacts" ? consulta.eq("is_anonymized", false) : consulta) as never;
      });
      if (error) throw new Error(`${tabela}: ${error.message}`);
      const fora = COM_MARCA_DE_PESSOAL.includes(tabela) ? await pessoaisEntre(orgId, tabela, data.map((l) => l.id)) : null;
      for (const l of data) {
        const nome = colunas.map((c) => l[c]).find((v) => v !== null && v !== "");
        if (nome !== undefined && !fora?.has(String(l.id))) nomes.set(String(l.id), typeof nome === "number" ? `v${nome}` : nome!);
      }
    }),
  ]);
  for (const [id, nome] of pessoas) if (nome) nomes.set(id, nome);
  return nomes;
}

const funilDe = (conteudo: unknown): string | null => {
  const id = (conteudo as { funil_id?: unknown } | null)?.funil_id;
  return typeof id === "string" ? id : null;
};

/** Quantas perguntas estão assim, e o teste em que a primeira aparece. */
function contarPerguntas(perguntas: PerguntaProtegida[], assim: (q: PerguntaProtegida) => boolean, onde = (q: PerguntaProtegida) => q.ensaio_id) {
  const achadas = perguntas.filter(assim);
  return achadas[0] ? { ensaio_id: onde(achadas[0]), perguntas: achadas.length } : null;
}

async function detalheDoTrabalhador(admin: SupabaseClient, pool: pg.Pool, orgId: string, id: string, quem: QuemDecide): Promise<DetalheDaFila | null> {
  const p = await lerProposta(admin, orgId, id);
  if (!p) return null;
  const papel = operacaoDe(p.operacao)?.papelParaAprovar ?? "admin";
  const daEmpresa = (tabela: string, colunas: string) => admin.from(tabela).select(colunas).eq("organization_id", orgId);
  const sequencia = p.operacao === "negocios.inscrever" && !p.redigido_em
    ? { ...(await lerSequenciaDaProposta({ admin, orgId }, p)), apresentacao: (await loadDisclosureTemplate(pool, orgId))?.body ?? null }
    : null;
  const [tarefa, execucao, decisoes, nova, nomes, ensaio, teste, protegidas, provas] = await Promise.all([
    ler<{ titulo: string | null; trabalhador_id: string | null; redigido_em: string | null } | null>(
      daEmpresa("trabalhadores_tarefas", "titulo, trabalhador_id, redigido_em").eq("id", p.tarefa_id).maybeSingle(), "trabalhadores_tarefas",
    ),
    p.execucao_id
      ? ler<{ custo_microdolares: number | null } | null>(
          daEmpresa("trabalhadores_execucoes", "custo_microdolares").eq("id", p.execucao_id).maybeSingle(), "trabalhadores_execucoes",
        )
      : null,
    ler<Array<{ decisao: Decisao; autor: string | null; por_mandato: boolean; comentario: string | null; itens_excluidos: string[]; created_at: string }>>(
      daEmpresa("trabalhadores_decisoes", "decisao, autor, por_mandato, comentario, itens_excluidos, created_at")
        .eq("proposta_id", id).order("created_at", { ascending: true }),
      "trabalhadores_decisoes",
    ),
    ler<{ id: string } | null>(
      daEmpresa("trabalhadores_propostas", "id").eq("substitui_id", id).order("created_at", { ascending: false }).limit(1).maybeSingle(),
      "trabalhadores_propostas",
    ),
    nomesDosIds(admin, orgId, [p.itens.map((i) => [i.alvo_id, i.antes, i.depois]), sequencia?.grafo]),
    ensaioDaProposta(pool, orgId, id),
    testeQueVolta(orgId, { propostaId: id }),
    protegidasDaProposta(pool, orgId, id),
    p.achado_id && !p.redigido_em
      ? ler<{ conversation_id: string | null }[]>(
          daEmpresa("trabalhadores_provas", "conversation_id").eq("achado_id", p.achado_id), "trabalhadores_provas",
        )
      : [],
  ]);
  const trabalhador = tarefa?.trabalhador_id
    ? await ler<{ id: string; nome: string } | null>(
        daEmpresa("trabalhadores_equipe", "id, nome").eq("id", tarefa.trabalhador_id).maybeSingle(), "trabalhadores_equipe",
      )
    : null;
  const conversas = [...new Set(provas.map((x) => x.conversation_id))];
  const contatos = await nomesDasConversas(admin, orgId, conversas.filter((x) => x !== null));
  const pessoas = await nomesDosAtendentesCom(admin, orgId, decisoes.map((d) => d.autor));
  const redigida = p.redigido_em !== null;
  const pedidos = camposPedidos(p);
  const origens = [...new Set(p.efeitos.concat(p.itens.flatMap((i) => i.efeitos)).flatMap((e) => e.origem ?? []))];
  const naTela = (efeitos: EfeitoPrevisto[]) => (redigida ? efeitos.map(semNome(origens)) : efeitos).map(efeitoNaTela);
  // O horário lido é o de agora: a simulação não entra no que a pessoa assina.
  const noTempo = redigida || p.situacao !== "em_revisao" ? [] : await Promise.all(p.itens.map((i) => retornoNoTempo({ admin, orgId }, i)));
  return {
    id: p.id,
    origem: "trabalhador",
    tarefa_id: p.tarefa_id,
    operacao: p.operacao as ChaveDeOperacao,
    titulo: redigida ? null : p.titulo,
    situacao: p.situacao,
    reversivel: p.reversivel,
    papel_para_aprovar: papel,
    posso_decidir: roleAtLeast(quem.role, papel),
    itens_total: p.itens.length,
    itens_com_efeito: p.itens.filter(comEfeito).length,
    itens_sem_confirmacao: p.itens.filter(semConfirmacao).length,
    valida_ate: p.valida_ate,
    criada_em: p.created_at,
    tarefa_titulo: tarefa?.titulo ?? null,
    trabalhador,
    justificativa: redigida ? null : p.justificativa,
    impressao: p.impressao,
    efeitos: naTela(p.efeitos),
    itens: p.itens.map((i, n): ItemDaProposta => ({
      id: i.id,
      ordem: i.ordem,
      alvo_tipo: i.alvo_tipo,
      alvo_id: i.alvo_id,
      alvo_rotulo: (!redigida && i.alvo_id && nomes.get(i.alvo_id)) || null,
      acao: i.acao,
      antes: i.antes as Record<string, CampoDeProposta> | null,
      depois: i.depois as Record<string, CampoDeProposta> | null,
      pedidos: pedidos[n]!,
      efeitos: naTela(i.efeitos),
      // O banco fecha o item para a proposta andar; para quem lê, "recusado" seria afirmar o que não se sabe.
      situacao: semConfirmacao(i) ? "incerto" : i.situacao,
      feito: oQueFicou(i, p.conteudo),
      motivo: i.motivo,
      aplicado_em: i.aplicado_em,
      no_tempo: noTempo[n] ?? null,
    })),
    nomes: redigida ? {} : Object.fromEntries(nomes),
    sequencia,
    custo_microdolares: execucao?.custo_microdolares ?? null,
    ensaio_id: ensaio?.id ?? null,
    ultimo_teste: ensaio && { situacao: ensaio.situacao, placar: ensaio.placar, por_pessoa: ensaio.por_pessoa },
    teste_que_volta: teste,
    piorou: contarPerguntas(protegidas.perguntas, (q) => q.impede && q.resultado === "piorou"),
    sem_resposta: contarPerguntas(protegidas.perguntas, (q) => q.impede && q.resultado === "sem_resposta"),
    ja_piorou: contarPerguntas(protegidas.perguntas, (q) => q.piorou_em !== null && !(q.impede && q.resultado === "piorou"), (q) => q.piorou_em!),
    em_teste: protegidas.em_teste,
    conversas_do_achado: conversas.map((x) => {
      const contato = (x && contatos.get(x)) || null;
      return { conversation_id: contato && x, contato };
    }),
    achado_id: p.achado_id,
    substitui_id: p.substitui_id,
    substituida_por: nova?.id ?? null,
    decisoes: decisoes.map((d) => ({
      decisao: d.decisao,
      autor: d.autor ? { id: d.autor, nome: pessoas.get(d.autor) ?? null } : null,
      por_mandato: d.por_mandato,
      comentario: redigida ? null : d.comentario,
      itens_excluidos: d.itens_excluidos.length,
      em: d.created_at,
    })),
  };
}

// ── Sugestões que têm outro dono ─────────────────────────────────────────────

interface Sugestao {
  origem: Exclude<OrigemDaLinha, "trabalhador">;
  tipo: "org_memory_entry" | "playbook_bullet";
  titulo: string;
  texto: string;
  valida_ate: string | null;
  criada_em: string;
  /** Agentes que poderiam receber; vazio quando a sugestão é para a memória da empresa. */
  agentes: Array<{ id: string; name: string }>;
}

async function lerSugestao(admin: SupabaseClient, db: Pick<pg.Pool, "query">, orgId: string, id: string): Promise<Sugestao | null> {
  const { rows } = await db.query<{ s: Omit<Sugestao, "agentes"> }>(
    `select to_jsonb(x) as s from (
       select 'melhoria_da_ia' as origem, type as tipo, left(content, 140) as titulo, content as texto, null::date as valida_ate, proposed_at as criada_em
         from public.flywheel_distiller_proposals where organization_id = $1 and id = $2 and ${MELHORIA_PENDENTE}
       union all
       select 'anotacao_do_agente', 'org_memory_entry', title, body, valid_until, created_at
         from public.org_memory_entries where organization_id = $1 and id = $2 and status = 'proposed') x`,
    [orgId, id],
  );
  const s = rows[0]?.s;
  if (!s) return null;
  const agentes =
    s.tipo === "playbook_bullet"
      ? await ler<Sugestao["agentes"]>(
          admin.from("ai_agents").select("id, name").eq("organization_id", orgId).is("archived_at", null)
            .not("published_version_id", "is", null).order("name", { ascending: true }),
          "ai_agents",
        )
      : [];
  return { ...s, agentes };
}

const impressaoDaSugestao = (id: string, s: Sugestao) => resumo({ id, origem: s.origem, tipo: s.tipo, texto: s.texto, valida_ate: s.valida_ate });

function detalheDaSugestao(id: string, s: Sugestao, quem: QuemDecide, seguram: Map<string, ItemDaProposta["segura"]>): DetalheDaFila {
  const papel = PAPEL_DA_ORIGEM[s.origem];
  const efeito: EfeitoDaProposta = {
    classe: "muda_atendimento_da_ia",
    descricao: s.tipo === "playbook_bullet" ? "agente_passa_a_responder_assim" : "todos_os_agentes_passam_a_seguir",
    quantidade: s.tipo === "playbook_bullet" ? 1 : null,
  };
  const alvos = s.tipo === "playbook_bullet" ? s.agentes : [{ id, name: null }];
  return {
    id,
    origem: s.origem,
    tarefa_id: null,
    operacao: s.tipo === "playbook_bullet" ? "agente.alterar" : "memoria.anotar",
    titulo: s.titulo,
    situacao: "em_revisao",
    reversivel: false,
    papel_para_aprovar: papel,
    posso_decidir: roleAtLeast(quem.role, papel),
    itens_total: alvos.length,
    itens_com_efeito: 0,
    itens_sem_confirmacao: 0,
    valida_ate: null,
    criada_em: s.criada_em,
    tarefa_titulo: null,
    trabalhador: null,
    justificativa: null,
    impressao: impressaoDaSugestao(id, s),
    efeitos: [efeito],
    itens: alvos.map((alvo, n) => ({
      id: alvo.id,
      ordem: n + 1,
      alvo_tipo: s.tipo === "playbook_bullet" ? "agente" : "anotacao",
      alvo_id: alvo.id,
      alvo_rotulo: alvo.name,
      acao: s.tipo === "playbook_bullet" ? "publicar" : "criar",
      antes: null,
      depois: { texto: s.texto, ...(s.valida_ate ? { valida_ate: s.valida_ate } : {}) },
      efeitos: [efeito],
      situacao: "pendente",
      motivo: null,
      aplicado_em: null,
      segura: seguram.get(alvo.id) ?? null,
    })),
    custo_microdolares: null,
    ensaio_id: null,
    achado_id: null,
    substitui_id: null,
    substituida_por: null,
    decisoes: [],
  };
}

export async function detalharLinha(
  admin: SupabaseClient, pool: pg.Pool, orgId: string, id: string, quem: QuemDecide,
): Promise<DetalheDaFila> {
  const doTrabalhador = await detalheDoTrabalhador(admin, pool, orgId, id, quem);
  if (doTrabalhador) return doTrabalhador;
  const sugestao = await lerSugestao(admin, pool, orgId, id);
  if (!sugestao) throw new RecusaDeProposta("proposta_inexistente");
  const seguram = new Map<string, ItemDaProposta["segura"]>();
  // Um de cada vez: a reserva de conexões é pequena.
  for (const agente of sugestao.agentes) seguram.set(agente.id, await oQueSeguraOAgente(pool, orgId, agente.id));
  return detalheDaSugestao(id, sugestao, quem, seguram);
}

// ── Decidir ──────────────────────────────────────────────────────────────────

export interface PedidoDeDecisao {
  impressao: string;
  decisao: Decisao;
  excluidos: string[];
  comentario?: string;
}
type Contexto = { orgId: string; requestId: string; quem: QuemDecide };

/** Uma porta só para a pessoa; por trás, o dono de cada linha grava a decisão dele. */
export async function decidirLinha(
  admin: SupabaseClient, pool: pg.Pool, c: Contexto, id: string, pedido: PedidoDeDecisao,
): Promise<AndamentoDaProposta> {
  const p = await lerProposta(admin, c.orgId, id);
  if (!p) return decidirSugestao(admin, pool, c, id, pedido);
  const op = operacaoDe(p.operacao);
  if (!roleAtLeast(c.quem.role, op?.papelParaAprovar ?? "admin")) throw new RecusaDeProposta("papel_insuficiente");
  if (pedido.decisao === "aprovar") {
    if (op?.versao !== p.versao_da_operacao || impressaoAtual(p) !== pedido.impressao) throw new RecusaDeProposta("proposta_mudou");
    await exigirQueNadaSegure(pool, c.orgId, id);
  }
  await chamar<string>(admin, "fn_trabalhadores_decidir", {
    p_org: c.orgId,
    p_proposta: id,
    p_impressao: pedido.impressao,
    p_decisao: pedido.decisao,
    p_autor: c.quem.userId,
    p_excluidos: pedido.excluidos,
    p_comentario: pedido.comentario ?? null,
    p_por_mandato: false,
  });
  auditar({ orgId: c.orgId, userId: c.quem.userId, requestId: c.requestId }, "proposal_decided", id, {
    operacao: p.operacao, decisao: pedido.decisao, excluidos: pedido.excluidos.length,
  });
  return andamento((await lerProposta(admin, c.orgId, id))!);
}

async function decidirSugestao(
  admin: SupabaseClient, pool: pg.Pool, c: Contexto, id: string, pedido: PedidoDeDecisao,
): Promise<AndamentoDaProposta> {
  if (pedido.decisao === "pedir_ajuste") throw new RecusaDeProposta("decisao_indisponivel");
  const aprovar = pedido.decisao === "aprovar";
  // A mesma trava da tela do agente: duas pessoas aprovando juntas não publicam duas vezes.
  await comTravaDaMelhoria(pool, id, async (db) => {
    const s = await lerSugestao(admin, db, c.orgId, id);
    if (!s) throw new RecusaDeProposta("proposta_inexistente");
    if (!roleAtLeast(c.quem.role, PAPEL_DA_ORIGEM[s.origem])) throw new RecusaDeProposta("papel_insuficiente");
    if (impressaoDaSugestao(id, s) !== pedido.impressao) throw new RecusaDeProposta("proposta_mudou");
    if (s.origem === "anotacao_do_agente") return decidirAnotacao(admin, c, id, aprovar);
    if (!aprovar) return descartarMelhoria(db, c, id);
    const agentes = s.agentes.filter((a) => !pedido.excluidos.includes(a.id));
    if (s.tipo === "playbook_bullet" && agentes.length !== 1) throw new RecusaDeProposta("agente_a_escolher");
    if (agentes[0]) await exigirQueNadaSegureAMelhoria(db, c.orgId, agentes[0].id, id);
    await aplicarMelhoria(admin, c, id, agentes[0]?.id ?? "");
  });
  return { id, situacao: aprovar ? "aplicada" : "rejeitada", aplicados: aprovar ? 1 : 0, pendentes: 0, incertos: 0 };
}

async function aplicarMelhoria(admin: SupabaseClient, c: Contexto, id: string, agentId: string): Promise<void> {
  const r = await applyProposal(admin, { orgId: c.orgId, agentId, proposalId: id, userId: c.quem.userId });
  if (!r.ok) throw new RecusaDeProposta("sugestao_nao_aplicada", { motivo: r.code });
  await audit({
    action: "ai.flywheel_proposal_applied",
    actorUserId: c.quem.userId,
    organizationId: c.orgId,
    resourceType: "flywheel_distiller_proposals",
    resourceId: id,
    requestId: c.requestId,
    metadata: "entryId" in r ? { entry_id: r.entryId } : { agent_id: agentId, version_id: r.versionId, version_number: r.versionNumber },
  });
}

async function descartarMelhoria(db: pg.PoolClient, c: Contexto, id: string): Promise<void> {
  const { rowCount } = await db.query(
    `update public.flywheel_distiller_proposals set evidence = evidence || jsonb_build_object('descartada_em', now(), 'descartada_por', $3::text)
      where organization_id = $1 and id = $2 and ${MELHORIA_PENDENTE}`,
    [c.orgId, id, c.quem.userId],
  );
  if (!rowCount) throw new RecusaDeProposta("proposta_ja_decidida");
  auditar({ orgId: c.orgId, userId: c.quem.userId, requestId: c.requestId }, "proposal_decided", id, { origem: "melhoria_da_ia", decisao: "rejeitar" });
}

async function decidirAnotacao(admin: SupabaseClient, c: Contexto, id: string, aprovar: boolean): Promise<void> {
  const status = aprovar ? "active" : "archived";
  const linha = await ler<{ id: string } | null>(
    admin
      .from("org_memory_entries")
      .update({ status, updated_at: new Date().toISOString() })
      .eq("organization_id", c.orgId)
      .eq("id", id)
      .eq("status", "proposed")
      .select("id")
      .maybeSingle(),
    "org_memory_entries",
  );
  if (!linha) throw new RecusaDeProposta("proposta_ja_decidida");
  await audit({
    action: "ai.org_memory_entry_updated",
    actorUserId: c.quem.userId,
    organizationId: c.orgId,
    resourceType: "org_memory_entries",
    resourceId: id,
    requestId: c.requestId,
    metadata: { status_anterior: "proposed", status },
  });
  await resolverAvisoSemPendentes(admin, c.orgId);
}
