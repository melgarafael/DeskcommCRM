/**
 * Contagem e reserva da saída ("responda PARAR") na prospecção.
 *
 * O `update` atômico abaixo incrementa `automatic_sends` e, se for a vez
 * (`automatic_sends + 1 >= alvo` do modo da campanha e `exit_offered_at is null`),
 * grava `exit_offered_at = now()`. A CTE `antes` captura o valor anterior de
 * `exit_offered_at` para que o código saiba se ESTE envio é quem reserva — sem
 * confiar em `now()` ser idêntico ao do banco.
 *
 * Toda consulta filtra `organization_id`, resolvido da linha do job / da fonte
 * confiável, nunca do corpo de requisição.
 *
 * A frase DESLIGADA (#5819) tira a campanha desta contagem: sem frase para
 * reservar, não há reserva, não há auditoria e não há saída na 2ª mensagem. O
 * `exit_offer` continua gravado; quem manda é `incluir_frase_de_saida`.
 */
import { audit } from "@/lib/audit";
import type { ChannelSendResult } from "@/lib/agent-engine/channel-adapter";
import type { Queryable } from "@/lib/agent-engine/queue/queue";
import {
  comSaida,
  rodapeDeSaida,
  temSaida,
  textoDaSaidaEfetivo,
} from "@/lib/prospecting/rodape-de-saida";

export interface ContagemSaida {
  candidatoId: string;
  campanhaId: string;
  levaASaida: boolean;
  /** Só preenchido quando ESTE envio reservou (levaASaida === true). */
  reservadaEm: string | null;
  locale: string | null;
  /**
   * O texto de saída PRÓPRIO da campanha (`config.texto_da_saida`, #4370), ou
   * null. Opcional: vazio = a frase padrão de `rodape-de-saida.ts`.
   */
  textoDaSaida: string | null;
  /** Número automático desta mensagem para o candidato (após o incremento). */
  numeroDaMensagem: number;
}

interface LinhaContagem {
  candidato_id: string;
  campanha_id: string;
  exit_offered_at: Date | null;
  leva_a_saida: boolean;
  numero_da_mensagem: number;
  locale: string | null;
  reservada_em_texto: string | null;
  texto_da_saida: string | null;
}

/** Texto do `update` atômico que conta a mensagem e, se for a vez, reserva a saída. Params: ($1 = organization_id, $2 = conversation_id). */
export const SQL_CONTAR_ENVIO_AUTOMATICO = `
    with antes as (
      select id, campaign_id, exit_offered_at
      from public.prospecting_candidates
      where organization_id = $1 and conversation_id = $2
        and status in ('sending', 'sent')
      for update
    )
    update public.prospecting_candidates p
       set automatic_sends = p.automatic_sends + 1,
           exit_offered_at = case
             when p.exit_offered_at is null
              and p.automatic_sends + 1 >= (case c.config->>'exit_offer'
                                              when 'second_message' then 2 end)
             then now() else p.exit_offered_at end,
           updated_at = now()
      from public.prospecting_campaigns c, antes
     where p.organization_id = $1
       and p.conversation_id = $2
       and p.status in ('sending', 'sent')
       and antes.id = p.id
       and c.organization_id = p.organization_id
       and c.id = p.campaign_id
       and c.config->>'exit_offer' = 'second_message'
       and coalesce(c.config->>'incluir_frase_de_saida', 'true') <> 'false'
    returning p.id as candidato_id,
              p.campaign_id as campanha_id,
              p.exit_offered_at,
              (antes.exit_offered_at is null and p.exit_offered_at is not null) as leva_a_saida,
              p.automatic_sends as numero_da_mensagem,
              (select o.locale from public.organizations o where o.id = $1) as locale,
              p.exit_offered_at::text as reservada_em_texto,
              -- O texto da saída vem da CAMPANHA (#4370), na MESMA consulta que
              -- já decide se este envio leva a saída: quem reserva é quem lê a
              -- redação, e as duas coisas não podem divergir por um round-trip.
              c.config->>'texto_da_saida' as texto_da_saida
`;

