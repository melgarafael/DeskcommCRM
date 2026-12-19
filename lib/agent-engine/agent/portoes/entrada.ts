/**
 * Recorte 5 do #636 — o turno pode atender agora?
 *
 * Os três primeiros portões do turno REAL, antes de qualquer leitura de contexto e
 * antes do modelo: uma pessoa na conversa, a lista de teste do número e a janela de
 * envio. Saíram de `inbound-turn.ts` sem mudar o que fazem: mesmas leituras, mesmas
 * escritas, mesma ordem, mesmos textos.
 *
 * A ORDEM é de quem chama, e é contrato: pessoa → lista → janela. Conversa pausada
 * não chega à lista, e conversa fora da lista não espera a janela nem abre aviso.
 *
 * Não rodam em prévia: o Testar responde mesmo com a conversa pausada, fora da lista
 * ou de madrugada.
 */
import { decidirElegibilidadeDaConversa } from '@/lib/ai/elegibilidade/consulta-pg';
import { marcarPendenciaNaPausa } from '@/lib/escalacao/pendencia-na-pausa';

import { adiadoPorJanela } from '../../pacing/adiados-da-janela';
import { avisarJanelaFechada, resolverAvisoDeJanela } from '../../pacing/aviso-de-janela';
import { janelaDeEnvioAberta, proximaAberturaDaJanela } from '../../pacing/engine';
import { loadChannelKnobs } from '../../pacing/store';
import { carimboExigido, claimOfJob } from '../../queue/claim';
import { rescheduleJob } from '../../queue/queue';
import { registrarRetornoNaoEnviado } from '../human-cases';
import { isLeadInHandoff } from '../human-handoff';
import { JobSettledError } from '../job-settled-error';
import type { TurnoNoPortao } from './atendimento';

// A resposta que uma pessoa escreveu na tela do caso (`case_reply_turn`) para nos
// mesmos portões, mas com o caso já fechado como respondido: sem este rastro, quem
// respondeu acha que o cliente foi avisado. Vai para a linha do tempo do caso, no
// registro da #5336. No-op para os outros turnos. Nunca lança: o portão da lista roda
// dentro de um `try` que segue o turno, e uma nota que falhe não pode liberar o envio.
async function registrarNoCaso(
  turno: Pick<TurnoNoPortao, 'pool' | 'job' | 'tenantId' | 'log'>,
  motivo: string,
): Promise<void> {
  const { pool, job, tenantId, log } = turno;
  const casoId = job.payload?.case_id;
  if (job.kind !== 'case_reply_turn' || typeof casoId !== 'string') return;
  try {
    await registrarRetornoNaoEnviado(pool, tenantId, casoId, motivo);
  } catch (err) {
    log.warn('retorno do caso não enviado e sem rastro na linha do tempo', {
      case_id: casoId,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 160),
    });
  }
}

// F4-06 (acceptance 2): lead em handoff humano → NO-OP no INÍCIO do turno, antes de
// qualquer chamada de modelo/CRM. O bot silenciou (bot_silenced_until='infinity', cache
// do force_human do CRM) e só o humano/CRM libera — o agente nunca reassume (regra dura 2).
//
// Devolve `true` quando o turno acaba aqui.
export async function pessoaNaConversa(
  turno: Pick<TurnoNoPortao, 'pool' | 'job' | 'tenantId' | 'leadId' | 'conversationId' | 'log'>,
): Promise<boolean> {
  const { pool, job, tenantId, leadId, conversationId, log } = turno;
  if (!(await isLeadInHandoff(pool, tenantId, leadId, { conversationId }))) return false;
    log.info('turno pulado — lead em handoff humano (bot silenciado)', { kind: job.kind });
    // #5593: a mensagem do cliente fica pendente; a devolução ao automático a
    // responde (lib/escalacao/retomada-ao-devolver.ts). No-op fora do inbound.
    await marcarPendenciaNaPausa(pool, job);
    await registrarNoCaso(
      turno,
      'a conversa está com uma pessoa da equipe e a IA não escreve nela. Responda ao cliente pela conversa.',
    );
    return true;
}

