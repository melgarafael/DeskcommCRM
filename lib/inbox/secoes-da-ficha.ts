/**
 * ONDE MORA CADA BLOCO DA FICHA, NOS DESPLEGABLES (fork, dez/2026).
 *
 * Substitui o mapa das quatro abas (`abas-do-contato.ts`) na tela: a ficha agora
 * é uma pilha de desplegables independentes. O mapa é FECHADO no catálogo de
 * módulos — bloco novo sem seção aqui não compila, então nenhum bloco fica órfão.
 * A carteira segue fixa no topo, fora dos desplegables.
 */

import type { IdModuloDaLateral } from "./modulos-da-lateral";
import type { SecaoDaFicha } from "./vista";

export const SECAO_DO_BLOCO: Record<IdModuloDaLateral, SecaoDaFicha | "topo"> = {
  carteira: "topo",
  leads: "negocio",
  compras: "negocio",
  pedidos: "negocio",
  anotacoes: "notas",
  tarefas: "tarefas",
  demandas: "negocio",
  tags: "etiquetas",
  contato: "contato",
  anuncio: "contato",
  "perfil-enriquecido": "contato",
  hospedagem: "contato",
  followup: "automacao",
  memoria: "automacao",
  roteiros: "automacao",
  atividade: "historico",
  acervo: "historico",
};

/** O título de cada desplegable (chave do dicionário, em português). */
export const TITULO_DA_SECAO: Record<SecaoDaFicha, string> = {
  negocio: "Negócio e plano",
  notas: "Notas",
  tarefas: "Tarefas",
  etiquetas: "Etiquetas do bot",
  contato: "Contato e anúncio",
  automacao: "Automação",
  historico: "Histórico e acervo",
};
