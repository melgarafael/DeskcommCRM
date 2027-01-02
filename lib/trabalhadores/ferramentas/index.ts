import { z } from "zod";

import { LEITURAS_DO_CRM_PARA_TRABALHADOR } from "@/lib/mcp/tools/classe-das-ferramentas";

import {
  CATEGORIAS_DE_ACHADO,
  LIMITES,
  METRICAS,
  MODOS_DE_LEITURA,
  OPERACOES,
  PRIORIDADES,
  TIPOS_DE_VINCULO,
  type Autonomia,
  type Funcao,
} from "../contratos";
import { MONITORADOS_POR_ANALISE, type AchadoMonitorado, type AchadoRecusado } from "../analise/retorno-da-equipe";
import { casoEscritoSchema, PERGUNTAS_POR_ENSAIO } from "../respostas";
import { conversaDaTarefa, conversasAoAlcance, negociosAoAlcance, recorteDaTarefa, SEM_LIMITE } from "./alcance";
import { definir, TODAS_AS_FUNCOES, type FerramentaDoTrabalhador } from "./definir";
import type { RetornoNoTempo } from "../operacoes/retorno-no-tempo";
import { SERVICOS } from "./ligacao";
import { AVISO_DE_DADO, marcarTextos, SEM_DADO_DE_CLIENTE, textoDoCliente } from "./saida";
import { ALVOS_DE_CONFIGURACAO, RecusaDoServico } from "./servicos";

export { ESCOPO_DE_AGIR, type FerramentaDoTrabalhador } from "./definir";

const texto = (max: number, min = 1) => z.string().trim().min(min).max(max);
const conteudo = z.record(z.string(), z.unknown()).describe("O conteúdo da operação, no formato que trabalho_ver_configuracao devolve com alvo operacao e a operacao escolhida.");
const ITENS_NA_PREVIA = 50;

const O_QUE_FAZER_COM_RECUSADOS =
  "Uma pessoa da empresa disse que estes achados não conferem, e por quê. Não quer dizer que o problema não exista: confira de novo antes de " +
  "repetir um deles, e só repita com prova nova, que chegou depois das mensagens_ja_citadas. Se o problema for real, entregue.";
const O_QUE_FAZER_COM_MONITORADOS =
  "Uma pessoa pediu para vigiar estes achados. Responda sobre cada um ao entregar. Se apareceu de novo, entregue um achado da mesma categoria, com " +
  "prova que chegou depois das mensagens_ja_citadas, e ponha o id em monitorados_que_apareceram, dentro dele. Se não apareceu no que você leu, ponha o id em monitorados_que_nao_apareceram.";
const achadoAnterior = (a: AchadoRecusado | AchadoMonitorado) => ({
  ...("motivo" in a ? { por_que_nao_confere: textoDoCliente(a.motivo) } : { id: a.id }),
  categoria: a.categoria, titulo: textoDoCliente(a.titulo), explicacao: textoDoCliente(a.explicacao), mensagens_ja_citadas: a.mensagens,
});

/** O modelo lê hora local; o banco e a tela, o instante. */
function noRelogioDaEmpresa({ inicio, fuso, com_numero, resposta_encerra, trechos }: RetornoNoTempo) {
  const relogio = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: fuso });
  const hora = (iso: string) => relogio.format(new Date(iso));
  return {
    inicio: hora(inicio), fuso, com_numero, resposta_encerra,
    trechos: trechos.map((x) => ({
      ...x,
      passos: x.passos.map((p) => ({ ...p, em: hora(p.em), ate: p.ate && hora(p.ate) })),
      fim: { ...x.fim, em: hora(x.fim.em) },
    })),
  };
}

/**
 * As ferramentas do módulo. Fora de `allTools` e do catálogo: só a execução de um trabalhador as
 * recebe. Nenhuma decide, aplica ou reverte proposta, e nenhuma manda nada para fora do CRM.
 */