// GATE DE ELEGIBILIDADE (opt-in por canal — `metadata.ai_gate = 'allowlist'`).
// Segunda checagem, defesa em profundidade: o drain já barra antes de
// enfileirar, mas um job pode ter sido enfileirado quando a conversa ainda
// estava autorizada e um humano assumiu no meio-tempo, ou o gate do canal
// mudou. Canal 'open' (default) → `permite:true`, nada muda. NO-OP no início do
// turno, antes de qualquer chamada de modelo — mesmo lugar e mesmo custo do
// veto de handoff acima.
//
// 'sai': o turno acaba aqui, em silêncio. 'escolta': o visitante anônimo chegou ao
// teto, e o turno segue até a escolta, depois da janela de envio. 'segue': nada muda.
export async function foraDaListaDeTeste(
  turno: Pick<TurnoNoPortao, 'pool' | 'job' | 'tenantId' | 'leadId' | 'conversationId' | 'clock' | 'log'>,
  ttlMs: number,
): Promise<'sai' | 'escolta' | 'segue'> {
  const { pool, job, tenantId, leadId, conversationId, clock, log } = turno;
  let escolta = false;
  try {
    const elegib = await decidirElegibilidadeDaConversa(pool, {
      organizationId: tenantId,
      conversationId,
      agora: clock(),
      ttlMs,
    });
    if (elegib !== null && !elegib.permite) {
      // TETO DO VISITANTE ANÔNIMO (Spec 36, F4): em vez de silêncio, o turno
      // segue até a escolta, depois da janela de envio — fora do `try`, para a
      // falha dela não seguir o turno até o modelo.
      if (elegib.motivo === 'teto_do_visitante_anonimo' && job.kind === 'inbound_turn') {
        escolta = true;
      } else {
        log.info('turno pulado — conversa não elegível para IA', {
          kind: job.kind,
          motivo: elegib.motivo,
        });
        await registrarNoCaso(
          turno,
          'a IA não está liberada para atender este contato. Responda ao cliente pela conversa.',
        );
        return 'sai';
      }
    }
    // KEEP-ALIVE: enquanto a conversa autorizada está viva, renova o carimbo —
    // assim uma negociação de semanas não expira pela janela de validade, mas um
    // contato que veio de uma submissão e sumiu volta a NÃO ser elegível depois
    // da janela. Só no modo 'allowlist' (motivo 'autorizado'); fire-and-forget.
    if (elegib !== null && elegib.motivo === 'autorizado' && job.kind === 'inbound_turn') {
      pool
        .query(
          `update contacts set ai_authorized_at = now()
         where organization_id = $1 and id = $2 and ai_authorized_at is not null`,
          [tenantId, leadId],
        )
        .catch((err: unknown) => {
          log.warn('keep-alive da autorização de IA falhou', {
            error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
          });
        });
    }
  } catch (err) {
    log.warn('checagem de elegibilidade falhou no turno — seguindo', {
      error: (err instanceof Error ? err.message : String(err)).slice(0, 160),
    });
  }
  return escolta ? 'escolta' : 'segue';
}

