import { followupGatilhoPresencaHandler } from "@/lib/followup/gatilho-presenca.handler";
import { followupGatilhoRetornoHandler } from "@/lib/followup/gatilho-retorno.handler";
/**
 * Centralised handler registration for the event_log dispatcher.
 *
 * Imported by the cron drain route (and the workers entry point) so a single
 * call wires every consumer. Keep it lightweight — no DB calls at import time.
 */

import { aiResponseHandler } from "@/workers/ai-response-worker.handler";
import { aiSentimentHandler } from "@/workers/ai-sentiment-worker.handler";
import { aiHandoffFromSentimentHandler } from "@/workers/ai-handoff-from-sentiment.handler";
import { ragIndexerHandler } from "@/workers/rag-indexer.handler";
import { lojaIntegradaOrderHandler } from "@/workers/loja-integrada-order.handler";
import { nuvemshopOrderHandler } from "@/workers/nuvemshop-order.handler";
import { yampiOrderHandler } from "@/workers/yampi-order.handler";
import { lgpdExportHandler } from "@/workers/lgpd-export-worker.handler";
import { lgpdRedactHandler } from "@/workers/lgpd-redact-worker.handler";
import { automationRulesHandler } from "@/lib/automation/engine.handler";
import { followupReactivityHandler } from "@/lib/followup/reactivity.handler";
import { campanhaRespostaHandler } from "@/lib/campanhas/resposta.handler";
import { followupGatilhoEtapaHandler } from "@/lib/followup/gatilho-etapa.handler";
import { followupSaidaDaEtapaHandler } from "@/lib/followup/saida-da-etapa.handler";
import { followupGatilhoLeadHandler } from "@/lib/followup/gatilho-lead.handler";
import { followupGatilhoCasoHandler } from "@/lib/followup/gatilho-caso.handler";
import { followupGatilhoPagamentoHandler } from "@/lib/followup/gatilho-pagamento.handler";
import { casoNaCentralHandler } from "@/lib/escalacao/caso-na-central.handler";
import { retomadaAoDevolverHandler } from "@/lib/escalacao/retomada-ao-devolver.handler";
import { mediaPersistHandler } from "@/workers/media-persist-worker.handler";
import { mediaDeriveHandler } from "@/workers/media-derive-worker.handler";
import { CONSUMIDORES_DOS_CANAIS } from "@/lib/channels/consumidores";
import { webPushInboundHandler } from "@/lib/notifications/push.handler";
import { conversaoDeQualificacaoHandler } from "@/lib/conversoes/qualificacao.handler";
import { conversaoDeEtapaMetaHandler } from "@/lib/conversoes/etapa-meta.handler";
import { conversaoDeNascimentoMetaHandler } from "@/lib/conversoes/nascimento-meta.handler";
import { conversaoDeCliqueMetaHandler } from "@/lib/conversoes/clique-meta.handler";
import { conversaoDeVendaHandler } from "@/lib/conversoes/envio.handler";
import { avisoDeEtapaHandler } from "@/lib/leads/aviso-de-etapa.handler";
import { agenteDaEtapaHandler } from "@/lib/leads/agente-da-etapa.handler";
import { clienteQueVoltaHandler } from "@/lib/leads/cliente-que-volta.handler";
import { avisoAoDonoDaCarteira } from "@/lib/carteira/aviso-ao-dono";
import { comandaDoGanhoHandler } from "@/lib/financeiro/comanda-do-ganho.handler";
import { avisoDeCasoAoSuporteHandler } from "@/lib/escalacao/aviso-ao-suporte.handler";
import { avisoDeHandoffHandler } from "@/lib/escalacao/aviso-de-handoff.handler";
import { avisosDeLoginHandler, avisosDeLoginNoWhatsAppHandler } from "@/lib/auth/avisos-de-login.handler";
import { avisoDePropostaNoWhatsAppHandler } from "@/lib/propostas/aviso-no-whatsapp.handler";
import { avisoDeAgendamentoNoWhatsAppHandler } from "@/lib/agenda/aviso-de-agendamento.handler";
import { cobrancaSinalHandler } from "@/lib/cobranca/sinal.handler";
import { pagamentoAvisaEquipeHandler, pagamentoSinalHandler } from "@/lib/pagamentos/eventos.handler";
import { reenvioDesaceleradoHandler } from "@/lib/messaging/reenvio-desacelerado.handler";
import { registerHandler } from "@/lib/event-log/dispatcher";

