import { operacaoDoPasso } from "./catalogo/operacao-do-passo";
import type { Plano, SaldoDoPedido, Passo } from "./plano";
import { TAMANHO_DA_JANELA } from "./janelas-do-plano";

type Estado =
  | "orientacao"
  | "consulta"
  | "esclarecer"
  | "revisao"
  | "edicao_local"
  | "interrompido"
  | "aceito"
  | "parcial"
  | "conferir"
  | "verificado";
export function resultadoSimples(estado: Estado) {
  return { resultado: { estado } };
}

// A fonte de verdade é o plano validado no servidor e seus recibos, nunca
// a frase produzida pelo modelo. O saldo pode abranger outras revisões.
function efeito(p: Passo) {
  if (p.tipo === "operacao_empresa")
    return p.pedido.acao === "desfazer_importacao"
      ? "exclusao"
      : p.pedido.acao === "alterar_papel" ||
          [
            "unir_fichas",
            "registrar_recusa_de_ofertas",
            "etiqueta_em_lote",
            "meu_idioma",
            "alterar_secao_proposta",
            "editar_habilidade",
            "horarios_do_hotel",
            "situacao_da_ouvidoria",
            "sair_da_espera",
          ].includes(p.pedido.acao) ||
          p.pedido.acao === "estado_alerta" ||
          p.pedido.acao === "acesso_da_equipe" ||
          p.pedido.acao === "ajustar_marca" ||
          p.pedido.acao === "meus_lembretes" ||
          p.pedido.acao === "densidade_da_tela" ||
          p.pedido.acao === "prazo_de_etapa_parada" ||
          p.pedido.acao === "tipos_de_link"
        ? "alteracao"
        : "cadastro";
  if (p.tipo === "etiqueta") return p.modo === "usar" ? "reaproveitado" : "cadastro";
  if (p.tipo === "implantacao") {
    if (p.modo === "usar") return "reaproveitado";
    switch (p.conteudo.recurso) {
      case "automacao":
        return "pausada";
      case "agente":
      case "fluxo":
        return "rascunho";
      default:
        return "cadastro";
    }
  }
  const a = p.tipo === "catalogo" ? p.acao : p;
  if (a.tipo === "regra") return a.ativa ? "ativa" : "pausada";
  if (a.tipo === "rascunho") return a.conteudo.recurso === "automacao" ? "pausada" : "rascunho";
  return a.tipo;
}

export function resultadoDoPlano(plano: Plano, saldo?: SaldoDoPedido, incerto = false) {
  const { passos, conferidos } = plano.dados;
  const total = passos.length,
    feitos = conferidos.length;
  const revisar =
    incerto || saldo === "rever" || conferidos.some((r) => r.avisos?.length || r.previa?.bloqueada);
  const estado: Estado = revisar
    ? "conferir"
    : !feitos
      ? "revisao"
      : feitos === total && saldo === "conferido"
        ? "verificado"
        : "parcial";
  return {
    ...(saldo && { saldo }),
    resultado: {
      estado,
      total,
      conferidos: feitos,
      janela: Math.ceil(Math.min(feitos + 1, total) / TAMANHO_DA_JANELA),
      janelas: Math.ceil(total / TAMANHO_DA_JANELA),
      itens: passos.map((p, i) => ({
        passo: i + 1,
        operacao:
          p.tipo === "catalogo"
            ? (operacaoDoPasso(p.acao) ?? p.acao.tipo)
            : p.tipo === "operacao_empresa"
              ? p.pedido.acao
              : p.tipo === "ajuste"
                ? p.grupo
                : p.tipo === "implantacao"
                  ? p.conteudo.recurso
                  : p.tipo,
        efeito: !conferidos[i]
          ? incerto && i === feitos
            ? "incerto"
            : "pendente"
          : conferidos[i]?.avisos?.length || conferidos[i]?.previa?.bloqueada
            ? "conferir"
            : efeito(p),
      })),
    },
  };
}