/** Texto do `update` que desfaz a contagem e a reserva de um envio falhado. Params: ($1 = organization_id, $2 = candidato_id, $3 = reservadaEm). */
export const SQL_DESFAZER_CONTAGEM = `
    update public.prospecting_candidates
       set automatic_sends = greatest(automatic_sends - 1, 0),
           exit_offered_at = case when exit_offered_at = $3::timestamptz then null else exit_offered_at end,
           updated_at = now()
     where organization_id = $1 and id = $2
`;

/**
 * Amarra a reserva à MENSAGEM que leva o rodapé (a última física deste envio
 * cujo corpo o contém). Daí em diante quem a desfaz é o gatilho
 * `fn_prospeccao_saida_volta_com_a_mensagem` (migration 0705), quando essa
 * mensagem vira `failed` — pelo handler, pelo watchdog ou pelo webhook de status.
 * O `for update` trava a linha da mensagem: um `failed` concorrente ou espera
 * este commit (e o gatilho já acha o ponteiro), ou já está gravado (e nada é
 * amarrado). Sem linha devolvida, a saída não saiu: quem chama desfaz.
 * Params: ($1 = organization_id, $2 = job_id, $3 = seq da 1ª mensagem física,
 * $4 = rodapé, $5 = candidato_id, $6 = reservadaEm).
 *
 * O `strpos` ORDENA, não filtra (#4370). Filtrando, o rodapé acima do teto da
 * bolha (`split_max_chars` aceita de 80 a 4000; o texto do dono vai até 160) é
 * picado em duas mensagens e NENHUMA contém a frase inteira: o `alvo` saía
 * vazio e o envio desfazia a própria reserva — a saída voltava a ser oferecida
 * depois, com o texto que a campanha tivesse naquele momento. Ordenando, quem
 * leva o rodapé inteiro continua sendo a escolhida (é o caso normal, uma
 * mensagem só); sem nenhuma inteira, a última bolha é a que carrega o fim da
 * saída, e é ela que o gatilho tem de vigiar.
 */
export const SQL_AMARRAR_RESERVA_A_MENSAGEM = `
    with alvo as (
      select m.id, m.status
        from public.send_ledger l
        join public.messages m on m.organization_id = l.organization_id and m.id = l.crm_message_id
       where l.organization_id = $1 and l.job_id = $2 and l.seq >= $3
       order by (strpos(lower(coalesce(m.body, '')), lower($4)) > 0) desc, l.seq desc
       limit 1
       for update of m
    )
    update public.prospecting_candidates p
       set exit_offer_message_id = alvo.id
      from alvo
     where p.organization_id = $1 and p.id = $5
       and p.exit_offered_at = $6::timestamptz
       and alvo.status <> 'failed'
    returning p.id
`;

/**
 * A régua que decide quais linhas do `send_ledger` são DESTE envio (#4370).
 *
 * `$3` é o `seq` da PRIMEIRA bolha do envio — a âncora que o chamador já manda
 * (`mensagem.seq`) e que o escritor do ledger grava em `envio_seq` de TODAS as
 * bolhas do mesmo `send_message` (migration 9407).
 *
 * Por que não `seq >= $3`: `seq` é o contador do TURNO (`let seq` no run de
 * `inbound-turn.ts`, +1 por mensagem física), então ele continua crescendo
 * entre duas chamadas de `send_message` do MESMO `job_id`. Filtrando por
 * `seq >= $3` a concatenação atravessa o envio seguinte, e os dois lados erram:
 *
 *   - saída no 1º envio: o texto do 2º entra depois dela, `temSaida` (que olha
 *     o FIM da concatenação) dá falso, e o reenvio sai sem a frase enquanto
 *     `exit_offered_at` diz que ela foi oferecida;
 *   - saída no 2º envio: o 1º passa a "achar" a frase do 2º, e o PARAR aparece
 *     duas vezes.
 *
 * A linha ANTIGA (sem `envio_seq`, gravada antes da 9407) não tem como dizer
 * onde o envio termina — a informação não existia —, então ela cai na régua
 * anterior. Isso está escrito no PR e preso por teste; é o comportamento de
 * antes, não um novo.
 */
function reguaDoEnvio(alias: string): string {
  return `and (${alias}.envio_seq = $3
                     or (${alias}.envio_seq is null and ${alias}.seq >= $3))`;
}

