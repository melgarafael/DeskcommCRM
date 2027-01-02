import type { SupabaseClient } from "@supabase/supabase-js";

import { uuidV5 } from "@/lib/automation/actions/call-webhook";
import { rotuloParaAEquipe, type ContatoNomeavel } from "@/lib/contacts/rotulo-do-contato";
import { mascararTextoRetido } from "@/lib/messaging/texto-retido";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";

import type { Cobertura, RetratoDeMetrica, SituacaoDaLeitura } from "../contratos";
import type { AchadoDaAnalise, AnaliseDetalhe, ConversaDaAnalise, MensagemDaProva, ProvaDoAchado } from "../respostas";
import { fusoDaEmpresa, ler, lerTarefa } from "./banco";
import { quemFalou } from "./leitura";
import { monitoramentoDe, type RespostaSobreMonitorado } from "./retorno-da-equipe";
import { versoesConhecidas, type VersaoDoAgente } from "./versao";

/** `versao_do_agente` nula = o achado não cita fala da IA. */
export type AchadoComVersao = AchadoDaAnalise & { versao_do_agente: VersaoDoAgente | null };

const COLUNAS_DO_RETRATO =
  "id, metrica, valor, numerador, denominador, unidade, definicao, de, ate, fuso, calculado_em, ressalvas";

interface RelatorioLido {
  id: string;
  execucao_id: string;
  periodo_inicio: string;
  periodo_fim: string;
  cobertura: Cobertura | null;
  conversas_no_periodo: number;
  conversas_lidas: number;
  resumo: string | null;
  redigido_em: string | null;
  created_at: string;
}

const lerRelatorio = (admin: SupabaseClient, orgId: string, id: string) =>
  ler<RelatorioLido | null>(
    "relatório",
    admin
      .from("trabalhadores_relatorios")
      .select("id, execucao_id, periodo_inicio, periodo_fim, cobertura, conversas_no_periodo, conversas_lidas, resumo, redigido_em, created_at")
      .eq("organization_id", orgId).eq("id", id).maybeSingle(),
  );

async function tarefaDoRelatorio(admin: SupabaseClient, orgId: string, relatorio: RelatorioLido): Promise<string> {
  const execucao = await ler<{ tarefa_id: string }>(
    "execução",
    admin.from("trabalhadores_execucoes").select("tarefa_id").eq("organization_id", orgId).eq("id", relatorio.execucao_id).single(),
  );
  return execucao.tarefa_id;
}

async function execucaoConcluida(admin: SupabaseClient, orgId: string, relatorio: RelatorioLido): Promise<boolean> {
  const { situacao } = await ler<{ situacao: string }>(
    "execução",
    admin.from("trabalhadores_execucoes").select("situacao").eq("organization_id", orgId).eq("id", relatorio.execucao_id).single(),
  );
  return situacao === "concluida";
}

/** Só os contatos que podem aparecer aqui. Quem falta é pessoal, anonimizado ou não existe mais. */
export async function nomesDasConversas(admin: SupabaseClient, orgId: string, conversas: string[]): Promise<Map<string, string>> {
  const linhas = await buscaEmLotes<{ id: string; contact_id: string }>([...new Set(conversas)], (lote) =>
    admin.from("conversations").select("id, contact_id").eq("organization_id", orgId).eq("is_group", false).in("id", lote),
  );
  if (linhas.error) throw new Error(`conversas: ${linhas.error.message}`);
  const contatos = await buscaEmLotes<ContatoNomeavel & { id: string }>([...new Set(linhas.data.map((l) => l.contact_id))], (lote) =>
    admin
      .from("contacts").select("id, name, display_name, phone_number, address_book_name")
      .eq("organization_id", orgId).eq("is_personal", false).eq("is_anonymized", false).in("id", lote),
  );
  if (contatos.error) throw new Error(`contatos: ${contatos.error.message}`);
  const nome = new Map(contatos.data.map((c) => [c.id, rotuloParaAEquipe(c)]));
  return new Map(linhas.data.flatMap((l) => (nome.has(l.contact_id) ? [[l.id, nome.get(l.contact_id)!] as const] : [])));
}

