import { z } from "zod";
import {
  RECORRENCIAS,
  motivoRegraInvalida,
  primeiraOcorrencia,
  proximaOcorrenciaDepois,
  type RegraDeRecorrencia,
} from "@/lib/agendamento-mensagem/recorrencia";
import { fusoValido } from "@/lib/tempo/fusos";

/**
 * Edição de uma mensagem agendada: o texto (ou só o anexo), a série (recorrência,
 * início, término opcional) e o que fazer se o número estiver fora do ar. Contato
 * e número NÃO vêm do corpo: saem da conversa, lida pela sessão.
 *
 * The client sends wall time (`inicio_local`, `YYYY-MM-DDTHH:mm`) with its IANA
 * time zone (`tz`). The server calculates the resulting instant.
 */
// The 16-character wall time carries no zone suffix. The separate tz field supplies it.
const dataLocal = z.iso.datetime({ local: true, precision: -1, error: "data_local_invalida" })
  .length(16, "data_local_invalida");

/**
 * O ANEXO (#5980), no vocabulário de `messages`: o caminho do arquivo no bucket
 * `whatsapp-media` e o descritor que a rota de upload da conversa devolve.
 *
 * Nada de coluna `type`: o tipo da mensagem sai de `kindFromMime(media_mime)` na
 * hora do envio — a MESMA função que o upload usa para classificar os bytes.
 * Uma coluna que espelha a função diverge dela na primeira allowlist nova.
 */
const anexo = {
  media_storage_path: z.string().trim().min(1).max(500).optional().nullable(),
  media_filename: z.string().trim().min(1).max(200).optional().nullable(),
  media_mime: z.string().trim().min(1).max(120).optional().nullable(),
  media_size_bytes: z.number().int().positive().optional().nullable(),
};

const camposDoAgendamento = z
  .object({
    title: z.string().trim().max(120).optional().nullable(),
    /**
     * Legenda: com anexo, o texto pode vir vazio (o WhatsApp manda a mídia sem
     * legenda). Sem anexo, continua obrigatório — é a regra "o agendamento tem
     * CONTEÚDO", conferida no `.refine` abaixo e também pelo check da tabela.
     */
    body: z.string().trim().max(4096).default(""),
    ...anexo,
    recorrencia: z.enum(RECORRENCIAS).default("nenhuma"),
    intervalo_dias: z.number().int().min(1).max(365).optional().nullable(),
    inicio_local: dataLocal,
    termino_local: dataLocal.optional().nullable(),
    tz: z.string().min(1).max(64).refine(fusoValido, "fuso_invalido"),
    se_desconectado: z.enum(["esperar", "cancelar"]).default("esperar"),
  })
  .strict();

/** O que o agendamento leva: texto ou anexo. Vazio é o único corpo recusado. */
function temConteudo(v: { body?: string; media_storage_path?: string | null }): boolean {
  return Boolean(v.body && v.body.trim()) || Boolean(v.media_storage_path);
}

export const editarAgendamentoSchema = camposDoAgendamento.refine(temConteudo, {
  message: "mensagem_vazia",
  path: ["body"],
});

/** Criação: a edição mais a conversa onde o atendente agendou. */
export const criarAgendamentoSchema = camposDoAgendamento.extend({ conversation_id: z.uuid() }).strict().refine(temConteudo, {
  message: "mensagem_vazia",
  path: ["body"],
});

/** A regra de recorrência a partir do corpo validado. */
export function regraDoCorpo(v: {
  recorrencia: RegraDeRecorrencia["recorrencia"];
  intervalo_dias?: number | null;
  inicio_local: string;
  termino_local?: string | null;
  tz: string;
}): RegraDeRecorrencia {
  return {
    recorrencia: v.recorrencia,
    intervalo_dias: v.intervalo_dias ?? null,
    inicio: v.inicio_local,
    termino: v.termino_local ?? null,
    tz: v.tz,
  };
}

/** Instante da primeira ocorrência, em ISO UTC: é o `scheduled_at` da linha. */
export function primeiraOcorrenciaIso(regra: RegraDeRecorrencia): string {
  return primeiraOcorrencia(regra).toISOString();
}

/** O horário precisa estar no futuro: agendar para o passado seria enviar agora sem ninguém pedir. */
export function horarioNoFuturo(scheduledAt: string, agora: Date = new Date()): boolean {
  return new Date(scheduledAt).getTime() > agora.getTime();
}

/**
 * `scheduled_at` de uma EDIÇÃO. Envio único: o horário escolhido, que precisa estar
 * no futuro. Série: a próxima ocorrência depois de agora. Uma série que já começou
 * tem o início no passado, e recalcular a partir dele recusaria editar até o texto.
 */
export function proximoScheduledAtDaEdicao(
  regra: RegraDeRecorrencia,
  agora: Date = new Date(),
): { ok: true; scheduledAt: string } | { ok: false; motivo: "horario_no_passado" | "serie_sem_proxima_ocorrencia" } {
  if (regra.recorrencia === "nenhuma") {
    const scheduledAt = primeiraOcorrenciaIso(regra);
    return horarioNoFuturo(scheduledAt, agora) ? { ok: true, scheduledAt } : { ok: false, motivo: "horario_no_passado" };
  }
  const proxima = proximaOcorrenciaDepois(regra, agora);
  return proxima ? { ok: true, scheduledAt: proxima.toISOString() } : { ok: false, motivo: "serie_sem_proxima_ocorrencia" };
}

export { motivoRegraInvalida };