/**
 * O que sobrou do envio desta intenção (job, seq) já guardado por uma tentativa
 * anterior: `queued` (o canal a segura e a entrega depois) ou `accepted` (já
 * saiu). A tentativa que a guardou já contou, já reservou e já auditou; esta é
 * reprocesso da MESMA mensagem. Params: ($1 = organization_id, $2 = job_id,
 * $3 = seq da 1ª bolha do envio, $4 = conversation_id).
 *
 * `body` é o envio INTEIRO, e não a mensagem física do `seq` (#4370). Com
 * "Responder em várias mensagens curtas" ligado, quem carrega a saída é a ÚLTIMA
 * bolha — a decisão "esta tentativa já ofereceu a saída?" era lida da primeira,
 * que é só o começo da resposta, e o reprocesso saía SEM a frase (o rodapé
 * personalizado do dono sumia, e a reserva `exit_offered_at` seguia dizendo que
 * ele tinha sido oferecido). As bolhas são concatenadas NA ORDEM: o texto da
 * saída é o último parágrafo, então o fim da concatenação é ele — inclusive
 * quando o teto de caracteres da bolha o picou em duas (aí `temSaida` casa a
 * concatenação, e não cada pedaço).
 *
 * E é o envio INTEIRO, não o TURNO inteiro: a fronteira vem de `envio_seq`
 * (`reguaDoEnvio`), gravada na escrita. A âncora `$3` e o `envio_seq` das linhas
 * são o mesmo número por construção — é o `seqDoEnvio` de `inbound-turn.ts`.
 */
export const SQL_MENSAGEM_GUARDADA = `
    select (select string_agg(coalesce(m2.body, ''), ' ' order by l2.seq)
              from public.send_ledger l2
              left join public.messages m2
                on m2.organization_id = l2.organization_id and m2.id = l2.crm_message_id
             where l2.organization_id = $1 and l2.job_id = $2
               ${reguaDoEnvio("l2")}
               and l2.status in ('queued', 'accepted')) as body,
           o.locale,
           -- O texto PRÓPRIO da campanha (#4370) vem junto: o reprocesso tem de
           -- repetir a MESMA redação que a tentativa anterior usou, e não trocar
           -- o texto do dono pela frase padrão no meio do caminho.
           (select c.config->>'texto_da_saida'
              from public.prospecting_candidates p
              join public.prospecting_campaigns c
                on c.organization_id = p.organization_id and c.id = p.campaign_id
             where p.organization_id = l.organization_id
               and p.conversation_id = $4
               and p.status in ('sending', 'sent')
             limit 1) as texto_da_saida
      from public.send_ledger l
      join public.organizations o on o.id = l.organization_id
     where l.organization_id = $1 and l.job_id = $2
       ${reguaDoEnvio("l")}
       and l.status in ('queued', 'accepted')
     limit 1
`;

/**
 * Conta este envio automático e, se for a vez, reserva a saída.
 *
 * Retorna `null` quando não há candidato em `sending`/`sent` nesta conversa
 * desta organização (linha antiga, modo `first_message`, ou conversa
 * de outra organização).
 */
export async function contarEnvioAutomatico(
  db: Queryable,
  org: string,
  conversationId: string,
): Promise<ContagemSaida | null> {
  const { rows } = await db.query<LinhaContagem>(SQL_CONTAR_ENVIO_AUTOMATICO, [org, conversationId]);
  const linha = rows[0];
  if (!linha) return null;
  return {
    candidatoId: linha.candidato_id,
    campanhaId: linha.campanha_id,
    levaASaida: !!linha.leva_a_saida,
    // A reserva só existe se este envio foi quem a fez. Usa o texto do Postgres
    // (com microssegundos) para que a comparação exata no desfazer não falhe.
    reservadaEm: linha.leva_a_saida ? linha.reservada_em_texto ?? null : null,
    locale: linha.locale ?? null,
    textoDaSaida: linha.texto_da_saida ?? null,
    numeroDaMensagem: linha.numero_da_mensagem,
  };
}

