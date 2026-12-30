/**
 * #6156 — MÍDIA QUE CHEGOU SEM ARQUIVO: QUAL AVISO O BALÃO MOSTRA.
 *
 * O canal diz que a mensagem é áudio, foto, vídeo, documento ou figurinha, mas a
 * linha não trouxe nem `media_url` nem `media_storage_path`. Até aqui a bolha
 * caía no caso "sem player e sem expiração" e desenhava só a hora — quem atende
 * não sabia se era erro, se ainda estava carregando ou se o cliente mandou algo
 * vazio.
 *
 * Um texto só não serve, porque o motivo muda e o operador age diferente em cada
 * um (medido no histórico importado, `lib/channels/historico/mapear.ts`):
 *
 *   - `pendente` / `solicitada` — o arquivo ainda VAI chegar (`rodada.ts` tenta
 *     baixar até 3 vezes e depois troca o estado; `solicitada` é a página refeita
 *     esperando o worker). Dizer "o arquivo não está no CRM" seria mentira nesse
 *     intervalo: o certo é dizer que ele está vindo.
 *   - `fora_do_escopo` — a importação de histórico NÃO traz vídeo, documento nem
 *     figurinha. O arquivo existe no celular de quem mandou, e é lá que se vê.
 *   - `indisponivel` (o canal recusou ou as tentativas acabaram) e `failed` do
 *     worker (a mesma régua do MCP, `lib/mcp/tools/conversations.ts`) — o arquivo
 *     não vem mais.
 *   - sem marcador nenhum (mensagem ao vivo cujo arquivo a plataforma não
 *     entregou) — o mesmo caso do anterior: não está aqui.
 *
 *   - `sem_link` (#7364): a rede social mandou o anexo sem o link dele. O aviso é
 *     o genérico, porque a conversa não é do WhatsApp.
 *
 * `expired` NÃO entra: a retenção tem o aviso próprio, com os dias configurados
 * (migration 0557), e é o `MessageBubble` que o desenha. As duas réguas são
 * exclusivas — este módulo devolve `null` para a expirada, e quem chama não
 * precisa saber disso.
 *
 * O TEXTO não mora aqui de propósito: módulo puro devolve o ESTADO, e a tela
 * escolhe a frase com `t()` literal em cada ramo. `t(variável)` é proibido pela
 * catraca de chave de runtime (`tests/unit/i18n-espanhol-cobre-a-tela.test.ts`,
 * `CHAVE_DE_RUNTIME_CONGELADA` só encolhe), e uma tabela de textos aqui viraria
 * exatamente esse sítio.
 */
import type { Message } from "@/lib/types/messaging";

/** Os tipos que são ARQUIVO — os únicos em que "sem mídia" é um vão a explicar. */
const TIPOS_DE_ARQUIVO: ReadonlySet<string> = new Set([
  "audio",
  "image",
  "video",
  "document",
  "sticker",
]);

/** O mínimo que a régua precisa — o mesmo formato que o MCP já lê. */
type MensagemComMidia = Pick<Message, "type" | "media_url" | "media_storage_path" | "metadata">;

/**
 * O que dizer no lugar do player.
 *
 * - `trazendo`: o arquivo está a caminho (importação ainda tentando / worker já
 *   solicitou). Prometer "não está no CRM" aqui faria o operador pedir de novo ao
 *   cliente um arquivo que chega sozinho.
 * - `fora_do_crm`: existe, mas fora daqui — a importação não traz esse tipo.
 * - `sem_arquivo`: o arquivo não vem mais (canal recusou, tentativas esgotadas,
 *   falha definitiva do worker, ou nenhum marcador e nenhum arquivo).
 * - `sem_link`: Instagram ou Facebook mandou o anexo sem link.
 */
export type EstadoDaMidiaAusente = "trazendo" | "fora_do_crm" | "sem_arquivo" | "sem_link";

/** Há um tipo de arquivo anunciado, sem arquivo e sem a marca da retenção. */
export function midiaSemArquivo(m: MensagemComMidia): boolean {
  if (!TIPOS_DE_ARQUIVO.has(m.type)) return false;
  if (m.media_url || m.media_storage_path) return false;
  // A expiração tem régua e texto próprios (`media_status === "expired"`).
  return m.metadata?.media_status !== "expired";
}

export function estadoDaMidiaAusente(m: MensagemComMidia): EstadoDaMidiaAusente | null {
  if (!midiaSemArquivo(m)) return null;
  switch (m.metadata?.media_status) {
    case "pendente":
    case "solicitada":
      return "trazendo";
    case "fora_do_escopo":
      return "fora_do_crm";
    case "sem_link":
      return "sem_link";
    case "indisponivel":
    case "failed":
      return "sem_arquivo";
    default:
      // Sem marcador (mensagem ao vivo) ou marcador que este módulo não conhece:
      // o arquivo não está aqui. Errar para "não está" é mais honesto do que
      // prometer que vem.
      return "sem_arquivo";
  }
}
