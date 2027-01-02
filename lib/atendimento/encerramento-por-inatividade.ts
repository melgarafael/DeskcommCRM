/**
 * ENCERRAR POR INATIVIDADE — `settings.encerramento_por_inatividade`.
 *
 * O cliente parou de responder e ninguém da equipe está com a conversa: passado
 * o prazo da empresa, o atendimento é encerrado. Quem varre e encerra é
 * `app/api/v1/cron/encerrar-inatividade`; aqui ficam a configuração e a regra.
 *
 * ─── Desligado de fábrica, e só dali em diante ──────────────────────────────
 *
 * Só o `true` explícito liga. `ligado_em` é carimbado pelo SERVIDOR quando a
 * opção passa de desligada para ligada, e conversa parada desde antes disso fica
 * de fora: ligar a opção não pode encerrar de uma vez a fila antiga inteira (e
 * mandar uma pesquisa de satisfação para cada pessoa dela).
 *
 * ─── A última fala tem de ser NOSSA, e ter saído ────────────────────────────
 *
 * Cliente à espera de resposta não está inativo: quem parou fomos nós. Mensagem
 * que falhou ou ainda está na fila também não conta como resposta.
 */
import { z } from "zod";

/** A chave do bloco dentro de `organizations.settings`. */
export const CHAVE_DA_INATIVIDADE = "encerramento_por_inatividade";
/** O piso é a cadência do cron: abaixo dela o prazo escrito na tela seria mentira. */
export const MINUTOS_MINIMOS = 5;
export const MINUTOS_MAXIMOS = 7 * 24 * 60;
export const MINUTOS_SUGERIDOS = 30;

const minutos = z.number().int().min(MINUTOS_MINIMOS).max(MINUTOS_MAXIMOS);

/** O que a tela manda. `ligado_em` não entra: é do servidor. */
export const inatividadeEntradaSchema = z.strictObject({ ativo: z.boolean(), minutos });
export type InatividadeEntrada = z.infer<typeof inatividadeEntradaSchema>;

const gravadoSchema = z.object({
  ativo: z.boolean(),
  minutos,
  ligado_em: z.string().datetime({ offset: true }).nullable(),
});
export type EncerramentoPorInatividade = z.infer<typeof gravadoSchema>;

/** A opção gravada, ou `null` (ausente ou inválida = desligada). Não lança. */
export function encerramentoPorInatividade(settings: unknown): EncerramentoPorInatividade | null {
  const bloco =
    settings !== null && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>)[CHAVE_DA_INATIVIDADE]
      : undefined;
  const lido = gravadoSchema.safeParse(bloco);
  return lido.success ? lido.data : null;
}

/** O bloco a gravar. Mudar só o prazo de uma opção já ligada preserva `ligado_em`. */
export function proximaConfiguracao(
  anterior: EncerramentoPorInatividade | null,
  entrada: InatividadeEntrada,
  agora: Date,
): EncerramentoPorInatividade {
  if (!entrada.ativo) return { ...entrada, ligado_em: null };
  const jaLigada = anterior?.ativo === true ? anterior.ligado_em : null;
  return { ...entrada, ligado_em: jaLigada ?? agora.toISOString() };
}

export interface UltimaMensagem {
  direction: string;
  status: string | null;
  sent_at: string;
}

const SAIU: ReadonlySet<string> = new Set(["sent", "delivered", "read"]);

/** O cliente está em silêncio desde uma resposta nossa que saiu, e o prazo venceu? */
export function clienteInativo(
  ultima: UltimaMensagem | null,
  config: EncerramentoPorInatividade,
  agora: Date,
): boolean {
  if (!config.ativo || !config.ligado_em || !ultima) return false;
  if (ultima.direction !== "outbound" || !SAIU.has(ultima.status ?? "")) return false;
  const desde = Date.parse(ultima.sent_at);
  return desde >= Date.parse(config.ligado_em) && agora.getTime() - desde >= config.minutos * 60_000;
}