/**
 * Desfaz a contagem e a reserva de um envio automático que falhou.
 *
 * Devolve a contagem (piso zero) e, se `reservadaEm` bater com o
 * `exit_offered_at` gravado, volta a reserva a null.
 */
export async function desfazerContagem(
  db: Queryable,
  org: string,
  candidatoId: string,
  reservadaEm: string | null,
): Promise<void> {
  await db.query(SQL_DESFAZER_CONTAGEM, [org, candidatoId, reservadaEm]);
}

export interface OpcoesDaSaida {
  db: Queryable;
  organizationId: string;
  /** null/undefined = não conta (prévia, template, conversa ausente): envia o corpo como veio. */
  conversationId: string | null | undefined;
  via: "inbound_turn" | "followup";
  /**
   * A intenção do envio no ledger: o job e o `seq` da 1ª mensagem física. É a
   * chave que faz a contagem valer uma vez por MENSAGEM e não por tentativa.
   */
  mensagem: { jobId: string; seq: number };
  avisar: (mensagem: string, contexto: Record<string, unknown>) => void;
}

/**
 * Envolve UM envio automático com a saída configurável: conta a mensagem e, se
 * for a vez, cola a saída no corpo; se a mensagem não vai sair (ou o envio
 * lançar), desfaz a contagem; se saiu ou ficou guardada para sair (`queued`) e
 * levou a saída, amarra a reserva a ela e audita `prospecting.exit_offered`.
 * Falha da contagem nunca derruba o envio: segue sem a saída.
 */
