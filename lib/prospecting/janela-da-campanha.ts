/**
 * A JANELA DA CAMPANHA DE PROSPECÇÃO (#4830, saída 1).
 *
 * O PROBLEMA: a janela de disparo de hoje é do NÚMERO (`channel_knobs`: dias
 * próprios da prospecção + horas de disparo). Quem usa um número só para dois
 * nichos — um de manhã, outro à tarde — pausa e retoma a mão a cada troca.
 *
 * A RÉGUA NOVA: a campanha ganha, OPCIONALMENTE, "rodar só em tais dias entre X
 * e Y horas", no fuso da ORGANIZAÇÃO (`organizations.timezone`). Vazia = o
 * comportamento de hoje, byte por byte.
 *
 * AS DUAS JANELAS SE CRUZAM, NÃO SE SUBSTITUEM. A do número é a régua
 * anti-banimento (aquecimento, teto, cadência do número); a da campanha é a
 * régua do DIA DE TRABALHO de quem opera. Uma campanha só dispara onde as duas
 * estão abertas: `sendNextCandidate` consulta a do número como sempre e, logo
 * depois, esta — fora dela, a fila ESPERA (`next_send_at`), sem tentar, sem
 * queimar quota e sem marcar candidato.
 *
 * A TRAVA DE UMA CAMPANHA POR NÚMERO CONTINUA VALENDO (#3896/#3102, saída 2 da
 * issue é decisão de produto e não entra aqui). Por isso a pausa e a retomada
 * automáticas passam pelo MESMO caminho que a tela usa: `status='paused'` e
 * `assertCanalLivre` na volta. Quando a janela de uma campanha abre com OUTRA
 * `running` no mesmo número, a trava decide — e a espera é NOMEADA na coluna
 * `error` da campanha ("a janela abriu, mas o número está com outra campanha em
 * andamento; volta sozinha quando o número ficar livre"), nunca silenciosa.
 *
 * `pausada_pela_janela` é o que separa a pausa AUTOMÁTICA da pausa de quem
 * opera: só a automática volta sozinha. Pausa manual, arquivamento e início
 * limpam a marca. INVARIANTE (é dela que as consultas daqui vivem sem repetir
 * `status='paused'`): a marca só é verdadeira enquanto a campanha está pausada —
 * quem a grava é o UPDATE da pausa (que exige `running`) e quem a limpa é todo
 * caminho que devolve a campanha a `running`.
 */
import type pg from "pg";
import { z } from "zod";

import { instantFromWall, wallClock } from "@/lib/agent-engine/pacing/relogio-de-parede";
import { fusoUtilizavel } from "@/lib/tempo/fusos";
import { assertCanalLivre, canalDaCampanha } from "./canal-da-campanha";
import { ProspectingError } from "./provider";

/** Dia da semana na convenção JS (`getDay`): 0=domingo … 6=sábado. */
const DIA_POR_NOME: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/**
 * A janela da campanha: dias (0..6), hora de início e hora de fim.
 *
 * `inicio < fim` e dias não vazios, conferidos AQUI porque as duas pontas
 * precisam da mesma régua: o `start`/`adjust` (servidor) e o formulário da
 * tela. Dia vazio significaria "nunca dispara" — pausa permanente disfarçada
 * de configuração —, e uma janela que atravessa a meia-noite teria duas
 * leituras possíveis ("hoje 22h-02h" ou "ontem 22h-02h"); quem precisa de duas
 * faixas usa duas campanhas, que é o caso de uso da issue.
 */
export const janelaDaCampanhaSchema = z
  .object({
    dias: z
      .array(z.number().int().min(0).max(6))
      .min(1)
      .max(7)
      .transform((dias) => [...new Set(dias)].sort((a, b) => a - b)),
    inicio: z.number().int().min(0).max(23),
    fim: z.number().int().min(1).max(24),
    /**
     * Horário PRÓPRIO por dia (#5716): `{"6":{"inicio":8,"fim":14}}`. Dia
     * ausente = `inicio`/`fim` — o formato antigo vale igual, sem migração de
     * `config`. `.strict()` no objeto de horas impede campo de enfeite.
     */
    horario_por_dia: z
      .partialRecord(
        z.enum(["0", "1", "2", "3", "4", "5", "6"]),
        z
          .object({
            inicio: z.number().int().min(0).max(23),
            fim: z.number().int().min(1).max(24),
          })
          .strict()
          .refine((h) => h.inicio < h.fim, {
            message: "O horário do dia precisa começar antes de terminar (ex.: 8h às 14h).",
          }),
      )
      .optional(),
  })
  .strict()
  .superRefine((janela, ctx) => {
    if (janela.inicio >= janela.fim)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A janela da campanha precisa começar antes de terminar (ex.: 7h às 12h).",
      });
  });

