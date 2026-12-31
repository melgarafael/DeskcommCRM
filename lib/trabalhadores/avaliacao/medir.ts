import type { SupabaseClient } from "@supabase/supabase-js";

import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";
import { ehOperante, STATUS_OPERANTE, statusDaOrgEmbutida } from "@/lib/organizacao/operante";
import { lerPaginado } from "@/lib/supabase/pagina";

import { fusoDaEmpresa, ler, RecusaDaAnalise, registrarEvento } from "../analise/banco";
import type { ChaveDeMetrica, RetratoDeMetrica, SituacaoDaProposta } from "../contratos";
import { LIMITE_APAGADO, recorteDaTarefa } from "../ferramentas/alcance";
import { calcularMetrica, type RetratoCalculado } from "../metricas/calcular";
import { DEFINICAO, RESSALVA } from "../metricas/definicoes";
import { guardarRetrato } from "../metricas/medir";
import { estadoNaEmpresa } from "../modulo";
import { agendarAvaliacoes, foiAplicada, itensAplicados } from "./agendar";
import { concluir, type Conclusao } from "./concluir";
import { ehDeGrupo, medirGrupo, type AlvoDaAvaliacao, type IndicadorDeGrupo } from "./grupo";

/**
 * Falhando há mais que isso, a medição é encerrada sem dado: a tarefa não espera para sempre por um número que não sai.
 * ponytail: conta do dia marcado, não da primeira falha; com o relógio parado por dias, uma coluna de tentativas seria mais justa.
 */
const DESISTE_MS = 3 * 86_400_000;
/** Páginas lidas numa volta, no máximo: muita falha junta não estica o relógio sem fim. */
const PAGINAS = 5;

interface Vencida {
  id: string;
  organization_id: string;
  tarefa_id: string;
  proposta_id: string | null;
  indicador: ChaveDeMetrica;
  grupo_total: number;
  referencia: RetratoDeMetrica | null;
  janela_inicio: string;
  medir_em: string;
  organizations: Parameters<typeof statusDaOrgEmbutida>[0];
}

/**
 * Passo do relógio: agenda o que foi aplicado e ainda não tem medição, e mede o que venceu, até `limite`.
 * A que falha não conta no limite: as que vêm depois dela na fila são medidas na mesma volta. Devolve quantas mediu.
 */
export async function andarAvaliacoes(
  admin: SupabaseClient,
  fora: readonly string[],
  requestId: string,
  { agora = new Date(), limite = 20 }: { agora?: Date; limite?: number } = {},
): Promise<number> {
  const falhou = (onde: string, orgId: string, id: string, erro: unknown) =>
    logger.error(`[trabalhadores.avaliacao] ${onde}`, {
      organization_id: orgId, id, request_id: requestId, error: (erro instanceof Error ? erro.message : String(erro)).slice(0, 500),
    });
  for (const p of await aplicadasHaPouco(admin, agora)) {
    if (fora.includes(p.organization_id)) continue;
    await agendarAvaliacoes(admin, p.organization_id, p.proposta_id).catch((erro: unknown) =>
      falhou("não agendou", p.organization_id, p.proposta_id, erro));
  }
  let medidas = 0;
  let ultima: Vencida | undefined;
  for (let pagina = 0; pagina < PAGINAS && medidas < limite; pagina += 1) {
    let consulta = admin
      .from("trabalhadores_avaliacoes")
      .select("id, organization_id, tarefa_id, proposta_id, indicador, grupo_total, referencia, janela_inicio, medir_em, organizations:organization_id!inner(status)")
      .eq("organizations.status", STATUS_OPERANTE)
      .eq("situacao", "agendada").lte("medir_em", agora.toISOString());
    if (ultima) consulta = consulta.or(`medir_em.gt.${ultima.medir_em},and(medir_em.eq.${ultima.medir_em},id.gt.${ultima.id})`);
    const vencidas = await ler<Vencida[]>("avaliações vencidas", consulta.order("medir_em").order("id").limit(limite));
    for (const v of vencidas) {
      if (medidas >= limite) break;
      if (!ehOperante(statusDaOrgEmbutida(v.organizations))) continue;
      try {
        if (await medirUma(admin, v, agora)) medidas += 1;
      } catch (erro) {
        falhou("não mediu", v.organization_id, v.id, erro);
        // O limite não volta: tentar de novo não mudaria nada.
        const semVolta = erro instanceof RecusaDaAnalise && erro.codigo === LIMITE_APAGADO;
        if (!semVolta && agora.getTime() - Date.parse(v.medir_em) < DESISTE_MS) continue;
        await desistir(admin, v).catch((outro: unknown) => falhou("não encerrou", v.organization_id, v.id, outro));
      }
    }
    if (vencidas.length < limite) break;
    ultima = vencidas.at(-1);
  }
  return medidas;
}

