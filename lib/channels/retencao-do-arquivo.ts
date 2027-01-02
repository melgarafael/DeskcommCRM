/**
 * A PODA DO ARQUIVO DE WEBHOOKS.
 *
 * ─── O defeito, medido numa instalação real ─────────────────────────────────
 *
 * `webhook_events_log` guarda o corpo cru de todo webhook que entra, e nunca
 * foi podado por ninguém. Em 20/08/2026, no banco do dono deste fork:
 *
 *   banco inteiro ............ 545 MB
 *   webhook_events_log ....... 468 MB   (86%)
 *   api_audit_log ............  27 MB
 *   event_log ................  20 MB
 *   messages .................  3,2 MB
 *
 * As 56.291 linhas eram TODAS dos últimos 20 dias — não havia nenhuma com mais
 * de 30. Ou seja: ~23 MB/dia, ~700 MB/mês, sem teto. O plano gratuito do
 * Supabase acaba em 500 MB, que é onde a maioria dos clones vive, e o dado de
 * negócio inteiro (mensagens, contatos, leads) não chegava a 10 MB.
 *
 * ─── Esvaziar, e não apagar ─────────────────────────────────────────────────
 *
 * Apagar a linha responderia ao espaço e mataria o instrumento. A pergunta que
 * este arquivo existe para responder é a de DEPOIS do incidente — "quantos
 * eventos de que tipo chegaram, quando, e a assinatura conferia?" — e foi ela
 * que decidiu o caso das identidades opacas (`@lid`), contando "76 de 76" no
 * banco.
 *
 * As três colunas pesadas são ~97% do peso; a linha sem elas custa ~200 B.
 * Esvaziando, o índice forense inteiro sobrevive por ~11 MB.
 *
 * ─── Por que em lotes, e por que dois passos ────────────────────────────────
 *
 * Um `update` sem teto sobre 31 mil linhas segura a tabela que TODO webhook
 * escreve — a poda derrubaria a entrada de mensagem, que é o oposto do que ela
 * existe para proteger. O lote pequeno, chamado de 5 em 5 minutos (o crontab
 * do serviço `scheduler`), chega ao
 * mesmo lugar sem nunca ser o dono de uma trava longa.
 *
 * São dois passos porque `supabase-js` não escreve `update ... where id in
 * (select ... limit n)`: primeiro escolhe o lote, depois esvazia. As duas idas
 * custam menos que a trava que a alternativa pediria.
 *
 * ─── E o segundo passo NÃO pode ser por lista de id ─────────────────────────
 *
 * Era, e não funcionava. O PostgREST põe o filtro na QUERY STRING: 500 uuids
 * (36 caracteres cada, fora o separador) passam de 18 KB de URL, e o gateway na
 * frente dele recusa por tamanho — o Kong 2.8.1 devolve `414 URI too long` acima
 * de 8.192 B, o mesmo muro que `app/api/v1/conversations/_handler.ts` já mede
 * (`ORCAMENTO_DE_IDS_NA_URL`). O `archived_at` nunca era gravado, a rodada
 * seguinte escolhia a MESMA leva, e o ciclo se repetia a cada rodada, com um
 * `warn` como única voz: a poda existia, rodava, e não esvaziava uma linha.
 *
 * O corte agora é o `received_at` da ÚLTIMA linha do lote: o mesmo predicado da
 * escolha (`archived_at is null`), com um teto de tempo em vez de uma lista.
 * Nada vai na URL além de duas datas. Pode esvaziar algumas linhas a mais que o
 * lote — as que empatam no mesmo instante —, e isso é aceitável de propósito:
 * continua idempotente, continua limitado no tempo, e um empate de microssegundo
 * não é uma trava longa.
 *
 * ─── O teto precisa ser aplicado à exclusão, não só à resposta ──────────────
 *
 * O conserto anterior (#1769) ordenou o DELETE antes de `.limit(lote)`, mas o
 * limite do PostgREST limita a representação retornada e não o conjunto de
 * linhas que o comando SQL apaga. Em produção, a consulta observada era um
 * `DELETE ... WHERE received_at < $1` sem `LIMIT`, apesar de a rota pedir 500.
 * Um lote atrasado podia, portanto, remover todas as linhas vencidas numa única
 * transação e segurar a tabela de entrada de webhooks.
 *
 * Agora a poda seleciona primeiro no máximo `lote` IDs e apaga só esses IDs,
 * em grupos de até 100 para manter a URL abaixo do limite do gateway. A falha
 * de qualquer etapa continua subindo para o handler, que a registra em log,
 * auditoria e Sentry. O resultado informa quantas linhas foram apagadas mesmo
 * se um grupo posterior falhar.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { RETENCAO_TETO_DIAS } from "@/lib/retencao/politica";

/** Quantas linhas cada rodada esvazia. Ver o cabeçalho: lote pequeno é o ponto. */
export const LOTE_PADRAO = 500;

