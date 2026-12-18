/**
 * Recorte 5 do #636 — o agente atende esta mensagem, agora?
 *
 * As quatro réguas que o turno REAL passa depois das detecções de "quero uma
 * pessoa" e "quero parar" e antes do modelo. Saíram de `inbound-turn.ts` sem mudar
 * o que fazem: mesmas leituras, mesmas escritas, mesma ordem, mesmos textos.
 *
 * A ORDEM é de quem chama, e é contrato: `executarTurnoDoAgente` as chama uma por
 * linha. Por isso aqui não há lista nem função que rode as quatro.
 *
 * Cada régua lê o banco QUANDO CHEGA A SUA VEZ. Quem chama não adianta leitura
 * nenhuma: entre uma régua e outra a conversa muda, e o fato lido cedo é fato velho.
 *
 * Duas formas de encerrar o turno:
 *   - `true`: o turno acaba aqui, sem resposta (silêncio é decisão, não falha);
 *   - `JobSettledError`: o job já voltou à fila, e quem chama não faz mais nada.
 *
 * Não roda em prévia: o Testar responde mesmo fora do horário e do filtro.
 */
import type pg from 'pg';

import {
  intervaloEfetivo,
  runAfterComIntervalo,
  ultimaRespostaDaIa,
} from '../../edge/crm/intervalo-entre-respostas';
import type { CrmEdgeConfig } from '../../edge/crm/mcp-client';
import type { Logger } from '../../obs/logger';
import { carimboExigido, claimOfJob } from '../../queue/claim';
import { rescheduleJob, type JobRow } from '../../queue/queue';
import type { PublishedAgentConfig } from '../agent-config';
import { agenteJaRespondeuNoAtendimento } from '../agente-ja-respondeu';
import { enviaAvisoForaDoHorario, portasDeProducao } from '../aviso-fora-do-horario';
import { ehFeriadoNacionalNoFuso, lerFeriadoDoTurno } from '../feriado-nacional';
import { msAteAJanelaAbrir, msAteAJanelaAbrirPulandoFeriado } from '../janela-de-atendimento';
import { JobSettledError } from '../job-settled-error';
import { turnoDisparaNasMensagens } from '../palavra-chave-do-gatilho';

/** O turno que as réguas julgam: de quem, em qual conversa, com qual versão do agente. */
export interface TurnoNoPortao {
  pool: pg.Pool;
  job: JobRow;
  workerId: string;
  tenantId: string;
  leadId: string;
  conversationId: string;
  channelSessionId: string;
  agentConfig: PublishedAgentConfig | null;
  clock: () => Date;
  log: Logger;
}

/**
 * O PÚBLICO DO AGENTE (#3722) — a segunda régua de ENTRADA, ao lado do
 * filtro de palavra-chave e pelo mesmo motivo: ela decide se o MODELO entra,
 * nunca se a pessoa é ouvida. As detecções determinísticas acima (pedido de
 * humano, opt-out) já rodaram — quem escreveu "SAIR" segue registrado mesmo
 * que nenhum agente atenda este público.
 *
 * SILÊNCIO, e o genérico NÃO assume: `config` já veio `null` da seleção
 * (`escolherAgenteDoNumero`), e sem esta guarda o turno seguiria no agente
 * genérico — que não tem público nenhum e voltaria a vender para o cliente
 * com contrato, que é o defeito da issue com outro nome. O turno termina sem
 * modelo, sem caso e sem aviso; a mensagem continua na caixa de entrada, onde
 * o operador vê e responde à mão (a mesma defesa do filtro de palavra-chave).
 *
 * Vale em TODO turno — resposta e follow-up —, ao contrário da janela
 * horária: um follow-up armado antes de o contato virar cliente também
 * calaria pelo mesmo critério.
 */
export function foraDoPublico(
  { job, conversationId, log }: Pick<TurnoNoPortao, 'job' | 'conversationId' | 'log'>,
  routed: object,
): boolean {
  if (
    'silencioPeloPublico' in routed &&
    routed.silencioPeloPublico === true
  ) {
    log.info('turno pulado — nenhum agente publicado neste número atende ao público deste contato (#3722)', {
      kind: job.kind,
      conversation_id: conversationId,
    });
    return true;
  }
  return false;
}

