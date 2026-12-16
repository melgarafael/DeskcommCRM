export const MAX_RETRY_COUNT = 3;

export const RETRY_DELAYS_MS = [
  5 * 60 * 1000,
  15 * 60 * 1000,
  60 * 60 * 1000,
] as const;

export const WHATSAPP_WINDOW_START_HOUR = 8;
export const WHATSAPP_WINDOW_END_HOUR = 20;

export const WORKER_INTERVAL_MS = 5 * 60 * 1000;

export const BATCH_SIZE = 50;

export const LABELS: Record<string, string> = {
  email: "E-mail",
  phone_call: "Ligacao",
  whatsapp: "WhatsApp",
  linkedin_connection: "Conexao LinkedIn",
  linkedin_message: "Mensagem LinkedIn",
  instagram: "Instagram",
  social_point: "Social Point",
  research: "Pesquisa",
};