export type JanelaDaCampanha = z.infer<typeof janelaDaCampanhaSchema>;

/**
 * A janela gravada na campanha, ou `null` quando ela não tem (ou tem uma
 * inválida). Inválida NÃO derruba nada: a régua que decide é a do número, e
 * uma configuração que ninguém consegue ler não pode calar a campanha.
 */
export function janelaDa(config: unknown): JanelaDaCampanha | null {
  const bruta = (config as { janela?: unknown } | null)?.janela;
  if (bruta == null) return null;
  const lida = janelaDaCampanhaSchema.safeParse(bruta);
  return lida.success ? lida.data : null;
}

/**
 * O par de horas que vale para o dia `dia` (0..6): o horário próprio, se houver,
 * senão `inicio`/`fim` — que é o formato antigo e continua valendo igual.
 *
 * Semana NÃO entra aqui: quem lê `dias` é o chamador. É esta separação que deixa
 * a regra de sobreposição (#4830, saída 2) e a do disparo usarem a MESMA conta
 * de horas.
 */
function horasDaJanelaNoDia(
  janela: JanelaDaCampanha,
  dia: number,
): { inicio: number; fim: number } {
  // O schema tipa as chaves como "0".."6"; a leitura é pelo mapa textual (JSON
  // não tem chave numérica).
  const mapa = janela.horario_por_dia as Record<string, { inicio: number; fim: number }> | undefined;
  return mapa?.[String(dia)] ?? { inicio: janela.inicio, fim: janela.fim };
}

/** O par de horas de um dia da SEMANA (`wallClock().weekday`, ex. "Mon"). */
function horasDoDiaDaCampanha(
  janela: JanelaDaCampanha,
  weekday: string,
): { inicio: number; fim: number } {
  const dia = DIA_POR_NOME[weekday];
  return dia === undefined
    ? { inicio: janela.inicio, fim: janela.fim }
    : horasDaJanelaNoDia(janela, dia);
}

/** A campanha pode disparar AGORA pela janela dela? Sem janela = sempre. */
export function janelaDaCampanhaAberta(
  now: Date,
  janela: JanelaDaCampanha,
  timezone: string,
): boolean {
  const w = wallClock(now, timezone);
  if (!janela.dias.includes(DIA_POR_NOME[w.weekday] ?? -1)) return false;
  const horas = horasDoDiaDaCampanha(janela, w.weekday);
  return w.h >= horas.inicio && w.h < horas.fim;
}

/** Próxima abertura da janela ESTRITAMENTE depois de `now`, no fuso dado. */
export function proximaAberturaDaJanelaDaCampanha(
  now: Date,
  janela: JanelaDaCampanha,
  timezone: string,
): Date {
  const w = wallClock(now, timezone);
  // 8 dias cobrem qualquer combinação de dias (o pior caso é hoje + 7).
  for (let add = 0; add <= 7; add += 1) {
    // O dia é descoberto ao MEIO-DIA de parede: a hora de início do dia
    // candidato (#5716) só é conhecida depois de saber que dia é, e a
    // meia-noite local não existe em fuso que pula a hora zero (DST).
    const meioDia = instantFromWall(w.y, w.mo, w.d + add, 12, timezone);
    const dia = wallClock(meioDia, timezone).weekday;
    if (!janela.dias.includes(DIA_POR_NOME[dia] ?? -1)) continue;
    const horas = horasDoDiaDaCampanha(janela, dia);
    const candidate = instantFromWall(w.y, w.mo, w.d + add, horas.inicio, timezone);
    if (candidate.getTime() <= now.getTime()) continue;
    return candidate;
  }
  // Inalcançável com `dias` não vazio (o schema garante); devolve a próxima
  // madrugada em vez de laço infinito.
  return instantFromWall(w.y, w.mo, w.d + 1, janela.inicio, timezone);
}

