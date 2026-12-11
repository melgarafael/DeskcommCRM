/**
 * A ESTADIA DO HÓSPEDE no ritual de abertura (T8 do plano da hotelaria).
 *
 * Quem escreve para um hotel durante a estadia pergunta "a que horas é o
 * check-out?", "dá para trocar de quarto?" — e o agente, sem saber que a pessoa
 * está hospedada, responde como a um interessado qualquer. Uma frase basta:
 * "Estadia em Hotel Mar, quarto 214, de 20/12 a 23/12 (hospedado)." O detalhe
 * (valor em aberto, outras reservas) fica na ferramenta
 * `crm_hotelaria_reservas_do_hospede`, que o agente chama quando precisa.
 *
 * ─── Instalação sem hotelaria não paga nada ─────────────────────────────────
 *
 * O bloco é montado em TODO turno de TODA instalação. Por isso a primeira
 * consulta é uma só e não toca a tabela do módulo: a tabela existe
 * (`to_regclass`), o módulo está ATIVO na instalação (`modulos_instalados` —
 * suspenso mantém as tabelas, e a capacidade que esconde as ferramentas já o
 * trata como desligado) e a empresa ligou (`settings.hotelaria.ativa` = `true`
 * booleano, a mesma régua de `hotelariaAtivaNaEmpresa`). Qualquer um falso → ''
 * e o prompt fica idêntico ao de antes, byte a byte.
 *
 * ─── Qual reserva ───────────────────────────────────────────────────────────
 *
 * A mesma reserva de referência das variáveis `{{reserva.*}}` da automação
 * (`reservaDeReferencia`, `lib/hotelaria/contexto-do-motor.ts`): a hospedada; senão a
 * finalizada dos últimos 7 dias; senão a próxima confirmada ou pendente. Assim o
 * agente e a mensagem automática falam da mesma estadia.
 *
 * Falha de leitura não cala o atendimento: '' e um aviso no log, como o bloco de
 * origem.
 */
import { reservaDeReferencia } from "@/lib/hotelaria/contexto-do-motor";
import type { StatusCanonico } from "@/lib/hotelaria/contrato";
import { logger } from "@/lib/logger";

import type { Queryable } from "../queue/queue";

/** Teto da busca por contato (o mesmo de `reservaDoContexto`). */
const TETO_DE_RESERVAS_DO_CONTATO = 50;

/** O que vem do PMS e entra no prompt tem teto: nome de hotel e quarto não são texto livre. */
const TETO_DO_NOME = 80;
const TETO_DO_QUARTO = 20;

const COMO_ESTA: Partial<Record<StatusCanonico, string>> = {
  hospedada: "hospedado",
  finalizada: "estadia encerrada",
  confirmada: "reserva confirmada",
  pendente: "reserva pendente de confirmação",
};

/**
 * As duas consultas do bloco, exportadas para o invariante
 * `tests/invariants/hotelaria-estadia-no-turno.test.ts` rodá-las contra o
 * Postgres com o baseline (um erro de SQL aqui não quebra o turno: vira '' e
 * um aviso no log — só o invariante enxerga).
 *
 * `$1` = organização. Uma linha: `instalada` e `ativa`.
 */
export const SQL_DA_PORTA_DA_ESTADIA = `select to_regclass('public.hotelaria_reservas') is not null
          and exists (select 1 from modulos_instalados where modulo = 'hotelaria' and estado = 'ativo')
            as instalada,
          coalesce(settings->'hotelaria'->'ativa' = 'true'::jsonb, false) as ativa
     from organizations
    where id = $1`;

/** `$1` = organização, `$2` = contato. */
export const SQL_DAS_RESERVAS_DO_CONTATO = `select r.id, r.propriedade_id, r.contact_id, r.status,
          to_char(r.chegada, 'YYYY-MM-DD') as chegada,
          to_char(r.saida, 'YYYY-MM-DD') as saida,
          r.quarto,
          to_char(r.checkout_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as checkout_em,
          p.nome as hotel, p.fuso
     from hotelaria_reservas r
     join hotelaria_propriedades p
       on p.organization_id = r.organization_id
      and p.id = r.propriedade_id
    where r.organization_id = $1
      and r.contact_id = $2
      and r.status in ('hospedada', 'finalizada', 'confirmada', 'pendente')
    order by r.chegada desc
    limit ${TETO_DE_RESERVAS_DO_CONTATO}`;

type LinhaDaEstadia = {
  id: string;
  propriedade_id: string;
  contact_id: string | null;
  status: StatusCanonico;
  chegada: string;
  saida: string;
  quarto: string | null;
  checkout_em: string | null;
  hotel: string | null;
  fuso: string | null;
};

/** Uma linha, sem quebra e com teto: dado do PMS não vira instrução nem seção nova. */
function aparar(valor: string | null, teto: number): string {
  const limpo = (valor ?? "").replace(/[\s#]+/g, " ").trim();
  return limpo.length > teto ? `${limpo.slice(0, teto - 1)}…` : limpo;
}

/** `2026-12-20` → `20/12`. */
function diaMes(data: string): string {
  const [, mes, dia] = data.split("-");
  return `${dia}/${mes}`;
}

/** Pura: a frase da estadia, ou '' quando não há o que dizer. */
export function fraseDaEstadia(reserva: LinhaDaEstadia | null): string {
  if (!reserva) return "";
  const situacao = COMO_ESTA[reserva.status];
  if (!situacao) return "";
  const hotel = aparar(reserva.hotel, TETO_DO_NOME) || "hotel";
  const quarto = aparar(reserva.quarto, TETO_DO_QUARTO);
  return [
    `Estadia em ${hotel}`,
    ...(quarto ? [`, quarto ${quarto}`] : []),
    `, de ${diaMes(reserva.chegada)} a ${diaMes(reserva.saida)} (${situacao}).`,
  ].join("");
}

/**
 * I/O: a estadia do contato, em uma frase. `contactId` é o contato (no motor,
 * `leadId` É o `contact_id` — issue #509).
 */
export async function buildEstadiaBlock(
  db: Queryable,
  orgId: string,
  contactId: string,
  agora: Date,
): Promise<string> {
  try {
    const { rows: gate } = await db.query<{ instalada: boolean; ativa: boolean }>(
      SQL_DA_PORTA_DA_ESTADIA,
      [orgId],
    );
    if (gate[0]?.instalada !== true || gate[0]?.ativa !== true) return "";

    const { rows } = await db.query<LinhaDaEstadia>(
      SQL_DAS_RESERVAS_DO_CONTATO,
      [orgId, contactId],
    );
    const fusos = new Map(rows.map((r) => [r.propriedade_id, r.fuso]));
    const referencia = reservaDeReferencia(rows, (id) => fusos.get(id) ?? null, agora);
    return fraseDaEstadia(referencia ? (rows.find((r) => r.id === referencia.id) ?? null) : null);
  } catch (erro) {
    logger.warn("[estadia-do-contato] estadia não lida — o turno segue sem ela", {
      organization_id: orgId,
      contact_id: contactId,
      detail: String(erro).slice(0, 200),
    });
    return "";
  }
}