/**
 * O FILTRO DE PALAVRA-CHAVE da versão publicada (#2679) — DEPOIS das duas
 * detecções determinísticas acima (pedido de humano e opt-out ambíguo) e
 * ANTES do gate da janela logo abaixo: a mesma ordem do modo assistido, onde
 * elas também vêm primeiro (#1648). A tela promete "só entra quando a
 * mensagem contiver uma dessas palavras" (TriggerEditor) e, até este PR, a
 * promessa era decorativa: o único leitor do campo era o dispatcher legado,
 * NO-OP desde a Fase 0 (`palavra-chave-do-gatilho.ts` documenta o defeito e
 * a régua de falha aberta).
 *
 * A ORDEM É O CONSERTO do CR do #2696 (ponto 1): quem escreve "quero falar
 * com um atendente" ou "me deixa em paz" numa conversa cujo filtro não cobre
 * essas palavras continua tendo a passagem para humano, o item na Central e
 * o aviso ao lead — o filtro decide se o MODELO entra, nunca se a pessoa é
 * ouvida.
 *
 * O QUE É JULGADO é `inboundsPendentes` — o que o cliente disse e ainda não
 * foi respondido, a MESMA lista que o handoff usa —, e não a mensagem fixada
 * no job: o drain coalesce a segunda mensagem de uma rajada no job da
 * primeira, e "oi" seguido de "quero um orçamento" tem de entrar pelo
 * segundo (ponto 3). Cada mensagem é julgada sozinha
 * (`turnoDisparaNasMensagens`).
 *
 * "SEM TEXTO" é a régua do roteador (`resolve-turn-agent.ts`): sem `body` e
 * sem texto derivado da mídia. O corpo composto por `corpoDaMensagem` devolve
 * `[audio]`/`[image]` — nunca `null` — para mídia ainda não transcrita, e é
 * `corpoTemTexto` que faz a falha aberta da mídia rodar de verdade
 * (ponto 2).
 *
 * O FILTRO DECIDE A ENTRADA, NÃO CADA MENSAGEM (#3142). O exemplo medido no
 * #2696: o agente responde a "quero um orçamento", pergunta o produto, e o
 * cliente responde "camiseta azul, tamanho M" — sem a palavra do filtro. Com
 * o gate julgando cada mensagem, `turnoDisparaNasMensagens` devolvia false e o
 * agente ficava CALADO no meio da conversa que ele mesmo começou. A tela
 * promete "só entra quando a mensagem contiver uma dessas palavras": isso
 * fala da ENTRADA do agente na conversa, não de cada turno seguinte.
 *
 * A âncora do "já engajado" é uma OUTBOUND DESTE AGENTE NESTE ATENDIMENTO
 * (`agente-ja-respondeu.ts`): `messages` com `sent_via='ai'`,
 * `metadata->>'ai_actor_id' = agentConfig.agentId` e dentro da fronteira do
 * atendimento corrente — a MESMA linha que o caminho de envio grava DEPOIS
 * deste portão, portanto a única testemunha que não existe antes de o agente
 * responder. O sticky do roteador NÃO serve (CR do #3240): sem roteador ele
 * nunca é gravado, e com roteador é gravado no INÍCIO do turno, antes deste
 * portão — ali o filtro seguraria só a primeira mensagem, não a entrada. E a
 * âncora é do agente que VAI responder, não da conversa: fala do suporte não
 * engaja o agente de vendas que o roteador acabou de escolher (ponto 2).
 *
 * A leitura só acontece quando há filtro configurado — quem não usa o campo
 * não paga a consulta. Erro de leitura sobe e o turno é re-tentado pela fila
 * (`failJob` → `max_attempts` → `job_dead`): `false` ali calaria um cliente
 * já engajado. Só a linha ausente vira `false`; nunca inventa engajamento.
 */