/**
 * DUAS CAMPANHAS NO MESMO NÚMERO — A REGRA (#4830, saída 2).
 *
 * Até aqui a recusa era absoluta: `assertCanalLivre` devolvia
 * `prospecting_channel_busy` para QUALQUER segunda campanha no mesmo número
 * (#3896/#3102). A saída 2 da issue pede o que o motivo real da trava permite:
 * várias campanhas no mesmo número, com janelas que NÃO se cruzam, validadas no
 * início, dividindo o mesmo teto diário do número.
 *
 * A RÉGUA, em três estados:
 * - `livre`: nenhuma campanha ocupa o número;
 * - `aguarda_a_janela`: todas as que ocupam têm janela, e nenhuma delas cruza a
 *   janela de quem chega. A campanha entra PAUSADA pela janela (`pausada_pela_janela`,
 *   #4847) e o tick a acorda na abertura dela — quem espera é ela, e o número
 *   muda de mão na virada, sem ninguém clicar;
 * - `ocupado`: o conflito de sempre. Sem janela de um dos lados (janela vazia =
 *   "roda sempre", então cruza com qualquer outra) ou com janelas que se cruzam
 *   no mesmo dia e hora, a segunda campanha é recusada com
 *   `prospecting_channel_busy`, e é o nome de quem ocupa que vai na resposta —
 *   não muda nada para quem já tropeçava nela.
 *
 * POR QUE ISSO NÃO FURA O AQUECIMENTO: janelas que não se cruzam garantem que,
 * em qualquer instante, no máximo UMA está aberta (é a mesma propriedade que o
 * schema já impõe — uma janela não atravessa a meia-noite). O índice único
 * parcial `prospecting_one_running_canal` continua valendo, e deve: só uma
 * `running` por número. O teto, o intervalo e o aquecimento são do NÚMERO desde
 * a 9221 (`count(*)`/`channel_session_id` no worker), então a soma das duas cai
 * no mesmo teto sem conta nova.
 *
 * função PURA e sem banco de propósito: é a régua que a tela vai consultar e a
 * que o teste mede sem dublê.
 */
export type CampanhaNoNumero = {
  id: string;
  name: string;
  /** `null` = sem janela = roda sempre (portanto cruza com qualquer outra). */
  janela: JanelaDaCampanha | null;
};

export type DecisaoDoNumero =
  | { estado: "livre"; ocupante: null }
  | { estado: "aguarda_a_janela"; ocupante: { id: string; name: string } }
  | { estado: "ocupado"; ocupante: { id: string; name: string } };

/**
 * As duas janelas têm algum dia com horas em comum? `null` (sem janela) roda
 * sempre, então cruza com tudo — inclusive com outra sem janela.
 *
 * Fronteira encostada (uma termina 12h, a outra começa 12h) NÃO é cruzamento:
 * `fim` é exclusivo, igual à conta de `janelaDaCampanhaAberta`.
 */
export function janelasSeCruzam(
  a: JanelaDaCampanha | null,
  b: JanelaDaCampanha | null,
): boolean {
  if (!a || !b) return true;
  for (const dia of a.dias) {
    if (!b.dias.includes(dia)) continue;
    const horasA = horasDaJanelaNoDia(a, dia);
    const horasB = horasDaJanelaNoDia(b, dia);
    if (Math.max(horasA.inicio, horasB.inicio) < Math.min(horasA.fim, horasB.fim)) return true;
  }
  return false;
}

/**
 * O veredito para uma campanha que quer entrar num número que já tem outras.
 * `ocupantes` são as que disputam o número AGORA (running e esperando a janela).
 */
export function decidirCampanhasNoMesmoNumero(
  janelaDaEntrante: JanelaDaCampanha | null,
  ocupantes: readonly CampanhaNoNumero[],
): DecisaoDoNumero {
  const primeiro = ocupantes[0];
  if (!primeiro) return { estado: "livre", ocupante: null };
  const conflito = ocupantes.find((o) => janelasSeCruzam(janelaDaEntrante, o.janela));
  if (conflito) return { estado: "ocupado", ocupante: { id: conflito.id, name: conflito.name } };
  return { estado: "aguarda_a_janela", ocupante: { id: primeiro.id, name: primeiro.name } };
}

/**
 * A régua acima, aplicada sobre o banco: quem mais disputa este número nesta
 * organização HOJE.
 *
 * - `status='running'` é o ocupante do índice único;
 * - `pausada_pela_janela` entra junto porque é a campanha que o tick vai acordar
 *   sozinho — comparar só com a que está rodando deixaria duas janelas iguais
 *   entrarem, e a segunda acordaria para bater no índice e esperar sem motivo;
 * - arquivada fica de fora: saiu da lista para não ser vista, e o tick não a
 *   retoma (`retomarCampanhasNaJanela` filtra `arquivada_em`).
 */
