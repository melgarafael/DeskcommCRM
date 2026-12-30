// Imports explícitos incluem o curso na instalação sem ler arquivos do servidor em runtime.
import { Modulo } from "@/curso/licao";
import agenda from "@/curso/licoes/agenda.json";
import agentes from "@/curso/licoes/agentes.json";
import alertas_da_ia from "@/curso/licoes/alertas-da-ia.json";
import api_tokens from "@/curso/licoes/api-tokens.json";
import app_no_celular from "@/curso/licoes/app-no-celular.json";
import atividades from "@/curso/licoes/atividades.json";
import atualizacao from "@/curso/licoes/atualizacao.json";
import automacoes from "@/curso/licoes/automacoes.json";
import aviso_de_agendamento from "@/curso/licoes/aviso-de-agendamento.json";
import aviso_no_whatsapp from "@/curso/licoes/aviso-no-whatsapp.json";
import campanhas from "@/curso/licoes/campanhas.json";
import casos from "@/curso/licoes/casos.json";
import chamadas from "@/curso/licoes/chamadas.json";
import comandas from "@/curso/licoes/comandas.json";
import conexoes from "@/curso/licoes/conexoes.json";
import conhecimento from "@/curso/licoes/conhecimento.json";
import contatos from "@/curso/licoes/contatos.json";
import conversoes from "@/curso/licoes/conversoes.json";
import credenciais from "@/curso/licoes/credenciais.json";
import dados_externos from "@/curso/licoes/dados-externos.json";
import desempenho from "@/curso/licoes/desempenho.json";
import distribuicao_de_atendimento from "@/curso/licoes/distribuicao-de-atendimento.json";
import empresas from "@/curso/licoes/empresas.json";
import equipe from "@/curso/licoes/equipe.json";
import etapas_do_funil from "@/curso/licoes/etapas-do-funil.json";
import execucoes from "@/curso/licoes/execucoes.json";
import extensoes from "@/curso/licoes/extensoes.json";
import financeiro from "@/curso/licoes/financeiro.json";
import fluxos_de_atendimento from "@/curso/licoes/fluxos-de-atendimento.json";
import follow_ups from "@/curso/licoes/follow-ups.json";
import funis from "@/curso/licoes/funis.json";
import importacoes from "@/curso/licoes/importacoes.json";
import inbox from "@/curso/licoes/inbox.json";
import lgpd from "@/curso/licoes/lgpd.json";
import marca from "@/curso/licoes/marca.json";
import memoria from "@/curso/licoes/memoria.json";
import meta_ads_conexao from "@/curso/licoes/meta-ads-conexao.json";
import meta_ads from "@/curso/licoes/meta-ads.json";
import meta_de_vendas from "@/curso/licoes/meta-de-vendas.json";
import modelos_de_proposta from "@/curso/licoes/modelos-de-proposta.json";
import notificacoes from "@/curso/licoes/notificacoes.json";
import organizacao from "@/curso/licoes/organizacao.json";
import perfil from "@/curso/licoes/perfil.json";
import pessoas from "@/curso/licoes/pessoas.json";
import plano_e_cobranca from "@/curso/licoes/plano-e-cobranca.json";
import planos_de_tarefa from "@/curso/licoes/planos-de-tarefa.json";
import produtos from "@/curso/licoes/produtos.json";
import propostas_da_ia from "@/curso/licoes/propostas-da-ia.json";
import propostas_do_crm from "@/curso/licoes/propostas-do-crm.json";
import propostas from "@/curso/licoes/propostas.json";
import prospeccao from "@/curso/licoes/prospeccao.json";
import provedores from "@/curso/licoes/provedores.json";
import radar from "@/curso/licoes/radar.json";
import recursos_opcionais from "@/curso/licoes/recursos-opcionais.json";
import respostas_rapidas from "@/curso/licoes/respostas-rapidas.json";
import roteadores from "@/curso/licoes/roteadores.json";
import seguranca from "@/curso/licoes/seguranca.json";
import servidor_mcp_externo from "@/curso/licoes/servidor-mcp-externo.json";
import skills from "@/curso/licoes/skills.json";
import tags from "@/curso/licoes/tags.json";
import tarefas from "@/curso/licoes/tarefas.json";
import tipos_de_agendamento from "@/curso/licoes/tipos-de-agendamento.json";
import trunk_sip from "@/curso/licoes/trunk-sip.json";
import uso_e_orcamento from "@/curso/licoes/uso-e-orcamento.json";
import webhooks from "@/curso/licoes/webhooks.json";

export const aulasDaEmpresa = [
  agenda,
  agentes,
  alertas_da_ia,
  api_tokens,
  app_no_celular,
  atividades,
  atualizacao,
  automacoes,
  aviso_de_agendamento,
  aviso_no_whatsapp,
  campanhas,
  casos,
  chamadas,
  comandas,
  conexoes,
  conhecimento,
  contatos,
  conversoes,
  credenciais,
  dados_externos,
  desempenho,
  distribuicao_de_atendimento,
  empresas,
  equipe,
  etapas_do_funil,
  execucoes,
  extensoes,
  financeiro,
  fluxos_de_atendimento,
  follow_ups,
  funis,
  importacoes,
  inbox,
  lgpd,
  marca,
  memoria,
  meta_ads_conexao,
  meta_ads,
  meta_de_vendas,
  modelos_de_proposta,
  notificacoes,
  organizacao,
  perfil,
  pessoas,
  plano_e_cobranca,
  planos_de_tarefa,
  produtos,
  propostas_da_ia,
  propostas_do_crm,
  propostas,
  prospeccao,
  provedores,
  radar,
  recursos_opcionais,
  respostas_rapidas,
  roteadores,
  seguranca,
  servidor_mcp_externo,
  skills,
  tags,
  tarefas,
  tipos_de_agendamento,
  trunk_sip,
  uso_e_orcamento,
  webhooks,
].map((aula) => Modulo.parse(aula));
