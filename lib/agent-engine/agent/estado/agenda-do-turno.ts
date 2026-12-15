/**
 * Recorte 6 do #636 — o que o turno sabe da agenda.
 *
 * Eram sete variáveis soltas em `executarTurnoDoAgente`, escritas pelo embrulho das
 * ferramentas de agenda e lidas no envio. Aqui só mudaram de casa: quem avisa, quem
 * pergunta e em que instante continua decidido no turno.
 *
 * UM OBJETO POR TURNO, PASSADO POR REFERÊNCIA, e quem pergunta recebe uma FOTO. As
 * ferramentas do modelo rodam ao mesmo tempo que o envio quando saem no mesmo passo:
 * guardar a resposta de `paraOEnvio()` congela o que o turno sabia naquela hora.
 *
 * A ferramenta avisa DUAS vezes, e as duas contam: `chamou()` antes de rodar, `colher()`
 * quando volta. Juntar as duas no fim barraria o "vou verificar os horários" de quem já
 * está verificando.
 */
import type pg from 'pg';

import { colherDaFerramenta, type HorariosDaAgenda } from '../../guardrails/horario-da-agenda';
import type { Logger } from '../../obs/logger';

export interface AgendaDoTurno {
  /** Uma ferramenta de agenda COMEÇOU a rodar neste turno. Vale mesmo que ela falhe. */
  chamou(): void;
  /** Arma o `agendaStallGate` (before-send.ts). */
  foiChamada(): boolean;
  /**
   * O que a ferramenta devolveu, de QUALQUER tool de agenda: a conjunta com o horário
   * ocupado devolve `horarios[]` e manda oferecer um deles. Sem exceção — embalagem
   * inesperada colhe nada.
   */
  colher(resultado: unknown): void;
  /** A leitura dos compromissos do contato terminou, com ou sem sucesso. Nunca rejeita. */
  readonly compromissosLidos: Promise<void>;
  /**
   * Arma o `horarioDaAgendaGate`: não basta a tool ter RODADO, o texto precisa citar o que
   * ela DEVOLVEU. Esperar `compromissosLidos` antes é de quem chama: sem isso, lembrar a
   * consulta que o contato já tem vira veto falso.
   */
  paraOEnvio(): HorariosDaAgenda;
  /** O envio foi vetado com este código. Só os dois vetos de horário escalam o ensino. */
  contarVeto(codigo: string): void;
}

export function criarAgendaDoTurno(args: {
  pool: pg.Pool;
  tenantId: string;
  /** Vazio na prévia sem contato: não há compromisso a ler. */
  leadId: string;
  /** O agente tem ferramenta de agenda. Falso = a trava de horário não cobra nada. */
  ativo: boolean;
  log: Logger;
}): AgendaDoTurno {
  const livres = new Set<string>();
  const marcados = new Set<string>();
  let chamada = false;
  let marcou = false;
  let fuso: string | null = null;
  let vetos = 0;
  // Compromissos que o contato JÁ tem: lembrar a consulta dele não é horário inventado.
  // Uma leitura por turno, iniciada já; falha de leitura = lista vazia (o gate fica mais
  // rígido, nunca mais frouxo).
  let doContato: string[] = [];
  const compromissosLidos: Promise<void> = args.leadId
    ? args.pool
        .query<{ starts_at: Date; time_zone: string | null }>(
          `select starts_at, time_zone from public.calendar_appointments
            where organization_id = $1 and contact_id = $2 and status <> 'cancelled'
              and starts_at > now() - interval '1 day'
            order by starts_at limit 50`,
          [args.tenantId, args.leadId],
        )
        .then((r) => {
          doContato = r.rows.map((x) => new Date(x.starts_at).toISOString());
          // O fuso que uma ferramenta já tenha dito vale mais que o do compromisso.
          fuso ??= r.rows.find((x) => x.time_zone)?.time_zone ?? null;
        })
        .catch((err: unknown) => {
          args.log.warn('compromissos do contato não lidos (gate de horário fica mais rígido)', {
            error: err instanceof Error ? err.message : String(err),
          });
        })
    : Promise.resolve();

  return {
    chamou: () => {
      chamada = true;
    },
    foiChamada: () => chamada,
    colher: (resultado) => {
      const colheita = colherDaFerramenta(resultado);
      if (colheita.fuso !== null) fuso = colheita.fuso;
      for (const i of colheita.livres) livres.add(i);
      if (colheita.marcou) marcou = true;
      for (const i of colheita.marcados) marcados.add(i);
    },
    compromissosLidos,
    paraOEnvio: () => ({
      ativo: args.ativo,
      fuso: fuso ?? 'America/Sao_Paulo',
      livres: [...livres],
      doContato: [...doContato, ...marcados],
      marcouNesteTurno: marcou,
      vetosAnteriores: vetos,
    }),
    contarVeto: (codigo) => {
      if (codigo === 'horario_sem_fonte' || codigo === 'agenda_confirmou_sem_marcar') vetos += 1;
    },
  };
}