export async function decidirEntradaNoCanal(
  db: pg.PoolClient,
  org: string,
  campaignId: string,
  channelSessionId: string | null,
  janelaDaEntrante: JanelaDaCampanha | null,
): Promise<DecisaoDoNumero> {
  // Sem número não há o que comparar — mesmo motivo de `assertCanalLivre`.
  if (!channelSessionId) return { estado: "livre", ocupante: null };
  const { rows } = await db.query<{ id: string; name: string; status: string; config: unknown }>(
    "select id,name,status,config from prospecting_campaigns where organization_id=$1 and channel_session_id=$2 and id<>$3 and coalesce(config->>'arquivada_em','')='' and (status='running' or (status='paused' and pausada_pela_janela)) order by created_at,id",
    [org, channelSessionId, campaignId],
  );
  const decisao = decidirCampanhasNoMesmoNumero(
    janelaDaEntrante,
    rows.map((linha) => ({ id: linha.id, name: linha.name, janela: janelaDa(linha.config) })),
  );
  // NINGUÉM ENVIANDO E A JANELA DELA ABERTA: a vez já é dela. As que estão no
  // número só esperam a própria janela, e janelas que não se cruzam garantem que
  // nenhuma delas abre agora. Entrar pausada aqui gravaria no cartão "o número
  // está com outra campanha em andamento" sem ninguém em andamento — e o tick
  // seguinte a retomaria de qualquer jeito. Entra pelo caminho livre: quando a
  // janela fechar, `pausarCampanhasForaDaJanela` a pausa, como faz com qualquer
  // campanha sozinha no número.
  if (
    decisao.estado === "aguarda_a_janela" &&
    janelaDaEntrante &&
    !rows.some((linha) => linha.status === "running") &&
    janelaDaCampanhaAberta(new Date(), janelaDaEntrante, await fusoDaOrganizacao(db, org))
  )
    return { estado: "livre", ocupante: null };
  return decisao;
}

async function fusoDaOrganizacao(db: pg.PoolClient, org: string): Promise<string> {
  return fusoUtilizavel(
    (await db.query<{ timezone: string | null }>("select timezone from organizations where id=$1", [org]))
      .rows[0]?.timezone ?? null,
  );
}

/**
 * O motivo gravado quando a campanha entra no número PAUSADA, porque a janela
 * dela ainda não abriu (ou abriu agora e o número só se libera na virada).
 *
 * Dois textos, os dois já existentes desde a saída 1: dizer "o horário abriu"
 * para quem está fora do horário seria mentira no cartão — e o cartão é o único
 * lugar onde a espera aparece.
 */
export async function motivoDaEntradaNaEspera(
  db: pg.PoolClient,
  org: string,
  janela: JanelaDaCampanha | null,
): Promise<string> {
  if (!janela) return MOTIVO_DA_ESPERA_PELO_NUMERO;
  return janelaDaCampanhaAberta(new Date(), janela, await fusoDaOrganizacao(db, org))
    ? MOTIVO_DA_ESPERA_PELO_NUMERO
    : MOTIVO_DA_PAUSA_PELA_JANELA;
}

/**
 * O motivo gravado quando a campanha pausa porque a janela fechou.
 *
 * Texto FIXO, sem interpolação: a tela traduz `error` por `t(erro)`, cuja chave
 * é o texto em português — uma frase montada com nome e hora não teria como
 * ganhar espanhol e sairia crua para quem opera em espanhol. A janela em si (e
 * o fuso) aparecem no cartão da campanha, que os lê do `config`.
 */
export const MOTIVO_DA_PAUSA_PELA_JANELA =
  "Fora do horário da campanha. Ela volta sozinha na próxima abertura.";

/** O motivo gravado quando a janela abre mas o número está ocupado (espera NOMEADA). */
export const MOTIVO_DA_ESPERA_PELO_NUMERO =
  "O horário da campanha abriu, mas o número está com outra campanha em andamento. Ela retoma sozinha quando o número ficar livre.";

type LinhaComJanela = {
  id: string;
  name: string;
  config: unknown;
  channel_session_id?: string | null;
};