/** `null`: não é desta empresa. `userId` é quem vê: "você confirmou" é a resposta dela, não a de outra pessoa. */
export async function lerAnalise(
  admin: SupabaseClient, orgId: string, userId: string, id: string,
): Promise<(AnaliseDetalhe & { achados: AchadoComVersao[] }) | null> {
  const relatorio = await lerRelatorio(admin, orgId, id);
  if (!relatorio) return null;
  const tarefaId = await tarefaDoRelatorio(admin, orgId, relatorio);
  const [tarefa, quem, entrega, achados, fuso] = await Promise.all([
    lerTarefa(admin, orgId, tarefaId),
    ler<{ trabalhador_id: string | null }>(
      "trabalhador da tarefa",
      admin.from("trabalhadores_tarefas").select("trabalhador_id").eq("organization_id", orgId).eq("id", tarefaId).single(),
    ),
    ler<{ titulo: string; redigido_em: string | null; conteudo: { metricas?: string[]; monitorados?: RespostaSobreMonitorado[] } | null } | null>(
      "entrega",
      admin
        .from("trabalhadores_entregas").select("titulo, redigido_em, conteudo")
        .eq("organization_id", orgId).eq("tipo", "analise").eq("ref_id", id).maybeSingle(),
    ),
    lerAchados(admin, orgId, userId, id),
    fusoDaEmpresa(admin, orgId),
  ]);
  // Sem entrega, só vale a da primeira versão do módulo, que não a gravava: o resto é gravação que parou no meio.
  if (!entrega && !(await execucaoConcluida(admin, orgId, relatorio))) return null;
  const trabalhador = quem.trabalhador_id
    ? await ler<{ id: string; nome: string } | null>(
        "trabalhador",
        admin.from("trabalhadores_equipe").select("id, nome").eq("organization_id", orgId).eq("id", quem.trabalhador_id).maybeSingle(),
      )
    : null;
  const ids = entrega?.conteudo?.metricas ?? [];
  const metricas = ids.length
    ? await ler<RetratoDeMetrica[]>(
        "retratos",
        admin
          .from("trabalhadores_metricas").select(COLUNAS_DO_RETRATO)
          .eq("organization_id", orgId).eq("tarefa_id", tarefaId).in("id", ids).order("calculado_em"),
      )
    : [];
  const apareceram = (entrega?.conteudo?.monitorados ?? []).filter((m) => m.apareceu_em !== null);
  const anteriores = apareceram.length
    ? await ler<{ id: string; relatorio_id: string }[]>(
        "achados monitorados",
        admin.from("trabalhadores_achados").select("id, relatorio_id").eq("organization_id", orgId).in("id", apareceram.map((m) => m.achado_id)),
      )
    : [];
  const analisesAnteriores = (achadoId: string) => {
    const monitorados = apareceram.filter((m) => m.apareceu_em === achadoId).map((m) => m.achado_id);
    return [...new Set(anteriores.filter((a) => monitorados.includes(a.id)).map((a) => a.relatorio_id))];
  };
  return {
    id,
    tarefa_id: tarefaId,
    titulo: entrega && entrega.redigido_em === null ? entrega.titulo : null,
    trabalhador,
    modo: tarefa.modo_de_leitura,
    de: relatorio.periodo_inicio,
    ate: relatorio.periodo_fim,
    fuso,
    resumo: relatorio.redigido_em === null ? relatorio.resumo : null,
    // Relatório da primeira versão do módulo só guardava os dois totais: os anexos não foram contados.
    cobertura: relatorio.cobertura ?? {
      no_periodo: relatorio.conversas_no_periodo, selecionadas: relatorio.conversas_no_periodo, inteiras: relatorio.conversas_lidas,
      parciais: 0, nao_lidas: relatorio.conversas_no_periodo - relatorio.conversas_lidas, so_texto: true, anexos_nao_lidos: null,
    },
    metricas,
    achados: achados.map((a) => ({ ...a, analises_anteriores: analisesAnteriores(a.id) })),
    criada_em: relatorio.created_at,
  };
}