export async function foraDoFiltroDePalavraChave(
  { pool, job, tenantId, conversationId, agentConfig, log }: TurnoNoPortao,
  { inboundsPendentes, mensagemDoJob }: { inboundsPendentes: string[]; mensagemDoJob: string },
): Promise<boolean> {
  const agenteJaEngajado =
    job.kind === 'inbound_turn' && agentConfig?.filtroDePalavraChave != null
      ? await agenteJaRespondeuNoAtendimento(pool, {
          organizationId: tenantId,
          conversationId,
          agentId: agentConfig.agentId,
        })
      : false;
  //
  // O QUE NÃO MUDA: a janela logo abaixo segue valendo para o turno engajado
  // (ela é sobre QUANDO o lojista atende, não sobre palavras), a ordem do início
  // do turno fica intacta (detecções determinísticas → filtro → janela) e a
  // falha aberta continua aberta. O miss na ENTRADA segue calando o turno.
  //
  // Diferente da JANELA logo abaixo, um miss NÃO adia: não há "depois" em que
  // a mesma mensagem venha a casar. O turno é encerrado sem resposta (`return`,
  // o mesmo consumo do job de todo outro veto do início do turno — lead em
  // handoff, conversa não elegível) e a mensagem continua visível na linha do
  // tempo da Central: o operador vê, responde à mão ou corrige o filtro na
  // tela. Regex quebrada, corpo sem texto ou nada a julgar ⇒ o turno SEGUE —
  // entrar de menos cala o cliente, e esta porta é a única que este gate
  // existe para não criar.
  if (
    job.kind === 'inbound_turn' &&
    agentConfig?.filtroDePalavraChave != null &&
    !agenteJaEngajado
  ) {
    const corposDoTurno =
      inboundsPendentes.length > 0
        ? inboundsPendentes
        : mensagemDoJob.trim() === ''
          ? []
          : [mensagemDoJob];
    if (!turnoDisparaNasMensagens(agentConfig.filtroDePalavraChave, corposDoTurno)) {
      log.info('turno pulado — mensagem fora do filtro de palavra-chave da versão publicada', {
        agent_id: agentConfig.agentId,
        agent_version_id: agentConfig.versionId,
        mensagens_pendentes: corposDoTurno.length,
      });
      return true;
    }
  }
  return false;
}

/**
 * Horário de funcionamento da versão publicada (spec da tela: TriggerEditor).
 * Vale SÓ para o turno inbound: a janela do lojista é sobre QUANDO ele atende
 * quem chega, e adiar por ela um follow-up já prometido ao lead atrasaria uma
 * promessa que não é dele. O que segura o follow-up é a janela anti-ban
 * acima (`pacing/engine.ts`), que vale para os dois.
 *
 * ⚠️ ORDEM: ela vem DEPOIS das detecções determinísticas e do filtro de
 * palavra-chave. Um pedido de humano ou um opt-out fora do horário é
 * tratado AGORA (aviso + passagem na Central), não às 8h — e uma mensagem
 * fora do filtro não recebe aviso de fora do horário nenhum: quem não entra
 * no agente não fala por ele.
 *
 * Adia, não descarta: o job volta a 'pending' na abertura, SEM consumir
 * attempts (`rescheduleJob`) — quem escreveu 22h é atendido às 8h. O throw é
 * o contrato de `JobSettledError`: o run já dispôs do job, main.ts no-opa.
 */