export const FERRAMENTAS_DO_TRABALHADOR: readonly FerramentaDoTrabalhador[] = [
  definir({
    name: "trabalho_ver",
    description:
      "Comece por aqui. A sua tarefa: pedido, objetivo, critério, período, vínculos, comentários e respostas da pessoa, " +
      "o que você já entregou ou propôs, e o ponto que guardou antes, se está retomando. Se ela nasceu de um achado, ele vem " +
      "em achado_de_origem. Em depende_de vem o que as partes anteriores entregaram; a análise traz os achados, com o id que " +
      "trabalho_propor recebe em achado_id.",
    funcoes: TODAS_AS_FUNCOES,
    inputSchema: {},
    servico: "verTrabalho",
    executar: async (ver, _e, ctx) => ({ aviso: AVISO_DE_DADO, ...(await ver(ctx)) }),
  }),
  definir({
    name: "trabalho_comentar",
    description: "Deixa um comentário curto na tarefa, para a pessoa acompanhar. Não espera resposta.",
    funcoes: TODAS_AS_FUNCOES,
    category: "write",
    inputSchema: { texto: texto(4000) },
    servico: "comentar",
    executar: (comentar, e, ctx) => comentar(ctx, { tipo: "comentario", texto: e.texto }),
  }),
  definir({
    name: "trabalho_perguntar",
    description:
      "Faz uma pergunta à pessoa quando falta uma informação ou decisão que só ela tem. Guarde o ponto antes. " +
      "Depois de perguntar, encerre: você volta quando ela responder.",
    funcoes: TODAS_AS_FUNCOES,
    category: "write",
    inputSchema: { pergunta: texto(2000) },
    servico: "comentar",
    executar: async (comentar, e, ctx) => ({
      ...(await comentar(ctx, { tipo: "pergunta", texto: e.pergunta })),
      agora: "Encerre. A tarefa continua quando a pessoa responder.",
    }),
  }),
  definir({
    name: "trabalho_guardar_ponto",
    description:
      "Guarda onde você parou, para retomar se a execução cair. Guarde ids, contagens e o próximo passo; nunca copie conversa. " +
      "Cada chamada substitui a anterior.",
    funcoes: TODAS_AS_FUNCOES,
    category: "write",
    inputSchema: { ponto: z.record(z.string(), z.unknown()) },
    servico: "guardarPonto",
    executar: async (guardar, e, ctx) => {
      await guardar(ctx, { ponto: e.ponto });
      return { guardado: true };
    },
  }),
  definir({
    name: "trabalho_concluir",
    description:
      "Encerra o seu trabalho com um resumo para a pessoa: o que fez, o que achou e o que falta. `texto` é o resultado por " +
      "escrito, quando a tarefa não é análise, proposta nem ensaio. Depois de concluir, encerre.",
    funcoes: TODAS_AS_FUNCOES,
    category: "write",
    inputSchema: { titulo: texto(140, 3), resumo: texto(4000, 3), texto: texto(20_000).optional() },
    servico: "concluir",
    executar: async (concluir, e, ctx) => ({ ...(await concluir(ctx, e)), agora: "Encerre." }),
  }),

  definir({
    name: "trabalho_equipe",
    description: "Quem está ativo na equipe de trabalhadores: funções, missão e quantas tarefas cada um tem na fila.",
    funcoes: ["coordenador"],
    inputSchema: {},
    servico: "verEquipe",
    executar: (ver, _e, ctx) => ver(ctx),
  }),
  definir({
    name: "trabalho_delegar",
    description:
      "Cria uma subtarefa para alguém da equipe. Sem trabalhador_id, vai para quem tem a função do tipo. A subtarefa nunca " +
      "tem mais ferramentas, autonomia ou verba que a sua. Use depende_de com ids de subtarefas suas para pôr em ordem. " +
      "Depois de delegar tudo, encerre: você volta quando elas terminarem.",
    funcoes: ["coordenador"],
    category: "write",
    inputSchema: {
      titulo: texto(140, 3),
      pedido: texto(8000, 3),
      tipo: z.enum(["investigar", "preparar", "executar", "testar"]),
      trabalhador_id: z.uuid().optional(),
      objetivo: texto(1000).optional(),
      criterio: texto(1000).optional(),
      prioridade: z.enum(PRIORIDADES).default("normal"),
      de: z.iso.date().optional(),
      ate: z.iso.date().optional(),
      modo_de_leitura: z.enum(MODOS_DE_LEITURA).optional(),
      autonomia: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
      verba_centavos: z.number().int().min(0).max(100_000).optional(),
      ferramentas: z.array(z.string().max(80)).max(200).optional(),
      depende_de: z.array(z.uuid()).max(LIMITES.filhasPorTarefa).default([]),
      vinculos: z.array(z.strictObject({ tipo: z.enum(TIPOS_DE_VINCULO), alvo_id: z.uuid() })).max(50).default([]),
    },
    servico: "delegar",
    auditar: ["tipo", "trabalhador_id", "prioridade", "de", "ate", "autonomia", "verba_centavos", "ferramentas", "depende_de", "vinculos"],
    executar: (delegar, e, ctx) => delegar(ctx, e),
  }),
  definir({
    name: "trabalho_acompanhar",
    description: "Como estão as subtarefas que você criou: situação, entregas, propostas e perguntas em aberto.",
    funcoes: ["coordenador"],
    inputSchema: {},
    servico: "acompanhar",
    executar: async (acompanhar, _e, ctx) => ({ aviso: AVISO_DE_DADO, ...(await acompanhar(ctx)) }),
  }),

  definir({
    name: "trabalho_conversas_proximas",
    description:
      "As próximas conversas desta tarefa que ainda faltam ler, e a cobertura até agora. Chame de novo até acabar. Só no primeiro " +
      "lote, antes de você ler, podem vir ja_recusados, achados que a empresa disse que não conferem, e em_monitoramento, os que ela " +
      "pediu para vigiar. Guarde as duas listas até entregar: elas só se repetem com listas: true.",
    funcoes: ["analista"],
    inputSchema: {
      limite: z.number().int().min(1).max(LIMITES.conversasPorLote).default(LIMITES.conversasPorLote),
      listas: z.boolean().default(false).describe("true traz de novo ja_recusados e em_monitoramento, como estão agora."),
    },
    servico: "conversasProximas",
    auditar: ["limite", "listas"],
    executar: async (proximas, e, ctx) => {
      const { recusados, monitorados, ...lote } = await proximas(ctx, e);
      // O funil e o canal já valeram ao escolher as conversas (`prepararSelecao`); aqui, só quem deixou de poder ser visto.
      const visiveis = await conversasAoAlcance(ctx, lote.conversas.map((c) => c.conversation_id), SEM_LIMITE);
      return {
        ...lote,
        conversas: lote.conversas.filter((c) => visiveis.has(c.conversation_id)),
        ...(recusados.length + monitorados.length > 0 ? { aviso: AVISO_DE_DADO } : {}),
        ...(recusados.length > 0 ? { ja_recusados: { o_que_fazer: O_QUE_FAZER_COM_RECUSADOS, achados: recusados.map(achadoAnterior) } } : {}),
        ...(monitorados.length > 0 ? { em_monitoramento: { o_que_fazer: O_QUE_FAZER_COM_MONITORADOS, achados: monitorados.map(achadoAnterior) } } : {}),
      };
    },
  }),
  definir({
    name: "trabalho_ler_conversa",
    description:
      "Lê uma conversa desta tarefa, em páginas, da mais antiga para a mais nova. Chame de novo com o mesmo id até " +
      "terminou: true. Cite só mensagem que você leu aqui, pelo id. do_inicio relê desde o começo.",
    funcoes: ["analista"],
    inputSchema: { conversation_id: z.uuid(), do_inicio: z.boolean().default(false) },
    servico: "lerConversa",
    auditar: ["conversation_id", "do_inicio"],
    executar: async (ler, e, ctx) => {
      if (!(await conversaDaTarefa(ctx, e.conversation_id))) throw new RecusaDoServico("conversa_fora_do_alcance");
      const pagina = await ler(ctx, e);
      if (pagina.conversation_id !== e.conversation_id) throw new Error("pagina_de_outra_conversa");
      return {
        aviso: AVISO_DE_DADO,
        conversation_id: pagina.conversation_id,
        terminou: pagina.terminou,
        mensagens: pagina.mensagens.map((m) => ({
          id: m.id, de: m.de, em: m.em, ...(m.anexo ? { anexo: m.anexo } : {}), ...(textoDoCliente(m.texto) ?? {}),
        })),
      };
    },
  }),
  definir({
    name: "trabalho_metrica",
    description:
      "Um número oficial do CRM, calculado pelo servidor, com definição, período e ressalvas. Para usar o número em " +
      "trabalho_entregar_analise, escreva {{metrica:ID}} no lugar dele, com o id devolvido aqui: o servidor põe o valor. " +
      "valor nulo quer dizer não medido, nunca zero. Sem datas, usa o período da tarefa; com elas, pode ser outro período, para " +
      "comparar. O funil é sempre o da tarefa, quando ela tem um.",
    funcoes: ["analista"],
    inputSchema: { metrica: z.enum(METRICAS), de: z.iso.date().optional(), ate: z.iso.date().optional(), pipeline_id: z.uuid().optional() },
    servico: "medir",
    auditar: ["metrica", "de", "ate", "pipeline_id"],
    executar: (medir, e, ctx) => medir(ctx, e),
  }),
  definir({
    name: "trabalho_entregar_analise",
    description:
      "Entrega a análise: resumo, ids das métricas usadas e achados. Todo achado leva prova, com o id da conversa e da mensagem " +
      "que você leu. Número no texto só como {{metrica:ID}}, com o id de trabalho_metrica (exemplo: \"Foram {{metrica:ID}} " +
      "atendimentos.\"); número digitado, por extenso ou estimado é recusado, salvo o que está na mensagem citada como prova. " +
      "Não ponha nome, telefone nem e-mail de cliente no texto. Diga de cada achado de em_monitoramento se apareceu de novo: o id vai em " +
      "monitorados_que_apareceram, dentro do achado que o prova, ou em monitorados_que_nao_apareceram.",
    funcoes: ["analista"],
    category: "write",
    inputSchema: {
      titulo: texto(140, 3),
      resumo: texto(4000, 3),
      metricas: z.array(z.uuid()).max(40).default([]),
      achados: z
        .array(
          z.strictObject({
            categoria: z.enum(CATEGORIAS_DE_ACHADO),
            titulo: texto(200, 3),
            explicacao: texto(2000, 3),
            provas: z.array(z.strictObject({ conversation_id: z.uuid(), message_id: z.uuid() })).min(1).max(20),
            monitorados_que_apareceram: z.array(z.uuid()).max(MONITORADOS_POR_ANALISE).default([]),
          }),
        )
        .max(40)
        .default([]),
      monitorados_que_nao_apareceram: z.array(z.uuid()).max(MONITORADOS_POR_ANALISE).default([]),
    },
    servico: "entregarAnalise",
    auditar: ["metricas", "monitorados_que_nao_apareceram"],
    executar: (entregar, e, ctx) => entregar(ctx, e),
  }),

  definir({
    name: "trabalho_ver_configuracao",
    description:
      "Como a empresa está configurada hoje: agente, funil, agenda, retorno, memória ou conhecimento. Sem id, a lista; com id, " +
      "o detalhe. Agente que nunca foi publicado mostra o rascunho. O alvo operacao lista as mudanças que você pode propor e, com operacao, o formato do conteúdo dela.",
    funcoes: ["treinador", "operador"],
    inputSchema: { alvo: z.enum(ALVOS_DE_CONFIGURACAO), id: z.uuid().optional(), operacao: z.enum(OPERACOES).optional() },
    servico: "verConfiguracao",
    auditar: ["alvo", "id", "operacao"],
    executar: async (ver, e, ctx) => ({ aviso: AVISO_DE_DADO, ...(await ver(ctx, e)) }),
  }),
  definir({
    name: "trabalho_prever",
    description:
      "Mostra o que uma mudança faria, sem gravar nada: itens, o que fica de fora e por quê, efeitos e impedimentos. Sequência de retorno " +
      "traz no_tempo: quando cada passo aconteceria para quem começasse agora, no fuso da empresa. Use antes de propor. " +
      SEM_DADO_DE_CLIENTE,
    funcoes: ["treinador", "operador"],
    inputSchema: { operacao: z.enum(OPERACOES), conteudo },
    servico: "prever",
    auditar: ["operacao"],
    executar: async (prever, e, ctx) => {
      const { itens, efeitos, impedimentos, reversivel, no_tempo } = await prever(ctx, e);
      return {
        itens_total: itens.length, itens: itens.slice(0, ITENS_NA_PREVIA), efeitos, impedimentos, reversivel,
        ...(no_tempo?.length ? { no_tempo: no_tempo.map(noRelogioDaEmpresa) } : {}),
      };
    },
  }),
  definir({
    name: "trabalho_propor",
    description:
      "Cria a proposta de mudança para uma pessoa decidir. Nada muda no CRM até ela aprovar. substitui_id troca uma proposta " +
      "sua que recebeu pedido de ajuste. Com impedimentos, a proposta não é criada. " +
      SEM_DADO_DE_CLIENTE,
    funcoes: ["treinador", "operador"],
    autonomiaMinima: 2,
    category: "write",
    inputSchema: {
      operacao: z.enum(OPERACOES),
      titulo: texto(140, 3),
      justificativa: texto(4000, 3),
      conteudo,
      achado_id: z.uuid().optional(),
      substitui_id: z.uuid().optional(),
    },
    servico: "propor",
    auditar: ["operacao", "achado_id", "substitui_id"],
    executar: (propor, e, ctx) => propor(ctx, e),
  }),
  definir({
    name: "trabalho_buscar_negocios",
    description: "Encontra negócios por funil, etapa, situação e tempo parado, para montar um lote, dentro do funil e do canal da " +
      "tarefa. Não traz contato nem telefone.",
    funcoes: ["operador"],
    inputSchema: {
      pipeline_id: z.uuid().optional(),
      etapa_id: z.uuid().optional(),
      situacao: z.enum(["aberto", "ganho", "perdido"]).default("aberto"),
      parado_ha_dias: z.number().int().min(1).max(365).optional(),
      sem_proximo_passo: z.boolean().optional(),
      limite: z.number().int().min(1).max(LIMITES.itensPorLote).default(50),
      cursor: z.string().max(500).optional(),
    },
    servico: "buscarNegocios",
    auditar: ["pipeline_id", "etapa_id", "situacao", "parado_ha_dias", "sem_proximo_passo", "limite"],
    executar: async (buscar, e, ctx) => {
      const achados = await buscar(ctx, e);
      const visiveis = await negociosAoAlcance(ctx, achados.negocios.map((n) => n.negocio_id), await recorteDaTarefa(ctx));
      return {
        aviso: AVISO_DE_DADO,
        negocios: achados.negocios
          .filter((n) => visiveis.has(n.negocio_id))
          .map((n) => ({
            negocio_id: n.negocio_id, titulo: textoDoCliente(n.titulo), pipeline_id: n.pipeline_id, etapa_id: n.etapa_id,
            etapa: n.etapa, valor_cents: n.valor_cents, moeda: n.moeda, parado_desde: n.parado_desde,
          })),
        cursor: achados.cursor,
        total: achados.total,
      };
    },
  }),

  definir({
    name: "trabalho_ensaiar",
    description:
      "Compara a versão atual do agente (o rascunho, se ele nunca foi publicado) com a proposta, nas mesmas perguntas, sem falar com ninguém. Gasta crédito de IA da " +
      "empresa. Mande proposta_id, ou agent_id com versao_candidata_id. As conversas que provam o achado de origem e outras do agente " +
      "entram sozinhas. Em casos, escreva até 6 perguntas suas, com a resposta esperada; nao_pode_piorar protege o que já funciona: se " +
      "piorar, a mudança não pode ser aprovada. O seu teste informa; só o pedido por uma pessoa volta a permitir a aprovação. Não copie nome, telefone nem outro dado de cliente. O teste roda " +
      "depois desta execução: com volta_com_o_resultado verdadeiro, encerre sem concluir, e você volta quando ele terminar, com o resultado em " +
      "trabalho_ver_ensaio. Com falso, conclua agora e diga que o teste ficou rodando.",
    funcoes: ["treinador", "testador"],
    category: "write",
    inputSchema: {
      proposta_id: z.uuid().optional(),
      agent_id: z.uuid().optional(),
      versao_candidata_id: z.uuid().optional(),
      casos: z.array(casoEscritoSchema).max(PERGUNTAS_POR_ENSAIO).optional(),
    },
    servico: "ensaiar",
    auditar: ["proposta_id", "agent_id", "versao_candidata_id"],
    executar: (ensaiar, { proposta_id, agent_id, versao_candidata_id, casos }, ctx) => {
      if (proposta_id && !agent_id && !versao_candidata_id) return ensaiar(ctx, { proposta_id, casos });
      if (!proposta_id && agent_id && versao_candidata_id) return ensaiar(ctx, { agent_id, versao_candidata_id, casos });
      throw new RecusaDoServico("alvo_do_ensaio_invalido", "Mande proposta_id, ou agent_id e versao_candidata_id juntos.");
    },
  }),
  definir({
    name: "trabalho_ver_ensaio",
    description:
      "O resultado de um ensaio: placar e casos. Caso reservado aparece só no placar para quem prepara a mudança, para ela não " +
      "ser feita sob medida para o teste.",
    funcoes: ["treinador", "testador"],
    inputSchema: { ensaio_id: z.uuid() },
    servico: "verEnsaio",
    auditar: ["ensaio_id"],
    executar: async (ver, e, ctx) => {
      const { casos, ...ensaio } = await ver(ctx, e);
      const visiveis = ctx.funcoes.includes("treinador") ? casos.filter((c) => !c.reservado) : casos;
      return {
        aviso: AVISO_DE_DADO,
        ...ensaio,
        casos_reservados: casos.filter((c) => c.reservado).length,
        casos: visiveis.map((c) => ({
          ...c, pergunta: textoDoCliente(c.pergunta), esperado: textoDoCliente(c.esperado), atual: marcarTextos(c.atual),
          candidata: marcarTextos(c.candidata), veredito: c.veredito && { ...c.veredito, motivo: textoDoCliente(c.veredito.motivo) },
        })),
      };
    },
  }),
  definir({
    name: "trabalho_avaliar",
    description:
      "Marca uma medição a mais de uma mudança já aplicada: qual indicador e em quantos dias. O grupo fica congelado agora, e o servidor " +
      "mede sozinho na data. Se o indicador já estiver marcado para esta mudança, devolve a medição que existe.",
    funcoes: ["operador", "analista"],
    category: "write",
    inputSchema: { proposta_id: z.uuid().optional(), indicador: z.enum(METRICAS), dias: z.number().int().min(1).max(90) },
    servico: "avaliar",
    auditar: ["proposta_id", "indicador", "dias"],
    executar: (avaliar, e, ctx) => avaliar(ctx, e),
  }),
];

const PELO_NOME = new Map(FERRAMENTAS_DO_TRABALHADOR.map((f) => [f.name, f]));

/**
 * O que sobra de uma lista para estas funções e esta autonomia. É a última palavra: nome que não é do
 * módulo nem está em `LEITURAS_DO_CRM_PARA_TRABALHADOR` cai aqui, mesmo gravado na execução.
 */
export function ferramentasPermitidas(nomes: readonly string[], funcoes: readonly Funcao[], autonomia: Autonomia): string[] {
  const usaEstaPorta = funcoes.some((f) => TODAS_AS_FUNCOES.includes(f));
  return [...new Set(nomes)].filter((nome) => {
    const doModulo = PELO_NOME.get(nome);
    if (!doModulo) return usaEstaPorta && LEITURAS_DO_CRM_PARA_TRABALHADOR.has(nome);
    return SERVICOS[doModulo.servico] !== undefined && autonomia >= doModulo.autonomiaMinima && doModulo.funcoes.some((f) => funcoes.includes(f));
  });
}
