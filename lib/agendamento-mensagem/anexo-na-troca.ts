/**
 * O ANEXO DO AGENDAMENTO QUANDO A CONVERSA DO ENVIO MUDA (#6065).
 *
 * ─── O defeito que este arquivo conserta ────────────────────────────────────
 *
 * O anexo de uma mensagem agendada é guardado sob a pasta da CONVERSA em que foi
 * enviado (`{org}/{conversa}/out-….pdf`), e o envio recusa caminho que não seja
 * dessa conversa (`invalid_media_path`).
 *
 * Quando o número cai e é lido de novo por QR, a conversa mais recente do
 * contato pode ser OUTRA, na sessão nova. O cron já troca `conversation_id` e
 * `channel_session_id` (#5185), mas o caminho do anexo continuava apontando para
 * a pasta da conversa antiga: o envio recusava, o agendamento virava `falhou`
 * com `invalid_media_path` e, na série, a ocorrência seguinte falhava igual —
 * todo dia, porque nada no caminho era corrigido.
 *
 * ─── O conserto ────────────────────────────────────────────────────────────
 *
 * Antes da troca, o objeto é COPIADO da pasta da conversa antiga para a pasta da
 * conversa nova, com a mesma lógica do encaminhamento do Inbox
 * (`resolverMidiaDoEncaminhamento`): a régua de posse do caminho é a do envio, e
 * o nome do objeto é o da origem — copiar de novo reaproveita o arquivo em vez
 * de encher a cota. O original fica onde está, para as mensagens anteriores, e o
 * cron grava o caminho novo junto com a conversa: é isso que faz a próxima
 * ocorrência da série sair sem passar por aqui outra vez.
 *
 * `indisponivel` é o Storage que não copiou (fora do ar, objeto ausente): quem
 * chama decide entre tentar de novo e registrar a falha — a cópia é idempotente,
 * então repetir não duplica nada.
 */
import {
  resolverMidiaDoEncaminhamento,
  type CopiarObjeto,
  type MidiaDaOrigem,
} from "@/lib/inbox/midia-do-encaminhamento";
import { isMediaPathOwnedBy } from "@/lib/messaging/media/upload-validation";

/** O que o agendamento precisa informar para o anexo trocar de conversa. */
export interface AnexoDoAgendamento {
  organization_id: string;
  media_storage_path?: string | null;
  media_mime?: string | null;
}

export type AnexoNaConversa =
  /** Agendamento de texto: não há anexo para levar. */
  | { tipo: "sem_anexo" }
  /** O anexo já está na pasta da conversa de destino; nada a copiar. */
  | { tipo: "na_conversa"; media_storage_path: string }
  /** Cópia feita: este é o caminho a gravar no agendamento. */
  | { tipo: "copiado"; media_storage_path: string }
  /** Storage não copiou: tente de novo (a cópia é idempotente) ou registre a falha. */
  | { tipo: "indisponivel" };

/**
 * Janela em que a cópia do anexo pode ser retentada depois do horário previsto.
 *
 * Curta de propósito: um Storage fora do ar costuma voltar em minutos, e a
 * linha continua `agendada` (não vira falha) enquanto a janela está aberta.
 * Passada a janela, a ocorrência é registrada como `falhou` com
 * `anexo_indisponivel` — a série segue para a próxima data, em vez de ficar
 * presa para sempre numa linha que nunca sai. Objeto apagado do Storage é o
 * caso em que a retentativa não tem o que consertar.
 */
export const JANELA_DO_ANEXO_MS = 30 * 60 * 1000;

/** Ainda vale tentar copiar o anexo para esta ocorrência? Função pura. */
export function dentroDaJanelaDoAnexo(scheduledAt: string, agora: Date): boolean {
  const previsto = Date.parse(scheduledAt);
  if (Number.isNaN(previsto)) return false;
  return agora.getTime() - previsto <= JANELA_DO_ANEXO_MS;
}

/**
 * Prepara o anexo para sair na conversa escolhida pelo cron.
 *
 * A cópia é a mesma do encaminhamento: service role, pasta de destino de outra
 * conversa, nome do objeto preservado e "já existe" contado como sucesso.
 */
export async function prepararAnexoParaConversa(
  ag: AnexoDoAgendamento,
  conversaDestino: string,
  copiar?: CopiarObjeto,
): Promise<AnexoNaConversa> {
  if (!ag.media_storage_path) return { tipo: "sem_anexo" };

  // Já está na conversa de destino (o caso de sempre): copiar para a mesma pasta
  // não é necessário e o Storage recusaria origem igual ao destino.
  if (isMediaPathOwnedBy(ag.media_storage_path, ag.organization_id, conversaDestino)) {
    return { tipo: "na_conversa", media_storage_path: ag.media_storage_path };
  }

  // A origem é a pasta do PRÓPRIO caminho, não a conversa atual da linha: a
  // versão anterior a este conserto já trocou a conversa e deixou o anexo para
  // trás (conversa = B, arquivo em A). A régua de posse abaixo continua presa à
  // organização, então isto não cruza tenant.
  const origem: MidiaDaOrigem = {
    organization_id: ag.organization_id,
    conversation_id: ag.media_storage_path.split("/")[1] ?? "",
    media_url: null,
    media_storage_path: ag.media_storage_path,
    media_mime: ag.media_mime ?? null,
  };
  // Caminho fora da pasta desta organização/conversa (ou Storage que não copiou)
  // chega aqui como recusa: o envio recusaria de qualquer forma.
  const midia = await resolverMidiaDoEncaminhamento(origem, conversaDestino, copiar);
  if (midia.tipo !== "copia") return { tipo: "indisponivel" };
  return { tipo: "copiado", media_storage_path: midia.media_storage_path };
}
