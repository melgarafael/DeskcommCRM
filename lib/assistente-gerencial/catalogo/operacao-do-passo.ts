import type { Passo } from "./plano";
import type { Operacao } from "./operacoes-revisaveis";
export function operacaoDoPasso(p: Passo): Operacao | undefined {
  if (p.tipo === "configurar_atendimento" || p.tipo === "operacao_revisada") return p.efeito.acao;
  if (p.tipo === "etapa_do_funil" || p.tipo === "versao_do_agente") return p.pedido.acao;
  if (p.tipo === "rascunho") {
    if (p.conteudo.recurso === "automacao" && p.conteudo.efeito.acao === "tarefa_de_entrada")
      return "tarefa_de_entrada";
    return p.conteudo.recurso;
  }
  if (p.tipo === "agente")
    return p.operacao.tipo === "teste" ? "testar_agente" : "editar_instrucao_agente";
  if (p.tipo === "regra") return "estado_regra";
  if (p.tipo === "vinculo_da_regra" || p.tipo === "etiqueta_da_regra") return "automacao";
  if (
    p.tipo === "espera" ||
    p.tipo === "publicacao" ||
    p.tipo === "retomada" ||
    p.tipo === "usar_fluxo"
  )
    return "fluxo";
  if (p.tipo === "operacao_ia" || p.tipo === "apoio_inbox") return p.efeito.acao;
  if (p.tipo === "registro_comercial") return p.efeito.acao;
  if (p.tipo === "alteracao_amigo") return p.acao;
  if (p.tipo === "reserva_clinica")
    return p.vaga.selecao.provedor === "amigo" ? "reservar_amigo" : "reservar_feegow";
  if (p.tipo === "meta_mensal" || p.tipo === "ficha" || p.tipo === "editar_setor") return p.tipo;
  if (p.tipo === "configuracao_ia") return p.pedido.tipo;
  if (p.tipo === "responsavel_do_tipo") return p.tipo;
  if (p.tipo === "desfecho") return p.efeito.acao;
  if (p.tipo === "sugerir_campo" || p.tipo === "diagnostico_comercial") return p.tipo;
  if (p.tipo === "editar_tarefa" || p.tipo === "responsavel_do_negocio") return p.tipo;
  if (p.tipo === "compromisso") return p.alteracao.acao;
  if (p.tipo === "selecao_prospeccao") return p.tipo;
  if (p.tipo === "acao_campanha")
    return p.acao === "preparar" ? "preparar_publico" : "iniciar_campanha";
  if (p.tipo === "cadastro_comercial") return p.cadastro.tipo;
  if (p.tipo === "negocio") return p.origem ? "mover_negocio" : "negocio";
  if (
    p.tipo === "setor_da_conversa" ||
    p.tipo === "repasse" ||
    p.tipo === "nota_interna" ||
    p.tipo === "tarefa" ||
    p.tipo === "tratamento"
  )
    return p.tipo;
}