export async function adiarForaDoHorario(
  {
    pool,
    job,
    workerId,
    tenantId,
    leadId,
    conversationId,
    channelSessionId,
    agentConfig,
    clock,
    log,
  }: TurnoNoPortao,
  deps: { crmCfg: CrmEdgeConfig },
): Promise<void> {
  if (job.kind === 'inbound_turn' && agentConfig?.janelaDeAtendimento != null) {
    const janela = agentConfig.janelaDeAtendimento;
    const agora = clock();
    let esperaMs = msAteAJanelaAbrir(agentConfig.janelaDeAtendimento, agora);
    // NÃO ATENDER EM FERIADO NACIONAL (#3877, doc de decisão 316, alternativa A).
    // Opção do agente, DESLIGADA de fábrica: desligada, o feriado é dia comum e
    // nenhuma consulta extra acontece. Ligada, e com o calendário brasileiro
    // valendo para a organização (`lerFeriadoDoTurno` devolve `null` para país
    // fora do Brasil ou leitura que falhou — falha aberta), o feriado conta
    // como dia fechado: o turno espera a próxima abertura que não é feriado E
    // o aviso recebe o MESMO fato do dia, para os dois nunca discordarem.
    let feriadoHoje: boolean | undefined;
    if (agentConfig.naoAtenderEmFeriadoNacional === true) {
      const calendario = await lerFeriadoDoTurno(pool, tenantId, agora, janela.timezone, log);
      if (calendario !== null) {
        feriadoHoje = calendario.hoje;
        esperaMs = msAteAJanelaAbrirPulandoFeriado(janela, agora, (instante) =>
          ehFeriadoNacionalNoFuso(instante, janela.timezone),
        );
      }
    }
    if (esperaMs !== null) {
      // O AVISO DE FORA DO HORÁRIO (#1926) — ANTES do adiamento, para sair na
      // hora em que a mensagem chegou. É resposta a quem escreveu primeiro (o
      // pacing lê a janela `resposta*` e o aviso CONTA no ledger); as réguas de
      // opt-out, teto de envio e LGPD continuam valendo — a ordem e os vetores
      // moram em `aviso-fora-do-horario.ts`. Qualquer erro aqui só PERDE um
      // aviso: o turno é adiado de qualquer forma, e a resposta não pode morrer
      // por causa de um recado.
      try {
        const aviso = await enviaAvisoForaDoHorario(
          portasDeProducao(pool, deps.crmCfg.supabase, log),
          {
            organizationId: tenantId,
            conversationId,
            contactId: leadId,
            channelSessionId,
            texto: agentConfig.avisoForaDoHorario ?? null,
            // O texto de feriado nacional (#3877): opcional, e o módulo só o
            // usa quando o dia É feriado na organização — sem a chave, o
            // aviso é o de sempre, byte a byte.
            textoDeFeriado: agentConfig.avisoDeFeriadoForaDoHorario ?? null,
            janela: agentConfig.janelaDeAtendimento,
            agora,
            ehFeriadoNacional: feriadoHoje,
          },
        );
        log.info(
          aviso.enviar
            ? 'aviso de fora do horário enviado'
            : 'aviso de fora do horário não enviado',
          { motivo: aviso.enviar ? 'enviado' : aviso.motivo },
        );
      } catch (err) {
        log.warn('aviso de fora do horário falhou — o turno segue adiado para a abertura', {
          error: (err instanceof Error ? err.message : String(err)).slice(0, 200),
        });
      }
      await rescheduleJob(pool, job.id, workerId, {
        acquiredAt: carimboExigido(claimOfJob(job)),
        delayMs: esperaMs,
        reason:
          'fora do horário de funcionamento do agente — turno adiado para a abertura da janela',
      });
      log.info(
        'turno adiado — fora do horário de funcionamento configurado na versão publicada',
        {
          agent_id: agentConfig.agentId,
          espera_ms: esperaMs,
          janela: `${agentConfig.janelaDeAtendimento.start}-${agentConfig.janelaDeAtendimento.end}`,
          feriado_nacional_hoje: feriadoHoje ?? null,
        },
      );
      throw new JobSettledError(
        'fora do horário de funcionamento — job reagendado para a abertura da janela',
      );
    }
  }
}

/**
 * INTERVALO MÍNIMO ENTRE RESPOSTAS (#3940). O drain já adia o job pela pausa,
 * mas mede contra a resposta que existia QUANDO a mensagem chegou: a que chega
 * durante um turno em curso não pega carona (só há carona em job pending) e
 * nasce medida contra a resposta ANTERIOR. Aqui a régua é a mesma do drain
 * (`ultimaRespostaDaIa` + `runAfterComIntervalo`), medida de novo no turno,
 * depois das detecções determinísticas — um opt-out na pausa é tratado agora.
 * Adia como a janela acima: `rescheduleJob`, sem gastar tentativa, e o job
 * segue pending para as próximas mensagens entrarem de carona. Campo vazio ou
 * 0: nenhuma consulta. Falha da consulta degrada para "sem espera", como no drain.
 */
export async function adiarPeloIntervaloMinimo({
  pool,
  job,
  workerId,
  tenantId,
  conversationId,
  agentConfig,
  clock,
  log,
}: TurnoNoPortao): Promise<void> {
  const intervaloMs = intervaloEfetivo(agentConfig?.replyMinIntervalMs ?? null);
  if (job.kind === 'inbound_turn' && intervaloMs > 0) {
    let liberaEm: Date | undefined;
    try {
      const ultima = await ultimaRespostaDaIa(pool, {
        organizationId: tenantId,
        conversationId,
      });
      liberaEm = runAfterComIntervalo(undefined, ultima, intervaloMs, clock().getTime());
    } catch (err) {
      log.warn('não consegui medir o intervalo entre respostas — turno sem espera extra', {
        error: (err instanceof Error ? err.message : String(err)).slice(0, 160),
      });
    }
    if (liberaEm !== undefined) {
      const esperaMs = liberaEm.getTime() - clock().getTime();
      await rescheduleJob(pool, job.id, workerId, {
        acquiredAt: carimboExigido(claimOfJob(job)),
        delayMs: esperaMs,
        reason: 'intervalo mínimo entre respostas do agente — turno adiado',
      });
      log.info('turno adiado — intervalo mínimo entre respostas da versão publicada', {
        agent_id: agentConfig?.agentId,
        espera_ms: esperaMs,
      });
      throw new JobSettledError('intervalo mínimo entre respostas — job reagendado');
    }
  }
}