let _registered = false;

export function ensureHandlersRegistered(): void {
  if (_registered) return;
  // Follow-up de inbound ANTES do LLM: no Hobby o drain da mensagem
  // estourava no worker de IA e o match_reply nunca lia a resposta.
  registerHandler(followupReactivityHandler);
  // Atribuição de resposta da campanha: logo depois da reatividade e ANTES do
  // LLM, pelo mesmo motivo dela — é escrita curta no banco, sem rede de
  // terceiro, e não pode ficar atrás de um consumidor que pode estourar.
  registerHandler(campanhaRespostaHandler);
  // Mesmo critério: o gatilho do cliente que volta é escrita curta no banco e
  // precisa rodar antes do LLM. Depois da reatividade, para o match_reply dos
  // fluxos já vivos ler a mensagem primeiro.
  registerHandler(followupGatilhoRetornoHandler);
  registerHandler(aiResponseHandler);
  registerHandler(aiSentimentHandler);
  registerHandler(aiHandoffFromSentimentHandler);
  registerHandler(ragIndexerHandler);
  // #5315 — o pedido que o webhook da Loja Integrada recebe vira linha em
  // `orders`. Escrita curta no banco, antes do indexador e de qualquer rede de
  // terceiro.
  registerHandler(lojaIntegradaOrderHandler);
  registerHandler(lgpdExportHandler);
  registerHandler(lgpdRedactHandler);
  registerHandler(automationRulesHandler);
  // A outra metade do mesmo evento: saiu da etapa, o toque que ela armou morre
  // (escrita curta no banco, idempotente pela linha do event_log). A ORDEM IMPORTA:
  // a saída roda ANTES do gatilho porque o índice `idx_followup_enrollments_one_live`
  // admite um único toque vivo por contato. Na ordem inversa, o card que vai de uma
  // etapa com fluxo para outra etapa com fluxo bate no índice ao armar o fluxo novo
  // (o antigo ainda vivo), e logo depois a saída cancela o antigo: o contato fica
  // sem follow-up nenhum. Vigiado em `tests/unit/followup-por-etapa.test.ts`.
  registerHandler(followupSaidaDaEtapaHandler);
  registerHandler(followupGatilhoEtapaHandler);
  // Escrita curta no banco (um item na Central), vizinha do gatilho de etapa
  // que consome o mesmo evento.
  registerHandler(avisoDeEtapaHandler);
  // A15: a etapa escolhe QUEM fala — passa a conversa para o agente da etapa quando o
  // turno que moveu o card já terminou (ver o cabeçalho do handler).
  registerHandler(agenteDaEtapaHandler);
  // A16: o negócio nascido por retomada (`lead.created`) devolve a conversa calada ao automático e
  // passa ao agente da etapa. Opt-in por funil (`settings.retomada.devolver_conversa`).
  registerHandler(clienteQueVoltaHandler);
  // Aviso ao vendedor dono (#2591): escrita curta no banco (uma tarefa com
  // push ao responsável), ao lado do outro consumidor que só escreve, e antes
  // de tudo que sai por rede de terceiro.
  registerHandler(avisoAoDonoDaCarteira);
  registerHandler(followupGatilhoLeadHandler);
  registerHandler(followupGatilhoCasoHandler);
  registerHandler(followupGatilhoPagamentoHandler);
  // O caso aberto na Central, na hora — escrita curta no banco (um item), ao
  // lado do outro consumidor de `ai.case_opened` que só escreve no banco, e
  // longe do aviso ao suporte, que sai por rede de terceiro.
  registerHandler(casoNaCentralHandler);
  // Retomar ao devolver: escrita curta no banco (um job na fila do agente).
  // DEPOIS da reatividade, que consome o MESMO `ai.handoff_resolved` e retoma o
  // follow-up pausado — a decisão cede a vez a ele (uma voz só).
  registerHandler(retomadaAoDevolverHandler);
  // Escrita curta no banco, idempotente pelo vínculo do lead: abre a comanda
  // do negócio ganho (#1477). Antes de todo consumidor que sai por rede de
  // terceiro, pelo mesmo critério dos vizinhos de cima.
  registerHandler(comandaDoGanhoHandler);
  registerHandler(avisosDeLoginHandler);
  registerHandler(followupGatilhoPresencaHandler);
  registerHandler(mediaPersistHandler);
  registerHandler(mediaDeriveHandler);
  // #5435 — o pedido que o webhook da Nuvemshop recebe vira linha em `orders`.
  // Desde a correção do #5435 ele LÊ o pedido na API da loja: sai por rede de
  // terceiro, então anda depois de todos os consumidores que só escrevem no
  // banco (inclusive a exportação de LGPD, que é a que mais precisa ser
  // rápida). O intervalo mínimo por loja está em
  // `lib/nuvemshop/limite-de-requisicoes.ts`.
  registerHandler(nuvemshopOrderHandler);
  registerHandler(yampiOrderHandler);
  // Os consumidores dos canais (ex.: o pino que entrou sem coordenadas).
  for (const consumidor of CONSUMIDORES_DOS_CANAIS) registerHandler(consumidor);
  registerHandler(webPushInboundHandler);
  // A cobrança do revendedor: relê o provedor (rede de terceiro) e só então
  // escreve. Consome um evento só dela, então a posição não atrasa ninguém.
  registerHandler(cobrancaSinalHandler);
  // Pagamentos na conversa: reler a cobrança que o aviso apontou, e contar à equipe o que mudou.
  registerHandler(pagamentoSinalHandler);
  registerHandler(pagamentoAvisaEquipeHandler);
  // Penúltimo, pelo MESMO critério do último: o aviso ao suporte sai por rede de
  // terceiro (o transporte de WhatsApp) e nunca pode atrasar quem escreve no
  // banco — inclusive o `followupGatilhoCasoHandler`, que consome o MESMO evento
  // e cuja falha custa um follow-up perdido. Ele também é o único handler que
  // adia a si mesmo quando o dreno está rodando dentro de uma requisição.
  registerHandler(avisoDeCasoAoSuporteHandler);
  registerHandler(avisoDeHandoffHandler);
  // Mesmo critério do de cima: sai por rede de terceiro, depois de quem só
  // escreve no banco. Consome o MESMO evento que a notificação do navegador.
  registerHandler(avisoDePropostaNoWhatsAppHandler);
  registerHandler(avisosDeLoginNoWhatsAppHandler);
  // Mesmo critério: o aviso de agendamento ao dono sai por rede de terceiro e
  // consome os mesmos `appointment.*` das automações, que escrevem no banco.
  registerHandler(avisoDeAgendamentoNoWhatsAppHandler);
  // A mensagem que o canal mandou desacelerar sai de novo, na mesma linha: rede
  // de terceiro, e consome um evento só dela.
  registerHandler(reenvioDesaceleradoHandler);
  // Por último: reportar a venda ao anúncio é o consumidor mais externo do
  // fechamento — depende de rede de terceiro e não pode atrasar quem escreve
  // no banco. Falha dele nunca segura os handlers acima.
  registerHandler(conversaoDeVendaHandler);
  registerHandler(conversaoDeQualificacaoHandler);
  registerHandler(conversaoDeEtapaMetaHandler);
  registerHandler(conversaoDeNascimentoMetaHandler);
  registerHandler(conversaoDeCliqueMetaHandler);
  _registered = true;
}
