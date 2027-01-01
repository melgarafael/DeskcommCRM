import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";

import { entregarAnalise } from "../analise/entrega";
import { conversasProximas, lerConversa } from "../analise/leitura";
import { avaliar, mesmaArvore } from "../avaliacao/agendar";
import { criarEnsaio, verEnsaio } from "../ensaio/ensaio";
import { medir } from "../metricas/medir";
import { lerProposta, RecusaDeProposta } from "../propostas/comum";
import { retornoNoTempo } from "../operacoes/retorno-no-tempo";
import { preverMudanca, proporMudanca } from "../propostas/criar";
import type { Previsao } from "../operacoes/tipos";
import { conversasAoAlcance, exigirNoRecorte, recorteDaTarefa, type Recorte } from "./alcance";
import { verConfiguracao } from "./configuracao";
import { buscarNegocios } from "./negocios";
import { RecusaDoServico, type ServicosDoTrabalhador } from "./servicos";
import { servicosDoBanco } from "./servicos-do-banco";

/** Numa tarefa de um canal, a sequência sai por ele, e não pelo da última conversa do cliente. Fica no conteúdo, que é o que a pessoa aprova. */
const peloCanalDaTarefa = (operacao: string, conteudo: Record<string, unknown>, { canal_id }: Recorte): Record<string, unknown> =>
  operacao === "negocios.inscrever" && canal_id ? { ...conteudo, canal_id } : conteudo;

/** Os serviços de cada área, na assinatura que a porta espera. A recusa de cada uma quem traduz é `definir`. */
export const SERVICOS: ServicosDoTrabalhador = {
  ...servicosDoBanco,
  conversasProximas,
  lerConversa,
  medir,
  entregarAnalise,
  avaliar,
  verConfiguracao,
  buscarNegocios,

  async prever(ctx, pedido) {
    const { operacao } = pedido;
    const conteudo = peloCanalDaTarefa(operacao, pedido.conteudo, await exigirNoRecorte(ctx, pedido.conteudo));
    const { previsao } = await preverMudanca(ctx.admin, ctx, { operacao, conteudo });
    const noTempo = await Promise.all(previsao.itens.map((i) => retornoNoTempo(ctx, i)));
    return { ...previsao, no_tempo: noTempo.filter((x) => x !== null) };
  },

  async propor(ctx, { operacao, titulo, justificativa, conteudo: pedido, achado_id, substitui_id }) {
    const conteudo = peloCanalDaTarefa(operacao, pedido, await exigirNoRecorte(ctx, pedido));
    try {
      const { id, situacao, previsao } = await proporMudanca(ctx.admin, getRequestPool(), ctx, {
        operacao, titulo, justificativa, conteudo, achadoId: achado_id, substituiId: substitui_id,
      });
      return {
        criada: true, proposta_id: id, situacao, itens_total: previsao.itens.length,
        itens_fora: previsao.itens.filter((i) => i.situacao !== "pendente").length,
      };
    } catch (err) {
      if (!(err instanceof RecusaDeProposta) || err.codigo !== "impedida") throw err;
      return { criada: false, impedimentos: err.detalhes?.impedimentos as Previsao["impedimentos"] };
    }
  },

  async ensaiar(ctx, pedido) {
    // A tela pede administrador para testar um agente; a tarefa de um gerente não vira um caminho mais curto.
    if (ctx.papel !== "admin") {
      throw new RecusaDoServico("papel_insuficiente", "Só a tarefa pedida por um administrador testa um agente. Diga isso à pessoa.");
    }
    const { admin, orgId, autor, requestId, tarefaId, execucaoId } = ctx;
    if ("proposta_id" in pedido) {
      const proposta = await lerProposta(admin, orgId, pedido.proposta_id);
      if (!proposta || !(await mesmaArvore(admin, orgId, tarefaId, proposta.tarefa_id))) throw new RecusaDeProposta("proposta_inexistente");
      await exigirNoRecorte(ctx, proposta.conteudo);
    } else await exigirNoRecorte(ctx, pedido);
    const daTarefa = "proposta_id" in pedido ? {} : { tarefaId };
    const quem = { orgId, autor, requestId, por: "trabalhador" as const, espera: { tarefaId, execucaoId }, ...daTarefa };
    const { id, volta } = await criarEnsaio(admin, getRequestPool(), quem, pedido);
    return { ensaio_id: id, volta_com_o_resultado: volta === true, situacao: (await verEnsaio(admin, getRequestPool(), orgId, id, "trabalhador")).situacao };
  },

  async verEnsaio(ctx, { ensaio_id }) {
    const { admin, orgId, tarefaId } = ctx;
    const ensaio = await verEnsaio(admin, getRequestPool(), orgId, ensaio_id, "trabalhador");
    if (!ensaio.tarefa_id || !(await mesmaArvore(admin, orgId, tarefaId, ensaio.tarefa_id))) throw new RecusaDeProposta("nao_encontrado");
    const recorte = await recorteDaTarefa(ctx);
    if (!recorte.pipeline_id && !recorte.canal_id) return ensaio;
    // O teste usa conversas do agente inteiro: a de outro funil ou canal conta no placar, sem o texto.
    const { data, error } = await buscaEmLotes<{ id: string; origem_conversation_id: string | null }>(ensaio.casos.map((c) => c.id), (lote) =>
      admin.from("trabalhadores_ensaio_casos").select("id, origem_conversation_id").eq("organization_id", orgId).in("id", lote),
    );
    if (error) throw new Error(`casos do ensaio: ${error.message}`);
    const visiveis = await conversasAoAlcance(ctx, data.flatMap((c) => c.origem_conversation_id ?? []), recorte);
    const abertos = new Set(data.filter((c) => !c.origem_conversation_id || visiveis.has(c.origem_conversation_id)).map((c) => c.id));
    return {
      ...ensaio,
      casos: ensaio.casos.map((c) =>
        abertos.has(c.id)
          ? c
          : { ...c, pergunta: null, esperado: null, atual: null, candidata: null, veredito: c.veredito && { ...c.veredito, motivo: null } },
      ),
    };
  },
};