/**
 * PAUSA as campanhas `running` cuja janela fechou. É o MESMO caminho de pausa
 * da tela (rota `pause`): `status='paused'` + motivo em `error`. A diferença é
 * a marca `pausada_pela_janela`, que é o que autoriza a volta automática.
 *
 * Roda dentro do bloqueio da organização, no tick, ANTES da retomada — é essa
 * ordem que libera o número para a campanha do próximo horário no MESMO tick.
 */
export async function pausarCampanhasForaDaJanela(
  db: pg.PoolClient,
  org: string,
  now: Date,
  timezone: string,
): Promise<Array<{ id: string; name: string }>> {
  const { rows } = await db.query<LinhaComJanela>(
    "select id,name,config from prospecting_campaigns where organization_id=$1 and status='running' and config ? 'janela'",
    [org],
  );
  const pausadas: Array<{ id: string; name: string }> = [];
  for (const linha of rows) {
    const janela = janelaDa(linha.config);
    if (!janela) continue;
    if (janelaDaCampanhaAberta(now, janela, timezone)) continue;
    const mudou = await db.query<{ id: string }>(
      "update prospecting_campaigns set status='paused',pausada_pela_janela=true,error=$3,updated_at=now() where organization_id=$1 and id=$2 and status='running' returning id",
      [org, linha.id, MOTIVO_DA_PAUSA_PELA_JANELA],
    );
    if (mudou.rows.length) pausadas.push({ id: linha.id, name: linha.name });
  }
  return pausadas;
}

/**
 * RETOMA as campanhas que a janela pausou e cuja janela está aberta — pelo
 * MESMO caminho da rota `resume`: `assertCanalLivre` antes do `status='running'`.
 *
 * Se o número ainda estiver com outra campanha, NÃO retoma e grava o motivo da
 * espera na campanha: a trava decide e a espera é nomeada. O `23505`
 * (`prospecting_one_running_canal`, alguém ocupou o número entre a checagem e o
 * UPDATE) cai no mesmo aviso — nunca num 500 nem num silêncio.
 */
export async function retomarCampanhasNaJanela(
  db: pg.PoolClient,
  org: string,
  now: Date,
  timezone: string,
): Promise<{ retomadas: string[]; esperando: string[] }> {
  const { rows } = await db.query<LinhaComJanela>(
    "select id,name,config,channel_session_id from prospecting_campaigns where organization_id=$1 and pausada_pela_janela and coalesce(config->>'arquivada_em','') = '' order by next_send_at asc, id asc",
    [org],
  );
  const retomadas: string[] = [];
  const esperando: string[] = [];
  for (const linha of rows) {
    const janela = janelaDa(linha.config);
    if (janela && !janelaDaCampanhaAberta(now, janela, timezone)) continue;
    try {
      await assertCanalLivre(db, org, linha.id, canalDaCampanha(linha));
      // A marca entra no WHERE de novo, e não só no SELECT acima: a rota `pause`
      // não espera o bloqueio do tick, então uma pausa da pessoa pode chegar
      // entre a leitura e esta escrita. Ela zera a marca e o status continua
      // 'paused'; sem a marca aqui, o tick desfaria a pausa de quem apertou.
      const { rows: acordou } = await db.query<{ id: string }>(
        "update prospecting_campaigns set status='running',pausada_pela_janela=false,error=null,channel_down_since=null,next_send_at=greatest(next_send_at,now()+interval '1 minute'),updated_at=now() where organization_id=$1 and id=$2 and status='paused' and pausada_pela_janela returning id",
        [org, linha.id],
      );
      if (acordou.length > 0) retomadas.push(linha.id);
    } catch (error) {
      const ocupada =
        error instanceof ProspectingError && error.codigo === "prospecting_channel_busy";
      const corrida = (error as { code?: string }).code === "23505";
      if (!ocupada && !corrida) throw error;
      // A espera é NOMEADA: o motivo vai para a coluna `error` da campanha, que é
      // o que o cartão mostra — nunca um silêncio, nunca um 500. Sem nome do
      // ocupante aqui: a frase precisa ser a MESMA chave de tradução do dicionário.
      await db.query(
        "update prospecting_campaigns set error=$3,updated_at=now() where organization_id=$1 and id=$2 and pausada_pela_janela",
        [org, linha.id, MOTIVO_DA_ESPERA_PELO_NUMERO],
      );
      esperando.push(linha.id);
    }
  }
  return { retomadas, esperando };
}