const fechar = (admin: SupabaseClient, v: Vencida, campos: Record<string, unknown>) =>
  ler<{ id: string }[]>(
    "fechar avaliação",
    admin
      .from("trabalhadores_avaliacoes").update(campos)
      .eq("organization_id", v.organization_id).eq("id", v.id).eq("situacao", "agendada").select("id"),
  );

async function desistir(admin: SupabaseClient, v: Vencida): Promise<void> {
  const fim = { situacao: "sem_dado", grau: "insuficiente", recomendacao: v.proposta_id ? "esperar" : null } as const;
  const fechadas = await fechar(admin, v, { ...fim, ressalvas: [RESSALVA.nao_deu_para_medir] });
  if (fechadas.length === 0) return;
  await registrarEvento(admin, v.organization_id, v.tarefa_id, null, "avaliacao_medida", { avaliacao_id: v.id, indicador: v.indicador, ...fim });
}

/** Rede de segurança: quem aplica chama `agendarAvaliacoes`; se caiu antes, a próxima rodada agenda. */
async function aplicadasHaPouco(admin: SupabaseClient, agora: Date): Promise<{ organization_id: string; proposta_id: string }[]> {
  const itens = await ler<{ organization_id: string; proposta_id: string }[]>(
    "itens aplicados há pouco",
    admin
      .from("trabalhadores_itens").select("organization_id, proposta_id")
      .eq("situacao", "aplicado").gte("aplicado_em", new Date(agora.getTime() - 60 * 60_000).toISOString())
      .order("aplicado_em", { ascending: false }).limit(1000),
  );
  return [...new Map(itens.map((i) => [i.proposta_id, i])).values()];
}

async function medirUma(admin: SupabaseClient, v: Vencida, agora: Date): Promise<boolean> {
  const orgId = v.organization_id;
  const proposta = v.proposta_id
    ? await ler<{ situacao: SituacaoDaProposta; reversivel: boolean; achado_id: string | null } | null>(
        "proposta",
        admin
          .from("trabalhadores_propostas").select("situacao, reversivel, achado_id")
          .eq("organization_id", orgId).eq("id", v.proposta_id).maybeSingle(),
      )
    : null;
  const aplicados = proposta && foiAplicada(proposta.situacao) ? await itensAplicados(admin, orgId, v.proposta_id!) : [];
  // Rejeitada, desfeita ou sem nenhum item aplicado: não há mudança a medir.
  if (proposta && aplicados.length === 0) {
    await fechar(admin, v, { situacao: "cancelada" });
    return false;
  }
  const calculado = await resultadoDe(admin, orgId, v, new Set(aplicados.map((i) => i.alvo_id)), agora);
  const resultado: RetratoDeMetrica = await guardarRetrato(admin, orgId, v.tarefa_id, null, calculado);
  const conclusao = concluir(resultado, v.referencia, proposta?.reversivel === true);
  // Sem mudança, não há o que manter, ajustar ou desfazer: só se mostra o número.
  const c = v.proposta_id ? conclusao : { ...conclusao, recomendacao: null, ressalvas: conclusao.ressalvas.filter((r) => r !== "sem_causa") };
  // Antes de fechar: se isto falhar, a próxima rodada mede de novo. Repetir não abre outro aviso.
  if (v.proposta_id && c.piorou) {
    // A correção não serviu: o achado volta para a lista, mesmo que já estivesse resolvido.
    if (proposta?.achado_id) {
      await ler(
        "reabrir achado",
        admin
          .from("trabalhadores_achados").update({ situacao: "novo" })
          .eq("organization_id", orgId).eq("id", proposta.achado_id).in("situacao", ["em_correcao", "resolvido"]),
      );
    }
    // Desligada, a tela para onde o aviso leva não existe. A medição continua.
    if ((await estadoNaEmpresa(admin, orgId)) !== "desligado") await avisarQuePiorou(admin, orgId, v.proposta_id, c.recomendacao);
  }
  const fechadas = await fechar(admin, v, {
    situacao: c.situacao, resultado, grau: c.grau, recomendacao: c.recomendacao,
    ressalvas: [...new Set([...calculado.ressalvas, ...c.ressalvas.map((r) => RESSALVA[r])])],
  });
  // Outra rodada mediu primeiro.
  if (fechadas.length === 0) return false;
  await ler(
    "entrega da avaliação",
    admin.from("trabalhadores_entregas").insert({
      organization_id: orgId, tarefa_id: v.tarefa_id, tipo: "avaliacao",
      titulo: v.proposta_id ? "Resultado depois da mudança" : "Resultado da medição",
      resumo: DEFINICAO[v.indicador].texto, ref_id: v.id, conteudo: { indicador: v.indicador, grau: c.grau, recomendacao: c.recomendacao },
    }),
  ).catch((erro: unknown) => {
    // Tarefa apagada a pedido de um cliente não recebe entrega nova. O número continua na avaliação.
    if (!(erro instanceof RecusaDaAnalise && erro.codigo === "tarefa_redigida")) throw erro;
  });
  await registrarEvento(admin, orgId, v.tarefa_id, null, "avaliacao_medida", {
    avaliacao_id: v.id, indicador: v.indicador, situacao: c.situacao, grau: c.grau, recomendacao: c.recomendacao,
  });
  return true;
}