/** O achado dá uma tarefa só à equipe, e é por este id que a tela a encontra. */
export const idDaTarefaDaEquipe = (achadoId: string): string => uuidV5("tarefa_da_equipe", achadoId);

interface AchadoLido extends Omit<AchadoDaAnalise, "proposta_para_testar" | "texto" | "confere" | "correcao" | "provas" | "versao_do_agente" | "monitoramento" | "analises_anteriores"> {
  versao_do_agente: string | null;
  explicacao: string;
  redigido_em: string | null;
}
interface ProvaLida {
  id: string;
  achado_id: string;
  conversation_id: string | null;
  message_id: string | null;
}
interface MensagemCitada {
  id: string;
  sent_at: string;
  direction: string;
  sent_via: string | null;
  body: string | null;
  media_derived_text: string | null;
  revoked_at: string | null;
}

async function lerAchados(admin: SupabaseClient, orgId: string, userId: string, relatorioId: string): Promise<AchadoComVersao[]> {
  const achados = await ler<AchadoLido[]>(
    "achados",
    admin
      .from("trabalhadores_achados").select("id, categoria, titulo, explicacao, situacao, motivo_ignorado, tarefa_id, versao_do_agente, redigido_em")
      .eq("organization_id", orgId).eq("relatorio_id", relatorioId).order("ordem"),
  );
  if (achados.length === 0) return [];
  const ids = achados.map((a) => a.id);
  const [provas, minhas, daEquipe] = await Promise.all([
    buscaEmLotes<ProvaLida>(ids, (lote) =>
      admin.from("trabalhadores_provas").select("id, achado_id, conversation_id, message_id").eq("organization_id", orgId).in("achado_id", lote),
    ),
    ler<{ achado_id: string; confere: boolean; texto: string | null; redigida_em: string | null }[]>(
      "minhas respostas",
      admin
        .from("trabalhadores_correcoes").select("achado_id, confere, texto, redigida_em")
        .eq("organization_id", orgId).eq("autor", userId).in("achado_id", ids),
    ),
    ler<{ id: string }[]>(
      "tarefas da equipe",
      admin.from("crm_tasks").select("id").eq("organization_id", orgId).in("id", ids.map(idDaTarefaDaEquipe)),
    ),
  ]);
  if (provas.error) throw new Error(`provas: ${provas.error.message}`);
  const mensagens = await buscaEmLotes<MensagemCitada>([...new Set(provas.data.flatMap((p) => p.message_id ?? []))], (lote) =>
    admin
      .from("messages").select("id, sent_at, direction, sent_via, body, media_derived_text, revoked_at")
      .eq("organization_id", orgId).in("id", lote),
  );
  if (mensagens.error) throw new Error(`mensagens das provas: ${mensagens.error.message}`);
  const porId = new Map(mensagens.data.map((m) => [m.id, m]));
  const nomes = await nomesDasConversas(admin, orgId, provas.data.flatMap((p) => p.conversation_id ?? []));
  const resposta = new Map(minhas.map((c) => [c.achado_id, c]));
  const versaoDe = await versoesConhecidas(admin, orgId, achados.map((a) => a.versao_do_agente));
  // Só mudança de agente tem teste. A mais nova vale.
  const correcoes = await ler<{ id: string; achado_id: string; valida_ate: string | null }[]>(
    "correções dos achados",
    admin
      .from("trabalhadores_propostas").select("id, achado_id, valida_ate")
      .eq("organization_id", orgId).eq("operacao", "agente.alterar").eq("situacao", "em_revisao").in("achado_id", ids)
      .order("created_at", { ascending: false }),
  );
  const monitoramento = await monitoramentoDe(admin, orgId, achados.map(({ id, situacao, redigido_em }) => {
    const conversas = provas.data.filter((p) => p.achado_id === id).map((p) => p.conversation_id);
    return { id, situacao, conversas: redigido_em || conversas.includes(null) ? null : conversas.flatMap((c) => c ?? []) };
  }));
  const agora = Date.now();

  return achados.map(({ explicacao, redigido_em, versao_do_agente, ...a }) => {
    const minha = resposta.get(a.id);
    const citaIa = provas.data.some((p) => p.achado_id === a.id && p.message_id !== null && porId.get(p.message_id)?.sent_via === "ai");
    return {
      ...a,
      tarefa_da_equipe_id: daEquipe.find((x) => x.id === idDaTarefaDaEquipe(a.id))?.id ?? null,
      titulo: redigido_em ? null : a.titulo,
      texto: redigido_em ? null : explicacao,
      motivo_ignorado: redigido_em ? null : a.motivo_ignorado,
      confere: minha?.confere ?? null,
      correcao: minha && minha.redigida_em === null ? minha.texto : null,
      versao_do_agente: citaIa || versao_do_agente ? versaoDe(versao_do_agente) : null,
      proposta_para_testar:
        correcoes.find((c) => c.achado_id === a.id && (c.valida_ate === null || Date.parse(c.valida_ate) > agora))?.id ?? null,
      monitoramento: monitoramento.get(a.id) ?? null,
      provas: agruparProvas(provas.data.filter((p) => p.achado_id === a.id), porId, nomes),
    };
  });
}

