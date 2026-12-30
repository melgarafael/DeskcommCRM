/**
 * Capacidade de PAGAMENTOS NA CONVERSA (ADR-0009, módulo `link_de_pagamento`).
 *
 * Risco crítico: não entra por pacote. O administrador a liga agente a agente,
 * em Receber pagamentos ou na tela do agente.
 */
import { declararTools } from "./tipos";

export const TOOLS_PAGAMENTOS = declararTools([
  {
    name: "crm_solicitar_pagamento",
    category: "write",
    rotulo: "Cobrar o cliente na conversa",
    explicacao:
      "Cria a cobrança do que tem preço cadastrado, ou do total da proposta aceita, e o sistema envia o link e o código Pix nesta conversa. Valor combinado na hora vira sugestão para a equipe confirmar.",
    oQueToca: "Pagamentos de clientes",
    risco: "critico",
    pacotes: ["vender"],
    modulo: "link_de_pagamento",
    capacidade: "recebimento_conectado",
    apenasNoTurno: true,
  },
]);
