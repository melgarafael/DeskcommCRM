/**
 * RITMO DO LOTE — quantas inscrições podem COMEÇAR por número, por dia (#5349).
 *
 * Inscrever 92 negócios de uma vez fazia o motor disparar dezenas de primeiras
 * mensagens do MESMO número na mesma janela — o padrão que já rendeu bloqueio de
 * 12 horas. O pacing do canal (`lib/agent-engine/pacing`) controla o envio, mas
 * não espalha o INÍCIO das inscrições: para ele, 92 inscrições vencidas no mesmo
 * instante são 92 mensagens candidatas.
 *
 * A regra aqui é de AGENDA, não de envio: o lote distribui o `next_eval_at` de
 * cada inscrição no dia do número de saída, no máximo `por_dia` por número, com
 * as vagas igualmente espaçadas dentro da janela (`hora_inicio`–`hora_fim`). O
 * horário de parede é o do FUSO do tenant (`relogio-de-parede.ts`), a mesma
 * conversão que a janela de disparo usa — duas cópias dariam duas respostas
 * para "que horas são aí".
 *
 * A inscrição INDIVIDUAL não passa por aqui: ela continua imediata (o POST de
 * um contato nunca chegou a ser o padrão de bloqueio, e adiar o clique de quem
 * está com o cliente na tela seria trocar um defeito por outro).
 */
import { z } from "zod";

import { instantFromWall, wallClock } from "@/lib/agent-engine/pacing/relogio-de-parede";

export const ritmoDoLoteSchema = z
  .strictObject({
    /** Teto de inscrições que COMEÇAM por dia, por número de saída. */
    por_dia: z.number().int().min(1).max(100).default(20),
    /** Primeira vaga do dia, hora de parede no fuso do tenant. */
    hora_inicio: z.number().int().min(0).max(23).default(10),
    /** Fim da janela: a última vaga começa ANTES desta hora. */
    hora_fim: z.number().int().min(1).max(24).default(18),
    /**
     * SEM DEFAULT AQUI (#5411): o fuso que falta no corpo NÃO é o literal de
     * São Paulo — é o `organizations.timezone` da organização ativa. O
     * `default()` escondia essa ausência (todo corpo parseado trazia
     * "America/Sao_Paulo"), e o lote agendava no relógio errado para toda
     * organização fora do horário de Brasília. Quem resolve o padrão é a rota,
     * com `fusoUtilizavel`; aqui o campo é só o que o cliente mandou.
     *
     * A existência do fuso é checada com `fusoValido` na rota, para responder
     * 422 em vez de estourar `RangeError` no `Intl` (500).
     */
    fuso: z.string().min(1).max(64).optional(),
  })
  .refine((r) => r.hora_fim > r.hora_inicio, {
    message: "hora_fim precisa ser maior que hora_inicio",
    path: ["hora_fim"],
  });

/**
 * O ritmo já RESOLVIDO: `fuso` sempre presente. O schema aceita `fuso`
 * ausente (para a rota trocar pelo fuso da organização); quem calcula vaga
 * recebe este tipo, e não `z.infer`, porque agendar sem fuso não faz sentido.
 */
export type RitmoDoLote = {
  por_dia: number;
  hora_inicio: number;
  hora_fim: number;
  fuso: string;
};

/** O exemplo da issue: "até 20 por dia por número, a partir de amanhã às 10h". */
export const RITMO_DO_LOTE_PADRAO: RitmoDoLote = {
  por_dia: 20,
  hora_inicio: 10,
  hora_fim: 18,
  fuso: "America/Sao_Paulo",
};

export interface VagaDoLote {
  /** Instante em que a inscrição pode começar a rodar. */
  next_eval_at: Date;
  /** 1 = amanhã, 2 = depois de amanhã… Contado a partir do dia do pedido. */
  dia: number;
  /** Posição dentro do dia (0-based). */
  vaga: number;
}

/**
 * A vaga `indice` (0-based, só entre as ACEITAS do mesmo número) do lote.
 *
 * O primeiro dia é SEMPRE amanhã: um lote pedido às 10h05 não pode despejar as
 * 20 vagas de hoje na janela que já está aberta — é exatamente a rajada que a
 * issue descreve. `indice` conta inscrições que entraram de fato, então uma
 * recusa (contato já vivo, sem canal) não queima vaga.
 */
export function vagaDoLote(ritmo: RitmoDoLote, agora: Date, indice: number): VagaDoLote {
  const parede = wallClock(agora, ritmo.fuso);
  const dia = Math.floor(indice / ritmo.por_dia) + 1;
  const vaga = indice % ritmo.por_dia;
  const passoMinutos = ((ritmo.hora_fim - ritmo.hora_inicio) * 60) / ritmo.por_dia;
  const abertura = instantFromWall(
    parede.y,
    parede.mo,
    parede.d + dia,
    ritmo.hora_inicio,
    ritmo.fuso,
  );
  return {
    next_eval_at: new Date(abertura.getTime() + Math.round(vaga * passoMinutos) * 60_000),
    dia,
    vaga,
  };
}

/** Quantos dias o lote ocupa num número com `total` aceitas. */
export function diasDoLote(ritmo: RitmoDoLote, total: number): number {
  return Math.ceil(total / ritmo.por_dia);
}