// JANELA ANTI-BAN (7h–22h por padrão, fuso do tenant): fora dela o turno é
// ADIADO, não gasto.
//
// ⚠️ ISTO CONSERTA UMA MENSAGEM PERDIDA, não um custo. O gate de envio
// (`pacingGate` em guardrails/before-send.ts) já vetava o envio fora da
// janela — mas, no caminho do agente, esse veto vira ERRO DE ENSINO devolvido
// ao modelo dentro do tool `send_message`. O turno terminava `ok`, sem
// exceção, sem reagendamento e sem mensagem: o lead escrevia 22h e não recebia
// NADA, nem naquele momento nem às 7h. Medido em produção (2026-08-18): run
// `agent_turn` com status `ok` às 22:56 e zero outbound na conversa.
//
// O caminho determinístico de re-entrada já fazia o certo — "veto por JANELA
// anti-ban não dropa — re-agenda para a próxima abertura" (followup-turn.ts) —
// e é essa regra que passa a valer também para a resposta do agente.
//
// Só a JANELA adia. Cap diário e warm-up continuam com o gate de envio: eles
// dependem de quanto já saiu hoje, e antecipá-los aqui adiaria turno que, na
// hora do envio, teria passado.
//
// Só para o turno que fala com o cliente (quem chama decide). `resposta` escolhe a
// janela: a de resposta para quem reage ao cliente, a de disparo para retomada e
// disparo. Fora dela, devolve o job à fila e lança `JobSettledError`.
export async function adiarForaDaJanelaAntiBan(
  turno: Pick<TurnoNoPortao, 'pool' | 'job' | 'workerId' | 'tenantId' | 'channelSessionId' | 'clock' | 'log'>,
  resposta: boolean,
): Promise<void> {
  const { pool, job, workerId, tenantId, channelSessionId, clock, log } = turno;
  const { knobs } = await loadChannelKnobs(pool, tenantId, channelSessionId, log);
  const agora = clock();
  // `resposta` separa as janelas: reação a quem escreveu lê `resposta*` (0495,
  // que herda `window*` quando vazia); retomada e disparo leem `window*`.
  if (!janelaDeEnvioAberta(agora, knobs, resposta)) {
    const abertura = proximaAberturaDaJanela(agora, knobs, resposta);
    await rescheduleJob(pool, job.id, workerId, {
      acquiredAt: carimboExigido(claimOfJob(job)),
      delayMs: Math.max(abertura.getTime() - agora.getTime(), 1_000),
      reason: 'fora da janela anti-ban de envio — turno adiado para a abertura',
      // O rastro que faz o adiamento ser ALCANÇÁVEL (#3383): sem a chave no
      // payload do MESMO job, quem vem depois não sabe que ele espera uma
      // ABERTURA (horas) e não um debounce de rajada (8 s) — o drain dava
      // carona da mensagem das 22h40 num job com `run_after` às 7h, e o
      // `PUT /api/v1/ai/pacing` não acordava ninguém que já estava na fila.
      payloadPatch: adiadoPorJanela({
        tipo: resposta ? 'resposta' : 'disparo',
        abertura: abertura.toISOString(),
        janela: `${resposta ? knobs.respostaStartHour : knobs.windowStartHour}h-${resposta ? knobs.respostaEndHour : knobs.windowEndHour}h`,
      }),
    });
    log.info('turno adiado — fora da janela anti-ban de envio', {
      janela: `${resposta ? knobs.respostaStartHour : knobs.windowStartHour}h-${resposta ? knobs.respostaEndHour : knobs.windowEndHour}h`,
      tipo: resposta ? 'resposta' : 'retomada',
      timezone: knobs.timezone,
      abertura: abertura.toISOString(),
    });
    // O adiamento deixa RASTRO VISÍVEL. Sem isto, o único registro de que o
    // número está calado morre no log do contêiner — e foi assim que uma
    // instalação passou um domingo inteiro muda, com todos os contêineres
    // `healthy` e o dono sem nada para olhar. Um aviso por canal, deduplicado
    // enquanto durar o silêncio; ver o cabeçalho de `aviso-de-janela.ts`.
    //
    // Fire-and-forget: telemetria nunca derruba um turno que já decidiu o que
    // fazer com a mensagem do cliente — e o job JÁ foi reagendado acima.
    try {
      const criados = await avisarJanelaFechada(pool, {
        tenantId,
        channelSessionId: channelSessionId,
        abertura,
        janela: `${resposta ? knobs.respostaStartHour : knobs.windowStartHour}h-${resposta ? knobs.respostaEndHour : knobs.windowEndHour}h`,
        timezone: knobs.timezone,
        domingoDesligado: !knobs.allowSunday,
      });
      if (criados > 0) {
        log.info('aviso de janela fechada aberto na Central', {
          channel_session_id: channelSessionId,
        });
      }
    } catch (err) {
      log.warn('não consegui abrir o aviso de janela fechada', {
        error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
      });
    }
    throw new JobSettledError(
      'fora da janela anti-ban — job reagendado para a abertura da janela',
    );
  }
  // A janela está ABERTA: se havia aviso de silêncio pendurado, ele morre
  // AQUI — no mesmo ponto que o abriu. Um aviso que só o humano fecha vira
  // dívida: na segunda o número volta a atender e o painel seguiria dizendo
  // que está calado.
  try {
    await resolverAvisoDeJanela(pool, {
      tenantId,
      channelSessionId: channelSessionId,
    });
  } catch (err) {
    log.warn('não consegui resolver o aviso de janela fechada', {
      error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
    });
  }
}