export async function enviarComSaidaConfiguravel(
  opcoes: OpcoesDaSaida,
  corpo: string,
  enviar: (corpo: string) => Promise<ChannelSendResult>,
): Promise<ChannelSendResult> {
  const { db, organizationId, conversationId, via, mensagem } = opcoes;
  let r: ContagemSaida | null = null;
  if (conversationId) {
    try {
      const { rows: guardada } = await db.query<{
        body: string | null;
        locale: string | null;
        texto_da_saida: string | null;
      }>(SQL_MENSAGEM_GUARDADA, [
        organizationId,
        mensagem.jobId,
        mensagem.seq,
        // A conversa é o que liga o ledger ao candidato e, por ele, à campanha
        // que tem o texto próprio da saída.
        conversationId,
      ]);
      if (guardada[0]) {
        // Reprocesso da mesma mensagem (no follow-up, o `queued` LANÇA em
        // `sendFixedOutbound` e o job cai no retry genérico da fila, que gasta
        // tentativa; o turno re-roda depois de um crash): não conta de novo, e repete a decisão que
        // está no corpo guardado — o canal transmite o corpo DESTA tentativa, e
        // ele tem de dizer o mesmo que a tela e a contagem já dizem.
        // O corpo guardado é o ENVIO inteiro, com as bolhas concatenadas na
        // ordem (#4370): numa resposta fatiada em bolhas a saída mora na última,
        // e ler só a 1ª fazia o reprocesso sair sem ela — o dono via o texto
        // personalizado desaparecer justamente no caminho de retry.
        const { body, locale, texto_da_saida } = guardada[0];
        if (body !== null && temSaida(body, locale, texto_da_saida))
          corpo = comSaida(corpo, locale, texto_da_saida);
      } else {
        r = await contarEnvioAutomatico(db, organizationId, conversationId);
        if (r?.levaASaida) corpo = comSaida(corpo, r.locale, r.textoDaSaida);
      }
    } catch (erroContagem) {
      opcoes.avisar("contagem de saída automática falhou; segue sem a saída", {
        error: erroContagem instanceof Error ? erroContagem.message.slice(0, 200) : String(erroContagem),
      });
    }
  }
  let resultado: ChannelSendResult;
  try {
    resultado = await enviar(corpo);
  } catch (erroEnvio) {
    if (r) await desfazerContagem(db, organizationId, r.candidatoId, r.reservadaEm).catch(() => {});
    throw erroEnvio;
  }
  if (r) {
    // A contagem vale uma vez por MENSAGEM que vai sair, não por tentativa.
    // Desfaz aqui quando a mensagem NÃO vai sair (failed, blocked, unavailable)
    // e no `already_sent`, que não transmitiu nada. `sent` e `queued` ficam: o
    // corpo guardado, já com o rodapé, sai agora ou depois — pelo watchdog
    // (`redriveQueued`, que transmite `messages.body` sem passar por aqui) ou,
    // no follow-up, pela nova tentativa do mesmo job — o `queued` lança em
    // `sendFixedOutbound` e cai no retry genérico da fila (gasta tentativa; não é
    // o `applySendOutcome` reagendando) — que acha a mensagem guardada acima.
    // No inbound_turn o `queued` é final para o turno: só o watchdog entrega.
    // Se a mensagem guardada falhar DEPOIS, quem desfaz é o gatilho do banco
    // (ver SQL_AMARRAR_RESERVA_A_MENSAGEM): por isso a reserva é amarrada a ela,
    // e só a reserva amarrada audita.
    // ponytail: só a mensagem que reserva é amarrada; um `queued` que só contou
    // (a 3ª em diante) e falha depois deixa `automatic_sends` um acima, sem
    // efeito na saída — a reserva já existe ou, desfeita, volta na próxima.
    // ponytail: contar e amarrar são dois commits. Se o worker morrer entre eles
    // (SIGKILL, deploy), a reserva fica sem ponteiro: se a mensagem falhar
    // depois, ninguém a desfaz (tela "oferecida" sem PARAR); se morrer antes do
    // insert da mensagem, o retry conta de novo sem PARAR. Raro, e o PARAR na
    // ingestão segue bloqueando. Melhora: contar, gravar a mensagem e amarrar na
    // MESMA transação do sink (o ledger já é a chave), ou um varredor que solte
    // reserva sem ponteiro mais velha que o `recover-stuck`.
    // ponytail: o tratamento de ack da ingestão do canal (`handleAck`) sobrescreve o status sem guarda;
    // um `failed` que desfez a reserva e depois recebe ack tardio (failed→sent)
    // faz o PARAR sair duas vezes. Erra para o lado seguro. Melhora: o gatilho
    // re-amarrar quando `failed` volta a `sent`, ou o ack não sair de `failed`.
    let fica = resultado.kind === "sent" || resultado.kind === "queued";
    if (fica && r.levaASaida) {
      const { rows } = await db
        .query(SQL_AMARRAR_RESERVA_A_MENSAGEM, [
          organizationId,
          mensagem.jobId,
          mensagem.seq,
          // A MESMA redação que foi para o corpo: o `strpos` acha a saída na
          // mensagem e a reserva fica amarrada a ela. Com a frase padrão no lugar
          // do texto do dono, a amarração não acharia nada, a reserva seria
          // desfeita e a saída voltaria a ser oferecida — com o texto trocado.
          textoDaSaidaEfetivo(r.textoDaSaida, r.locale),
          r.candidatoId,
          r.reservadaEm,
        ])
        .catch((erroAmarrar: unknown) => {
          // Reserva sem ponteiro ninguém desfaz se a mensagem falhar: o contato
          // ficaria sem saída. Desfazer erra para o lado seguro (oferecer de novo).
          opcoes.avisar("não foi possível amarrar a saída à mensagem; a reserva é desfeita", {
            error: erroAmarrar instanceof Error ? erroAmarrar.message.slice(0, 200) : String(erroAmarrar),
          });
          return { rows: [] };
        });
      fica = rows.length > 0;
    }
    if (!fica) {
      await desfazerContagem(db, organizationId, r.candidatoId, r.reservadaEm).catch(() => {});
    } else if (r.levaASaida) {
      void audit({
        action: "prospecting.exit_offered",
        organizationId,
        bypassedRls: true,
        resourceType: "prospecting_candidate",
        resourceId: r.candidatoId,
        metadata: {
          campaign_id: r.campanhaId,
          conversation_id: conversationId,
          message_number: r.numeroDaMensagem,
          via,
          // A auditoria diz se a saída foi escrita pelo DONO (#4370): a pergunta
          // "por que o texto é este?" tem de ter resposta no registro.
          texto_personalizado:
            textoDaSaidaEfetivo(r.textoDaSaida, r.locale) !== rodapeDeSaida(r.locale),
        },
      });
    }
  }
  return resultado;
}
