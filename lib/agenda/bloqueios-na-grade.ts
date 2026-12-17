/**
 * O QUE TRAVA UM SERVIÇO SEM TRAVAR A PESSOA — a leitura que a grade desenha.
 *
 * ─── Os três, e por que eles não são "o dia de alguém" ──────────────────────
 *
 * `calendar_service_blocks` com `scope_kind='service'` fecha um TIPO (o laser em
 * manutenção); com `scope_kind='resource'` fecha um APARELHO (o laser locado
 * para outro consultório) e deixa o resto do serviço de pé; e uma agenda Google
 * em "Agendas que bloqueiam este serviço" fecha o serviço pelo ocupado dela.
 *
 * Os três são respeitados pelo motor (`fn_calendar_service_check`), que é quem
 * responde à IA e à gravação. Nenhum dos três tem `user_id`: não são o dia de
 * uma pessoa, e é por isso que o "Dias fora da rotina" — que é por pessoa e
 * desenha "Fechado · Ana" — nunca ia mostrá-los.
 *
 * ─── Uma regra só ──────────────────────────────────────────────────────────
 *
 * A leitura é uma chamada só, `fn_agenda_bloqueios_do_servico`, e a parte de
 * terceiro dela sai de `fn_calendar_service_busy_ranges` — a MESMA função que
 * responde `busy` em `fn_calendar_service_google_state` (migration 9704). A
 * tela não recalcula nada: se o motor mudar o que ocupa, esta leitura muda
 * junto, no banco.
 *
 * O recorte de data vai em INSTANTES (o mesmo `de`/`ate` que a grade busca),
 * porque bloqueio e evento externo são instantes — diferente de "Dias fora da
 * rotina", que é minuto de parede no fuso da jornada de cada pessoa.
 */
import { z } from "zod";

/** O vocabulário que a faixa usa para se distinguir do dia fechado da pessoa. */
export const TIPOS_DE_BLOQUEIO = ["servico", "recurso", "agenda"] as const;

export type TipoDeBloqueio = (typeof TIPOS_DE_BLOQUEIO)[number];

export type BloqueioDaGrade = {
  /**
   * Identificador estável para a `key` do React e para o `data-testid`.
   *
   * Bloqueio de serviço/recurso é o `id` da linha. O da agenda externa é
   * DERIVADO (tipo + agenda + instantes): a leitura devolve fatias de ocupação,
   * não um compromisso, e duas fatias com o mesmo começo e fim na mesma agenda
   * são indistinguíveis na tela por definição.
   */
  id: string;
  tipo: TipoDeBloqueio;
  /** O nome do SERVIÇO (`servico`, `agenda`) ou do APARELHO (`recurso`). */
  nome: string;
  /** O nome da agenda externa que fechou o serviço — só no tipo `agenda`. */
  fonte: string | null;
  /** O "motivo" que o operador escreveu ao bloquear. DADO DELE, nunca traduzido. */
  motivo: string | null;
  /** ISO-8601 (UTC) — o começo do bloqueio como ele foi cadastrado. */
  comeca: string;
  /** ISO-8601 (UTC). */
  termina: string;
};

/**
 * A linha como `fn_agenda_bloqueios_do_servico` devolve.
 *
 * `fonte` e `motivo` são `null` na maioria dos casos (bloqueio não tem agenda;
 * agenda externa não tem motivo), e o `null` é explícito no contrato — quem lê
 * não precisa adivinhar se o campo faltou ou se não existe.
 */
export const bloqueioDaGradeSchema = z.object({
  id: z.string().min(1),
  tipo: z.enum(TIPOS_DE_BLOQUEIO),
  nome: z.string().min(1),
  fonte: z.string().nullable().default(null),
  motivo: z.string().nullable().default(null),
  comeca: z.iso.datetime({ offset: true }),
  termina: z.iso.datetime({ offset: true }),
});

export const bloqueiosDaGradeSchema = z.array(bloqueioDaGradeSchema);

/**
 * A resposta crua da RPC → o que a grade desenha.
 *
 * O `parse` é de propósito: a RPC é nossa e o contrato é fechado. Deixar passar
 * um `tipo` desconhecido faria a faixa cair no `else` do desenho e dizer
 * "indisponível" sobre o que ninguém sabe o que é — melhor falhar na rota, onde
 * o erro tem `requestId` e log, do que mentir na tela.
 */
export function bloqueiosDaGrade(bruto: unknown): BloqueioDaGrade[] {
  return bloqueiosDaGradeSchema.parse(bruto ?? []);
}