/** Limite por URL para excluir UUIDs sem ultrapassar o teto do gateway. */
const LOTE_MAXIMO_DE_IDS_POR_DELETE = 100;

export interface ResultadoDaPoda {
  /** Linhas que perderam o corpo nesta rodada. */
  esvaziadas: number;
  /** Linhas apagadas de vez (velhas demais até para o índice forense). */
  apagadas: number;
  /** `true` quando o lote encheu — ainda há trabalho para a próxima rodada. */
  temMais: boolean;
}

/**
 * A poda das linhas velhas falhou, e o que já foi concluído vem PRESO na
 * exceção para o cron devolver um relatório parcial honesto.
 *
 * Por que uma classe e não um `Error` com uma propriedade ad hoc: quem chama
 * precisa distinguir "a poda falhou, e aqui está o que já conseguiu" de "a
 * chamada estourou em outro ponto" — e o `catch` do handler tem de devolver
 * um relatório parcial honesto. O `instanceof` também impede falha de outra
 * operação de ser lida como erro desta poda.
 */
export class ErroAoApagarLinhasVelhas extends Error {
  /** O que a rodada já esvaziou e apagou antes da falha. */
  readonly parcial: ResultadoDaPoda;

  constructor(mensagem: string, parcial: ResultadoDaPoda) {
    super(mensagem);
    this.name = "ErroAoApagarLinhasVelhas";
    this.parcial = parcial;
  }
}

function limiteEm(dias: number): string {
  // Defesa em profundidade (issue #2612): quem LÊ os dois knobs é
  // `diasDeRetencao` em `lib/env.ts`, que já reduz ao teto com aviso no boot —
  // mas esta função também é chamada por teste e pode ser por caller futuro, e
  // sem o teto ela devolve `RangeError: Invalid time value` para um `1e9` (a
  // faixa de `Date` acaba em ±8,64e15 ms) e um corte no ano −25353 para um
  // `9999999`. O AVISO não é daqui: ele sai no lugar em que o valor é lido, uma
  // vez só, em vez de a cada rodada do cron.
  return new Date(Date.now() - Math.min(dias, RETENCAO_TETO_DIAS) * 86_400_000).toISOString();
}

/**
 * Esvazia o corpo das linhas velhas e apaga as velhas demais.
 *
 * Os dois horizontes são independentes de propósito: o primeiro protege o
 * ESPAÇO (o corpo é 97% do peso) e o segundo protege a TABELA de crescer em
 * número de linhas para sempre. Colapsá-los num só forçaria a escolha entre
 * perder o índice forense cedo ou carregar o corpo por meses.
 */