/** Chama a pessoa na Central, um aviso aberto por mudança. Fecha com ela, ou sozinho quando a mudança é desfeita. */
async function avisarQuePiorou(admin: SupabaseClient, orgId: string, propostaId: string, recomendacao: Conclusao["recomendacao"]): Promise<void> {
  const idioma = await idiomaDoAviso(admin, orgId);
  const { error } = await admin.from("agent_inbox_items").insert({
    organization_id: orgId, kind: "other", severity: "warn", ref_kind: "trabalhadores_proposta", ref_id: propostaId,
    title: traduzir("O resultado não foi bom depois de uma mudança dos trabalhadores", idioma),
    body: recomendacao === "reverter"
      ? traduzir("A medição recomenda desfazer. Abra a mudança para ver o que ela fez e decidir.", idioma)
      : traduzir("A medição recomenda ajustar. Abra a mudança para ver o que ela fez e pedir uma nova versão.", idioma),
  });
  // Já há um aberto: o índice único segura.
  if (error && error.code !== "23505") throw new Error(`aviso de resultado: ${error.message}`);
}

async function resultadoDe(admin: SupabaseClient, orgId: string, v: Vencida, aplicados: ReadonlySet<string | null>, agora: Date): Promise<RetratoCalculado> {
  const fuso = await fusoDaEmpresa(admin, orgId);
  if (!ehDeGrupo(v.indicador)) {
    const { pipeline_id, canal_id } = await recorteDaTarefa({ admin, orgId, tarefaId: v.tarefa_id });
    return calcularMetrica(admin, orgId, {
      metrica: v.indicador, de: v.janela_inicio, ate: v.medir_em, fuso, pipelineId: pipeline_id, canalId: canal_id, agora,
    });
  }
  return retratoDoGrupo(admin, orgId, v, v.indicador, aplicados, fuso, agora);
}

async function retratoDoGrupo(
  admin: SupabaseClient, orgId: string, v: Vencida, indicador: IndicadorDeGrupo, aplicados: ReadonlySet<string | null>, fuso: string, agora: Date,
): Promise<RetratoCalculado> {
  const { linhas, truncado, erro } = await lerPaginado<AlvoDaAvaliacao & { lead_id: string | null }>((inicio, fim, contar) =>
    admin
      .from("trabalhadores_avaliacao_alvos").select("contact_id, lead_id, incluido_em", contar ? { count: "exact" } : undefined)
      .eq("organization_id", orgId).eq("avaliacao_id", v.id).order("contact_id").range(inicio, fim),
  );
  if (erro || truncado) throw new Error(`grupo da avaliação: ${erro ?? "leitura cortada"}`);
  // Quem teve a mudança desfeita sai da conta. Com o negócio apagado não dá para saber, e a pessoa fica.
  // Hoje nenhuma operação de grupo pode ser desfeita. Se uma passar a poder, `descadastros_no_grupo` não deve
  // usar este filtro: desfazer não apaga a mensagem que levou a pessoa a pedir para sair.
  const alvos = v.proposta_id ? linhas.filter((a) => !a.lead_id || aplicados.has(a.lead_id)) : linhas;
  const { fizeram, total, ressalvas } = await medirGrupo(
    admin, orgId, indicador, alvos, Date.parse(v.medir_em) - Date.parse(v.janela_inicio),
  );
  return {
    metrica: indicador, valor: total === 0 ? null : fizeram / total, numerador: fizeram, denominador: total,
    unidade: DEFINICAO[indicador].unidade, definicao: DEFINICAO[indicador].texto,
    de: alvos.map((a) => a.incluido_em).sort()[0] ?? v.janela_inicio, ate: v.medir_em, fuso, calculado_em: agora.toISOString(),
    ressalvas: [...ressalvas, ...(total < v.grupo_total ? (["grupo_encolheu"] as const) : [])].map((r) => RESSALVA[r]),
  };
}
