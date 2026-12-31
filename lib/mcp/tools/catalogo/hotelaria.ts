/**
 * Capacidades da HOTELARIA — módulo opcional de hotéis, resorts e pousadas (ADR-0002).
 *
 * `modulo: "hotelaria"`: sem o módulo instalado, as duas somem da tela de capacidades, do
 * agente publicado e do cliente MCP externo (`deModuloDesligado`). `capacidade: "hotelaria"`:
 * instalado, a EMPRESA ainda precisa ligar (`settings.hotelaria.ativa`, nasce desligada), e
 * sem isso as duas somem para ela também (`deCapacidadeDesligada`). O handler confere de
 * novo por conta própria (`hotelariaLigada`).
 *
 * ─── Por que `reter`, e não `atender` (desvio do plano, T8) ──────────────────
 *
 * O plano pedia as duas FORA de qualquer pacote, porque `atender` está no teto (31 de 31,
 * medido com `vagasExigidasPeloPacote([], TOOL_CATALOG, "atender")` em 11/12/2026). Mas o
 * gate do catálogo (`tests/unit/catalogo-tools-leigo-friendly.test.ts`) exige ao menos um
 * pacote, e afrouxar o gate não é opção. `vender` é o pacote com que todo agente NASCE
 * (`PACOTE_PADRAO_DO_ONBOARDING`) e cada capacidade nova nele come a folga de todos os
 * outros; `reter` ("Não perder o cliente") tinha 27 e vai a 29, abaixo do teto, e é onde
 * "a reserva do hóspede que volta" e "tem quarto para a próxima vez?" moram melhor do que
 * em escalar, organizar ou evoluir. Continuam selecionáveis uma a uma no modo avançado.
 */
import { declararTools } from "./tipos";

export const TOOLS_HOTELARIA = declararTools([
  {
    name: "crm_hotelaria_reservas_do_hospede",
    category: "read",
    rotulo: "Ver as reservas do hóspede",
    explicacao:
      "Mostra as reservas do hóspede da conversa em cada hotel da rede: datas, quarto, status e valor em aberto, para o assistente responder sobre a estadia sem inventar.",
    oQueToca: "Reservas de hotel",
    risco: "seguro",
    pacotes: ["reter"],
    modulo: "hotelaria",
    capacidade: "hotelaria",
  },
  {
    name: "crm_hotelaria_disponibilidade",
    category: "read",
    rotulo: "Consultar quartos disponíveis no hotel",
    explicacao:
      "Pergunta ao sistema do hotel quais quartos estão livres nas datas pedidas. Quando o hotel não tem essa consulta automática, o assistente avisa que a recepção confirma e passa a conversa para a equipe.",
    oQueToca: "Quartos do hotel",
    risco: "seguro",
    pacotes: ["reter"],
    modulo: "hotelaria",
    capacidade: "hotelaria",
  },
]);
