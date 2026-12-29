/**
 * PAGAMENTOS NA CONVERSA — a empresa cobrando o cliente dela (ADR-0009): Receber
 * pagamentos, o diálogo Cobrar, o cartão na conversa, Pagamentos de clientes, as
 * recusas das rotas e os avisos da Central. Módulo próprio, como `recados.ts`.
 *
 * "Cobrança" aqui é sempre a do CLIENTE FINAL. A do dono da instalação (Plano e
 * cobrança) tem os textos dela no dicionário principal.
 */
export const TEXTOS_PAGAMENTOS = {
  "Pagamento de um cliente": { es: "Pago de un cliente", en: "Customer payment" },
  "A conta de recebimento da empresa precisa de atenção": {
    es: "La cuenta de cobro de la empresa necesita atención",
    en: "The company's receiving account needs attention",
  },
  "Abrir a cobrança": { es: "Abrir el cobro", en: "Open the charge" },
  "Abra a cobrança, confira o que o cliente pagou e decida o que fazer.": {
    es: "Abre el cobro, revisa lo que pagó el cliente y decide qué hacer.",
    en: "Open the charge, check what the customer paid and decide what to do.",
  },
  "Abra Receber pagamentos e confira a conta conectada. Só quem administra a empresa vê essa tela.": {
    es: "Abre Recibir pagos y revisa la cuenta conectada. Solo quien administra la empresa ve esa pantalla.",
    en: "Open Receive payments and check the connected account. Only company admins see this screen.",
  },
  "Abrir Receber pagamentos": { es: "Abrir Recibir pagos", en: "Open Receive payments" },
} as const;