function agruparProvas(provas: ProvaLida[], porId: ReadonlyMap<string, MensagemCitada>, nomes: ReadonlyMap<string, string>): ProvaDoAchado[] {
  const grupos = new Map<string, { id: string; mensagens: MensagemDaProva[] }>();
  for (const p of provas) {
    // Fora do alcance de quem vê (virou pessoal, foi anonimizado): a prova some inteira.
    if (!p.conversation_id || !nomes.has(p.conversation_id)) continue;
    const lida = p.message_id ? porId.get(p.message_id) : undefined;
    if (!lida) continue;
    const m = mascararTextoRetido(lida, false);
    const grupo = grupos.get(p.conversation_id) ?? { id: p.id, mensagens: [] };
    grupo.mensagens.push({
      message_id: m.id, de: quemFalou(m), texto: m.body?.trim() || m.media_derived_text?.trim() || null, em: m.sent_at, sustenta: true,
    });
    grupos.set(p.conversation_id, grupo);
  }
  return [...grupos].map(([conversation_id, { id, mensagens }]) => {
    mensagens.sort((a, b) => Date.parse(a.em) - Date.parse(b.em));
    return { id, conversation_id, contato: nomes.get(conversation_id) ?? null, em: mensagens[0]!.em, mensagens };
  });
}

const POR_PAGINA = 50;

/** `null`: análise que não é desta empresa. O cursor é a posição na fila de leitura. */
export async function listarConversas(
  admin: SupabaseClient,
  orgId: string,
  id: string,
  { situacao, cursor }: { situacao?: SituacaoDaLeitura; cursor?: number },
): Promise<{ data: ConversaDaAnalise[]; meta: { cursor: string | null; has_more: boolean } } | null> {
  const relatorio = await lerRelatorio(admin, orgId, id);
  if (!relatorio) return null;
  const tarefaId = await tarefaDoRelatorio(admin, orgId, relatorio);
  let consulta = admin
    .from("trabalhadores_selecao").select("conversation_id, ordem, situacao, mensagens_lidas, anexos_nao_lidos, motivo_fora")
    .eq("organization_id", orgId).eq("tarefa_id", tarefaId).gt("ordem", cursor ?? 0);
  if (situacao) consulta = consulta.eq("situacao", situacao);
  const linhas = await ler<(ConversaDaAnalise & { ordem: number })[]>("conversas da análise", consulta.order("ordem").limit(POR_PAGINA + 1));
  const pagina = linhas.slice(0, POR_PAGINA);
  const nomes = await nomesDasConversas(admin, orgId, pagina.map((l) => l.conversation_id));
  const has_more = linhas.length > POR_PAGINA;
  return {
    data: pagina.map(({ ordem: _, ...l }) => ({ ...l, contato: nomes.get(l.conversation_id) ?? null })),
    meta: { cursor: has_more ? String(pagina.at(-1)!.ordem) : null, has_more },
  };
}