export async function podarArquivoDeWebhooks(
  admin: SupabaseClient,
  opcoes: { diasComCorpo: number; diasParaApagar: number; lote?: number },
): Promise<ResultadoDaPoda> {
  const lote = opcoes.lote ?? LOTE_PADRAO;

  // ── 1. Esvaziar o corpo ───────────────────────────────────────────────────
  //
  // `archived_at is null` é o que torna a rodada IDEMPOTENTE: linha já esvaziada
  // não volta a ser escolhida, então rodar duas vezes seguidas não custa nada e
  // não escreve nada. É também o predicado do índice parcial da 0163.
  const { data: alvos, error: erroBusca } = await admin
    .from("webhook_events_log")
    .select("id,received_at")
    .is("archived_at", null)
    .lt("received_at", limiteEm(opcoes.diasComCorpo))
    .order("received_at", { ascending: true })
    .limit(lote);

  if (erroBusca) {
    logger.warn("[retencao-webhook] não consegui escolher as linhas", {
      detail: erroBusca.message.slice(0, 160),
    });
    return { esvaziadas: 0, apagadas: 0, temMais: false };
  }

  const linhas = (alvos ?? []) as { id: string; received_at: string }[];
  // O corte é a data da ÚLTIMA linha do lote — as linhas vêm da mais velha para
  // a mais nova, então tudo até ela é o lote inteiro e nada além dele. A string
  // vai como o banco a devolveu: passar por `Date` perderia os microssegundos e
  // deixaria a própria última linha de fora do teto.
  const corte = linhas.length > 0 ? (linhas[linhas.length - 1]?.received_at ?? null) : null;
  let esvaziadas = 0;

  if (corte !== null) {
    const { data: esvaziadasRows, error: erroUpdate } = await admin
      .from("webhook_events_log")
      .update({
        raw_body: null,
        payload_parsed: null,
        headers: null,
        // O carimbo é o que diz "o corpo existiu e foi descartado" — sem ele,
        // NULL se confundiria com "nunca teve corpo", e a próxima pessoa a
        // investigar não saberia se o arquivo falhou ou se a poda passou.
        archived_at: new Date().toISOString(),
      })
      // O MESMO predicado da escolha, e por isso continua idempotente: linha já
      // esvaziada não volta a ser escolhida nem a ser escrita.
      .is("archived_at", null)
      .lte("received_at", corte)
      .select("id");

    if (erroUpdate) {
      logger.warn("[retencao-webhook] não consegui esvaziar o lote", {
        detail: erroUpdate.message.slice(0, 160),
      });
    } else {
      // Contar o que VOLTOU, e não o que se pediu: o empate de instante pode
      // levar algumas linhas a mais, e o número que a rodada reporta tem de ser
      // o que aconteceu.
      esvaziadas = (esvaziadasRows ?? []).length;
    }
  }

  // ── 2. Apagar as velhas demais ────────────────────────────────────────────
  //
  // Só depois do horizonte longo. Aqui a linha já não tem corpo há muito tempo,
  // então o que se perde é o registro de que um evento existiu — aceitável
  // passados meses, e é o único jeito de a tabela não crescer para sempre em
  // número de linhas.
  const corteDeExclusao = limiteEm(opcoes.diasParaApagar);
  const { data: alvosParaExcluir, error: erroBuscaExclusao } = await admin
    .from("webhook_events_log")
    .select("id")
    .lt("received_at", corteDeExclusao)
    .order("id", { ascending: true })
    .limit(lote);

  if (erroBuscaExclusao) {
    throw new ErroAoApagarLinhasVelhas(`webhook_events_log: ${erroBuscaExclusao.message}`, {
      esvaziadas,
      apagadas: 0,
      temMais: true,
    });
  }

  const idsParaExcluir = ((alvosParaExcluir ?? []) as { id: string }[]).map((row) => row.id);
  let apagadas = 0;
  for (let inicio = 0; inicio < idsParaExcluir.length; inicio += LOTE_MAXIMO_DE_IDS_POR_DELETE) {
    const loteDeIds = idsParaExcluir.slice(inicio, inicio + LOTE_MAXIMO_DE_IDS_POR_DELETE);
    const { data: apagadasRows, error: erroDelete } = await admin
      .from("webhook_events_log")
      .delete()
      .in("id", loteDeIds)
      .lt("received_at", corteDeExclusao)
      .select("id");

    if (erroDelete) {
      // A falha SOBE — o mesmo caminho de `podarHistoricoDeCaptacao`
      // (`lib/webhooks/retencao-da-captacao.ts`, #1721) e de `drenar`
      // (`app/api/v1/cron/data-retention/route.ts`, #1719). O `warn` que vivia
      // aqui dizia a causa e devolvia `apagadas: 0`, que na resposta do cron é a
      // MESMA linha de "não havia nada vencido": um banco que parou de aceitar o
      // DELETE ficava indistinguível de um banco em dia, e o único sinal morava
      // num log de contêiner atrás de um `curl -fsS` que joga tudo para
      // /dev/null. O NOME da tabela vai na frente porque a mesma rodada tem uma
      // poda irmã, e o operador precisa saber qual das duas falhou. E o que o
      // PASSO 1 já esvaziou vai PRESO na exceção (`ErroAoApagarLinhasVelhas`),
      // porque essa é a informação que o `catch` do handler não tem e não pode
      // reconstruir: uma rodada que esvaziou 500 linhas e falhou ao apagar não
      // é a mesma que uma que não fez nada, e reportar `esvaziadas: 0` na
      // segunda seria inventar um número.
      throw new ErroAoApagarLinhasVelhas(`webhook_events_log: ${erroDelete.message}`, {
        esvaziadas,
        apagadas,
        temMais: true,
      });
    }
    apagadas += (apagadasRows ?? []).length;
  }

  return {
    esvaziadas,
    apagadas,
    // A busca da segunda etapa limita a exclusão real desta rodada.
    temMais: idsParaExcluir.length >= lote,
  };
}
