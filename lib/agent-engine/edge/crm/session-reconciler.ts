/**
 * Watchdog de sessão (Fase 4A-2) — o pedaço do Vendaval que ficou de fora do
 * porte e cuja falta causou o incidente real das mensagens presas: o webhook
 * session.status se perde num restart e o espelho `channel_sessions` diverge do
 * WAHA real; como o envio exige WORKING no espelho, respostas ficam `queued`
 * para sempre.
 *
 * Três deveres, um tick:
 *   1. RECONCILIADOR: lê o status REAL das sessões na API do WAHA e corrige o
 *      espelho quando divergir (a fonte da verdade do status é o WAHA);
 *   2. RETOMA: sessão STOPPED que ainda é nossa (não arquivada) volta a subir.
 *      Restart de container, OOM e sono do Docker deixam a credencial no disco
 *      e a sessão parada — o envio exige WORKING, então inbound e auto-resposta
 *      morrem até alguém clicar Reconectar. FAILED não entra: pode ser banimento,
 *      e religar sozinho piora; SCAN_QR_CODE também não — tem gente no celular.
 *   3. REDRIVE: mensagens `sent_via in ('ai','automation','system')` presas em `queued` cuja sessão está
 *      WORKING são reenviadas pelo WAHA (com espaçamento anti-rajada) e marcadas
 *      `sent`. Só entra a linha que ESPERA (`queued_reason` carimbado, sem
 *      `external_id`), e o vigia a trava tirando o motivo antes de enviar: o
 *      envio em voo, o que saiu sem ser marcado e o que outro vigia levou não
 *      são reenviados (#6722) — e, desde 14/09/2026, o eco da mensagem reenviada não
 *      fica duplicado na conversa nem prende a mensagem em `queued` (ver
 *      `markRedriveSent` e `removeRedriveEcho`). Antes esta linha dizia "nunca
 *      duplicadas", e o eco provava o contrário.
 *
 * Regra dura nº 4 respeitada: message-plane nunca fala com o WAHA — este módulo
 * é o WATCHDOG (admin-plane), o único lugar do engine autorizado a falar com o
 * WAHA diretamente (o envio normal segue via sendMessageHandler).
 */
import type pg from 'pg';

import { canonicalWahaExternalId, chatIdFromWaMessageId, parseWahaMessageId, wahaEchoExternalIds } from '@/lib/waha/message-id';
import { chatIndividualDaMensagem, chatSegueNaFicha, telefoneDoDestino } from '@/lib/waha/ultima-recebida';
import { lerNumerosDeTeste, numeroPodeTestar, preGoLiveAtivo } from '@/lib/ai/elegibilidade/pre-go-live';
import { canalDesativado } from '@/lib/channels/desativado';
import {
  conversaEncerradaParaEnvioInstitucional,
  ehMensagemInstitucional,
} from '@/lib/messaging/modo-de-envio';
import {
  CHAVE_DO_VIGIA_DE_STARTING,
  decidirStartingPreso,
  estadoParaMetadata,
  lerEstadoDoVigia,
  limitesDoStartingPreso,
  temEstadoDoVigia,
  type EstadoDoVigiaDeStarting,
} from '@/lib/channels/starting-preso';

import type { Logger } from '../../obs/logger';

export interface WatchdogConfig {
  wahaBaseUrl: string;
  wahaApiKey: string;
  /** intervalo do tick (knob WATCHDOG_INTERVAL_MS) */
  intervalMs: number;
  /** idade mínima de uma queued para redrive — evita corrida com o insert do handler */
  redriveMinAgeMs: number;
  /** teto de redrives por tick (anti-rajada) */
  redriveBatchSize: number;
  /** espaçamento entre redrives (base + jitter) */
  redriveSpacingMs: number;
  /** prazo do `sendText` do redrive; padrão 15 s. Injetável para o teste do timeout (#6722) */
  redriveTimeoutMs?: number;
}

interface WahaSession {
  name: string;
  status: string;
}

/**
 * Só STOPPED: a credencial no disco ainda vale e o start a reaproveita.
 * FAILED pode ser banimento — religar sozinho é o que o vigia de saúde recusa.
 * SCAN_QR_CODE tem alguém no celular; STARTING já está subindo.
 */
export function deveRetomarSessao(status: string): boolean {
  return status.toUpperCase() === 'STOPPED';
}

async function startWahaSession(cfg: WatchdogConfig, name: string): Promise<boolean> {
  try {
    const res = await fetch(
      `${cfg.wahaBaseUrl}/api/sessions/${encodeURIComponent(name)}/start`,
      {
        method: 'POST',
        headers: { 'X-Api-Key': cfg.wahaApiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(15_000),
      },
    );
    // 422/409 = já está subindo ou WORKING — o efeito que queremos.
    return res.ok || res.status === 422 || res.status === 409;
  } catch {
    return false;
  }
}

async function fetchWahaSessions(cfg: WatchdogConfig): Promise<WahaSession[] | null> {
  try {
    const res = await fetch(`${cfg.wahaBaseUrl}/api/sessions?all=true`, {
      headers: { 'X-Api-Key': cfg.wahaApiKey },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as WahaSession[];
    return Array.isArray(data) ? data : null;
  } catch {
    return null; // WAHA fora: tick pula (transiente) — nunca derruba o worker
  }
}

/**
 * Para a sessão no transporte, SEM logout.
 *
 * É metade do restart manual que o operador faz em Conexões (stop + start):
 * `logout` descartaria a credencial e obrigaria a escanear o QR de novo — o
 * preço que ninguém quer pagar por uma trava que pode ceder no próximo start.
 * 404/409/422 contam como "já está parada", que é o efeito desejado.
 */
async function stopWahaSession(cfg: WatchdogConfig, name: string): Promise<boolean> {
  try {
    const res = await fetch(
      `${cfg.wahaBaseUrl}/api/sessions/${encodeURIComponent(name)}/stop`,
      {
        method: 'POST',
        headers: { 'X-Api-Key': cfg.wahaApiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(15_000),
      },
    );
    return res.ok || res.status === 404 || res.status === 409 || res.status === 422;
  } catch {
    return false;
  }
}

/**
 * Reinicia a sessão presa em `STARTING`: stop + start, como o botão Reconectar
 * no modo padrão.
 *
 * `start` sozinho não serve: o WAHA responde 422 para uma sessão que ele já
 * considera subindo, e é exatamente esse o estado do defeito — o `start` seria
 * aceito como sucesso sem mexer em nada, e o vigia mentiria para si mesmo a cada
 * tick. Parar primeiro é o que devolve ao transporte a chance de subir limpo.
 */
export async function restartWahaSession(cfg: WatchdogConfig, name: string): Promise<boolean> {
  if (!(await stopWahaSession(cfg, name))) return false;
  return startWahaSession(cfg, name);
}

/** Idade do status no espelho, ou `null` quando o carimbo não veio na leitura. */
export function idadeNoStatusEmMs(carimbo: unknown, agoraMs: number): number | null {
  if (carimbo === null || carimbo === undefined) return null;
  const ms =
    carimbo instanceof Date
      ? carimbo.getTime()
      : typeof carimbo === 'string'
        ? Date.parse(carimbo)
        : Number.NaN;
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, agoraMs - ms);
}

/**
 * Grava o contador do vigia em `channel_sessions.metadata`.
 *
 * `||` de jsonb e não escrita do blob inteiro: `metadata` é compartilhado com
 * `ai_gate`, `pre_go_live` e o resto, e sobrescrevê-lo apagaria configuração de
 * canal por causa de um contador.
 */
async function gravarEstadoDoVigia(
  pool: pg.Pool,
  ids: string[],
  estado: EstadoDoVigiaDeStarting,
  log: Logger,
): Promise<void> {
  if (ids.length === 0) return;
  try {
    await pool.query(
      `update channel_sessions
          set metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object($2::text, $3::jsonb)
        where id = any($1::uuid[])`,
      [ids, CHAVE_DO_VIGIA_DE_STARTING, JSON.stringify(estadoParaMetadata(estado))],
    );
  } catch (err) {
    // Sem contador o vigia não sabe onde parou; seguir sem gravar reiniciaria o
    // limite a cada tick. O tick não cai por isso, mas o operador precisa saber.
    log.warn('watchdog: não consegui gravar o contador do STARTING preso', {
      channel_session_ids: ids,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
    });
  }
}

/** Limpa o contador quando a sessão saiu de `STARTING` — o próximo episódio começa do zero. */
async function limparEstadoDoVigia(pool: pg.Pool, ids: string[], log: Logger): Promise<void> {
  if (ids.length === 0) return;
  try {
    await pool.query(
      `update channel_sessions
          set metadata = coalesce(metadata, '{}'::jsonb) - $2::text
        where id = any($1::uuid[]) and metadata ? $2::text`,
      [ids, CHAVE_DO_VIGIA_DE_STARTING],
    );
  } catch (err) {
    log.warn('watchdog: não consegui limpar o contador do STARTING preso', {
      channel_session_ids: ids,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
    });
  }
}

/** Corrige o espelho channel_sessions para o status REAL do WAHA e retoma STOPPED. */
export async function reconcileSessions(
  pool: pg.Pool,
  cfg: WatchdogConfig,
  log: Logger,
  signal?: AbortSignal,
): Promise<number> {
  if (signal?.aborted) return 0;
  const sessions = await fetchWahaSessions(cfg);
  if (sessions === null) {
    log.warn('watchdog: WAHA indisponível — tick de reconciliação pulado', {});
    return 0;
  }
  let fixed = 0;
  for (const s of sessions) {
    if (signal?.aborted) break;
    const wahaStatus = (s.status ?? '').toUpperCase();
    // Arquivada não é nossa: a exclusão desloga o aparelho. Uma sessão STOPPED
    // órfã no transporte não pode voltar a receber mensagem num canal que a UI
    // já não mostra.
    const { rows: nossas } = await pool.query<{
      id: string;
      status: string;
      last_status_change_at: Date | string | null;
      metadata: unknown;
    }>(
      // `to_jsonb(cs) ->> 'archived_at'` em vez de `cs.archived_at`, como em
      // `agent/followup-turn.ts:254` e pelo mesmo motivo: a coluna nasce na
      // migration 0106 e, num clone que subiu o código sem aplicá-la,
      // referenciá-la direto derruba o tick INTEIRO com 42703 — levando junto o
      // redrive das mensagens em fila, que roda depois desta função.
      `select cs.id, cs.status, cs.last_status_change_at, cs.metadata from channel_sessions cs
       where cs.waha_session_name = $1 and to_jsonb(cs) ->> 'archived_at' is null`,
      [s.name],
    );
    if (signal?.aborted) break;
    if (nossas.length === 0) continue;

    // ─── SESSÃO PRESA EM `STARTING` (#4870) ────────────────────────────────
    //
    // `STARTING` é o estado normal de todo boot e o estado do defeito quando não
    // sai dele: a sessão fica dias sem receber, e nada religa nem avisa. O
    // relógio é o `last_status_change_at` do espelho (sobrevive a deploy), o
    // prazo/intervalo/limite vêm de `starting-preso.ts` — o MESMO que o aviso de
    // saúde usa — e o contador mora em `metadata`.
    //
    // `WORKING` nunca entra aqui: a guarda é `wahaStatus === 'STARTING'`, e
    // `decidirStartingPreso` repete a checagem. Uma sessão conectada não pode
    // sofrer restart por este caminho hoje nem depois.
    if (wahaStatus === 'STARTING') {
      const agoraMs = Date.now();
      const estado = lerEstadoDoVigia(nossas[0]?.metadata);
      const decisao = decidirStartingPreso({
        status: wahaStatus,
        // O carimbo só mede o STARTING quando o espelho já está em STARTING: com o
        // espelho em outro status, ele é a idade DESSE status, e um boot recém-
        // -começado pareceria preso há dias.
        msNoStatus:
          nossas[0]?.status === 'STARTING'
            ? idadeNoStatusEmMs(nossas[0]?.last_status_change_at, agoraMs)
            : null,
        estado,
        agoraMs,
        limites: limitesDoStartingPreso(),
      });
      if (decisao.acao === 'reiniciar') {
        if (signal?.aborted) break;
        const reiniciou = await restartWahaSession(cfg, s.name);
        if (reiniciou) {
          await gravarEstadoDoVigia(
            pool,
            nossas.map((n) => n.id),
            { tentativas: decisao.tentativas, ultimoRestartEm: agoraMs, esgotado: false },
            log,
          );
          log.warn('watchdog: sessão presa em STARTING foi reiniciada', {
            waha_session: s.name,
            tentativa: decisao.tentativas,
          });
        }
      } else if (decisao.acao === 'esgotado' && decisao.avisarAgora) {
        await gravarEstadoDoVigia(
          pool,
          nossas.map((n) => n.id),
          { tentativas: decisao.tentativas, ultimoRestartEm: estado.ultimoRestartEm, esgotado: true },
          log,
        );
        // O aviso que o operador lê é o da Central, e ele sai pelo aviso de
        // saúde (`restartsEsgotados`). Este log é a prova no `.log` do worker.
        log.error('watchdog: sessão presa em STARTING estourou o limite de restarts', {
          waha_session: s.name,
          tentativas: decisao.tentativas,
        });
      }
    } else if (temEstadoDoVigia(nossas[0]?.metadata)) {
      // Saiu de `STARTING` (voltou a `WORKING`, caiu para `STOPPED`, virou
      // `FAILED`): o episódio acabou, e o próximo começa com o limite inteiro.
      await limparEstadoDoVigia(pool, nossas.map((n) => n.id), log);
    }

    let nextStatus = wahaStatus;
    if (deveRetomarSessao(wahaStatus)) {
      const started = await startWahaSession(cfg, s.name);
      if (started) {
        nextStatus = 'STARTING';
        // O info sai só quando o espelho REALMENTE muda (logo abaixo, no
        // `returning`). Aqui ele sairia a cada tick de 60 s enquanto a sessão
        // continuasse parada — 1440 linhas por dia repetindo a mesma boa
        // notícia é o caminho mais curto para o operador parar de ler o log.
      }
    }

    // ZERO LINHAS PARA ESCREVER NÃO É UMA ESCRITA (#3695). O `where` abaixo já
    // traz `status is distinct from $2`, então o banco devolvia 0 linhas — mas a
    // INSTRUÇÃO era emitida assim mesmo a cada tick de ~30 s (274 vezes em 2h19
    // medidas na issue), com parse, plano e varredura para não mudar nada. A
    // leitura acima já responde a mesma pergunta: `nossas` é EXATAMENTE o
    // conjunto que o `where` alcança (mesmo `waha_session_name`, mesmo
    // `archived_at is null`). O `is distinct from` continua no `where` como
    // trava de corrida: outra instância pode ter mudado a linha entre o select
    // e o update.

    if (nossas.every((nossa) => nossa.status === nextStatus)) continue;

    // Sem guarda de parada aqui: o start acima pode já ter religado a sessão, e
    // parar agora deixaria o transporte STARTING com o espelho ainda STOPPED.
    // O desligamento espera este laço antes de fechar o pool.
    const { rows } = await pool.query<{ id: string; status: string }>(
      `update channel_sessions
          set status = $2, last_status_change_at = now(), updated_at = now()
        where waha_session_name = $1
          and to_jsonb(channel_sessions) ->> 'archived_at' is null
          and status is distinct from $2
       returning id, status`,
      [s.name, nextStatus],
    );
    for (const row of rows) {
      fixed += 1;
      log.warn('watchdog: espelho de sessão reconciliado com o WAHA real', {
        channel_session_id: row.id,
        waha_session: s.name,
        status: nextStatus,
      });
    }
  }
  return fixed;
}

interface QueuedRow {
  id: string;
  organization_id: string;
  /** A limpeza do eco só procura na conversa da própria mensagem. */
  conversation_id: string;
  /** Ficha da mensagem: a regra do telefone extra parte dela. */
  contact_id: string | null;
  body: string | null;
  waha_session_name: string;
  wa_identity: string | null;
  wa_lid: string | null;
  phone_number: string | null;
  is_group: boolean;
  group_chat_id: string | null;
  /** O motivo da espera, devolvido à linha se o reenvio não sair (#6722). */
  queued_reason: string;
}

/**
 * chatId do WAHA a partir da identidade do contato — MESMA REGRA de
 * `resolveWahaChatId` (lib/waha/send.ts), e as duas precisam continuar iguais:
 * este caminho reenvia o que aquele deixou preso, e divergir aqui faria o
 * redrive mandar a mensagem para um endereço diferente do envio original.
 *
 * `wa_lid` na frente pelo motivo da 0122: `wa_identity` é GERADA com o telefone
 * antes do lid, então o contato @lid que ganhou número passa a bater na linha do
 * `phone:` e a conversa mudaria de canal no reenvio.
 *
 * `ultimoRecebido` é o chat da última mensagem recebida, só quando a ficha tem
 * telefone extra (`ultimaRecebidaDaFicha`). Vem logo depois do grupo, como em
 * `resolveWahaChatId`: sem isso o reenvio sairia pelo principal.
 */
function chatIdOf(m: QueuedRow, ultimoRecebido: string | null): string | null {
  if (m.is_group && m.group_chat_id) return m.group_chat_id;
  if (ultimoRecebido) return ultimoRecebido;
  if (m.wa_lid) return `${m.wa_lid}@lid`;
  if (m.wa_identity?.startsWith('lid:')) return `${m.wa_identity.slice(4)}@lid`;
  if (m.wa_identity?.startsWith('phone:+')) return `${m.wa_identity.slice(7)}@c.us`;
  if (m.phone_number) return `${m.phone_number.replace('+', '')}@c.us`;
  return null;
}

/**
 * O chat da última mensagem RECEBIDA da conversa, quando a ficha tem telefone
 * extra. MESMA REGRA de `chatIdDaUltimaRecebida` (lib/waha/ultima-recebida.ts),
 * em SQL, porque este processo tem só o `pg` cru. Ficha sem extra devolve null
 * depois de UMA consulta barata e a regra de sempre segue.
 *
 * Qualquer erro vira null com `warn`: o reenvio não pode parar por isso.
 */
async function ultimaRecebidaDaFicha(
  pool: pg.Pool,
  m: QueuedRow,
  log: Logger,
): Promise<string | null> {
  if (m.is_group || !m.contact_id) return null;
  try {
    const { rows: extras } = await pool.query<{ phone_number: string }>(
      `select phone_number from contact_phones
       where organization_id = $1 and contact_id = $2`,
      [m.organization_id, m.contact_id],
    );
    if (extras.length === 0) return null;
    const { rows: recebidas } = await pool.query<{ external_id: string | null }>(
      `select external_id from messages
       where organization_id = $1 and conversation_id = $2
         and direction = 'inbound' and external_id is not null
       order by created_at desc
       limit 1`,
      [m.organization_id, m.conversation_id],
    );
    const externalId = recebidas[0]?.external_id;
    if (!externalId) return null;
    const chat = chatIndividualDaMensagem(chatIdFromWaMessageId(externalId));
    if (!chat) return null;
    return chatSegueNaFicha(chat, [m.phone_number, ...extras.map((e) => e.phone_number)]) ? chat : null;
  } catch (err) {
    // Só a organização no log: o chat e o contato carregam telefone.
    log.warn('watchdog: endereço da última recebida indisponível; segue pela regra de hoje', {
      organization_id: m.organization_id,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
    });
    return null;
  }
}

/**
 * Marca `sent` a mensagem que o WAHA acabou de aceitar.
 *
 * O id é gravado na FORMA CANÔNICA, a mesma que o eco grava
 * (`canonicalWahaExternalId`: a cauda em conversa individual, desde o #1855; o
 * id intacto em grupo): só assim o `unique (organization_id, external_id)`
 * enxerga a colisão e devolve `23505`. No NOWEB a resposta de envio já é a cauda e nada
 * muda; no WEBJS ela vem como `_serialized` e, gravada aqui, nunca colidia com
 * o eco — a segunda linha nascia sem que este tratamento chegasse a rodar.
 *
 * Devolve `true` quando o id NÃO pôde ser gravado porque o eco dela já o ocupa.
 * Antes, essa recusa caía no `catch` do laço como "erro transiente — mantida
 * queued", e o cliente recebia a mesma mensagem de novo a cada tick — a
 * armadilha medida na issue #196 do DeskcommCRM. Aqui a mensagem sai `sent` sem
 * o id, e quem o grava é `stampExternalIdAfterEcho`, depois que o eco sai.
 *
 * Qualquer outro erro sobe como antes: sem conseguir escrever no banco, não há
 * como marcar nada daqui.
 */
async function markRedriveSent(
  pool: pg.Pool,
  m: QueuedRow,
  externalId: string | null,
): Promise<boolean> {
  const canonico = externalId === null ? null : canonicalWahaExternalId(externalId);
  try {
    await pool.query(
      `update messages
       set status = 'sent', ack = 0,
           external_id = coalesce($2, external_id),
           metadata = metadata || '{"redrive":"watchdog"}'::jsonb
       where id = $1 and organization_id = $3 and status = 'queued'`,
      [m.id, canonico, m.organization_id],
    );
    return false;
  } catch (err) {
    if ((err as { code?: unknown }).code !== '23505') throw err;
    await pool.query(
      `update messages
       set status = 'sent', ack = 0,
           metadata = metadata || '{"redrive":"watchdog"}'::jsonb
       where id = $1 and organization_id = $2 and status = 'queued'`,
      [m.id, m.organization_id],
    );
    return true;
  }
}

/**
 * Apaga a linha que o webhook criou para o eco desta mensagem reenviada.
 *
 * O escopo é o mesmo, e deliberadamente estreito, da limpeza do envio normal:
 * mesma organização, mesma conversa, só o que veio do celular
 * (`external_device`) e nunca a própria linha. O id cru do WhatsApp pode colidir
 * entre mensagens diferentes; restringir à conversa mantém o estrago de uma
 * colisão no único lugar onde ela seria de fato esta mensagem.
 *
 * BLINDADO: a mensagem já saiu e já está `sent`. Não conseguir apagar deixa a
 * duplicata na tela, que é o mundo de antes desta função — deixar a exceção
 * subir faria o laço registrar como falha uma entrega que deu certo.
 */
async function removeRedriveEcho(
  pool: pg.Pool,
  m: QueuedRow,
  externalId: string,
  chatId: string,
  log: Logger,
): Promise<void> {
  try {
    await pool.query(
      `delete from messages
       where organization_id = $1
         and conversation_id = $2
         and sent_via = 'external_device'
         and external_id = any($3::text[])
         and id <> $4`,
      [m.organization_id, m.conversation_id, wahaEchoExternalIds(externalId, chatId), m.id],
    );
  } catch (err) {
    log.warn('watchdog: não consegui remover o eco da mensagem reenviada', {
      message_id: m.id,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
    });
  }
}

/**
 * Grava o id que o eco ocupava, agora que o eco saiu.
 *
 * Sem o id, o `message.ack` do webhook nunca encontra a linha e a mensagem trava
 * em `sent`: sem entregue, sem lida. `external_id is null` garante que isto nunca
 * sobrescreve um id que outro caminho já gravou.
 *
 * A FORMA É A CANÔNICA (`canonicalWahaExternalId`) pela mesma razão do carimbo
 * do envio: é a string que o eco grava, e só gravando a MESMA string é que o
 * `unique (organization_id, external_id)` recusa uma segunda linha quando outro
 * eco entra aqui. No NOWEB o id do envio já era a cauda — nada muda; no WEBJS o
 * `_serialized` gravado aqui nunca colidia com o eco.
 *
 * BLINDADO pelo mesmo motivo de `removeRedriveEcho`. Se o eco não saiu (a remoção
 * falhou), o unique recusa de novo e a mensagem fica `sent` sem id: sem ack e com
 * a duplicata na tela — mas sem reenvio.
 */
async function stampExternalIdAfterEcho(
  pool: pg.Pool,
  m: QueuedRow,
  externalId: string,
  log: Logger,
): Promise<void> {
  try {
    await pool.query(
      `update messages set external_id = $2
       where id = $1 and organization_id = $3 and external_id is null`,
      [m.id, canonicalWahaExternalId(externalId), m.organization_id],
    );
  } catch (err) {
    log.warn('watchdog: mensagem reenviada ficou sem id — o eco ainda o ocupa', {
      message_id: m.id,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
    });
  }
}

/**
 * Desfaz a trava de `redriveQueued` quando o envio NÃO saiu: repõe o motivo e a
 * linha volta a esperar o próximo tique. Só enquanto ela ainda é `queued`.
 *
 * BLINDADO: se a escrita falhar, a linha fica `queued` sem motivo — o vigia não
 * a pega mais e o `recover-stuck-messages` a mostra na Central. Não sair é o
 * desfecho que a doutrina aceita; sair duas vezes, não (#6722).
 */
async function devolverAFila(pool: pg.Pool, m: QueuedRow, log: Logger): Promise<void> {
  try {
    await pool.query(
      `update messages set metadata = metadata || jsonb_build_object('queued_reason', $3::text)
       where id = $1 and organization_id = $2 and status = 'queued'`,
      [m.id, m.organization_id, m.queued_reason],
    );
  } catch (err) {
    log.warn('watchdog: a mensagem não saiu e não voltou à fila — fica para a Central', {
      message_id: m.id,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 120),
    });
  }
}

/**
 * Erro de conexão que PROVA que o pedido não chegou ao provedor: recusado ou
 * sem nome resolvido. Timeout e reset depois de conectar não provam nada — o
 * WAHA pode ter recebido e mandado (#6722).
 */
const SEM_CONEXAO = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);
function pedidoNaoChegou(err: unknown): boolean {
  const causa: unknown = err instanceof Error ? err.cause : undefined;
  const code = typeof causa === 'object' && causa !== null && 'code' in causa ? causa.code : undefined;
  return typeof code === 'string' && SEM_CONEXAO.has(code);
}

/**
 * Reenvia mensagens AI presas em queued com sessão WORKING.
 *
 * `signal` é o do desligamento (#2823) e é OPCIONAL: sem ele o lote anda inteiro
 * como andava antes. Com ele, o laço PARA ENTRE itens — nunca cancela um envio
 * já iniciado. Um `fetch` em voo termina e grava o recibo (`markRedriveSent`);
 * o que é recusado é abrir o PRÓXIMO item com o processo já de saída, que era o
 * caminho para o lote inteiro segurar o shutdown.
 */
export async function redriveQueued(
  pool: pg.Pool,
  cfg: WatchdogConfig,
  log: Logger,
  signal?: AbortSignal,
): Promise<number> {
  const { rows } = await pool.query<QueuedRow>(
    `select m.id, m.organization_id, m.conversation_id, m.contact_id, m.body, s.waha_session_name,
            c.wa_identity, c.wa_lid, c.phone_number, v.is_group, v.group_chat_id,
            m.metadata->>'queued_reason' as queued_reason
     from messages m
     join channel_sessions s on s.id = m.channel_session_id and s.organization_id = m.organization_id
     join conversations v on v.id = m.conversation_id and v.organization_id = m.organization_id
     join contacts c on c.id = m.contact_id and c.organization_id = m.organization_id
     where m.sent_via in ('ai', 'automation', 'system') and m.status = 'queued'
       and s.status = 'WORKING'
       and c.is_blocked = false
       -- ─── Só as sessões que ESTE resgate consegue alcançar ───────────────
       --
       -- Este worker fala um transporte só, direto, e não resolve adapter: ele
       -- e processo separado, com pg cru, sem o seam. Sem este filtro a
       -- consulta trazia mensagem de QUALQUER canal e postava com
       -- session nula — a coluna e nula fora deste transporte. Na melhor
       -- hipótese o provedor recusa e a mensagem fica presa para sempre com um
       -- warn por tique; na pior, um envio sai pelo número errado.
       --
       -- Deixar de fora NÃO é resolver: é parar de fazer a coisa errada. Quem
       -- conta as que ficaram sem resgate é o bloco logo abaixo — silêncio aqui
       -- é o que fez este defeito durar.
       and s.waha_session_name is not null
       -- ─── Só a linha que ESPERA, nunca a que está saindo (#6722) ─────────
       --
       -- O envio normal grava 'queued', chama o provedor e só depois marca
       -- 'sent'. Sem motivo carimbado, a linha é um PRIMEIRO envio em voo — ou
       -- que saiu e não foi marcado —, e reenviá-la é mandar duas vezes. Quem a
       -- deixa parada de propósito sem chamar o provedor carimba queued_reason.
       -- Com external_id o provedor já a aceitou.
       -- LIMITE: vale só para o primeiro envio. O replay do handler
       -- (send-ledger → messages/_handler) reenvia a linha 'queued' com o mesmo
       -- id SEM tirar o motivo, e ela segue elegível aqui com esse envio no ar.
       -- Vigia e replay ainda podem colidir — aberto, já existia na main.
       and m.metadata->>'queued_reason' is not null
       and m.external_id is null
       and m.created_at < now() - make_interval(secs => $1 / 1000.0)
     order by m.created_at
     limit $2`,
    [cfg.redriveMinAgeMs, cfg.redriveBatchSize],
  );

  // As que este resgate NÃO alcança. Não são reenviadas daqui — enviar em dobro
  // é pior que não enviar, e este processo não tem como saber se o outro
  // caminho já mandou. O que elas não podem continuar sendo é INVISÍVEIS.
  const { rows: foraDoAlcance } = await pool.query<{ n: string }>(
    `select count(*)::text as n
     from messages m
     join channel_sessions s on s.id = m.channel_session_id
     where m.sent_via in ('ai', 'automation', 'system') and m.status = 'queued'
       and s.status = 'WORKING'
       and s.waha_session_name is null
       and m.created_at < now() - make_interval(secs => $1 / 1000.0)`,
    [cfg.redriveMinAgeMs],
  );
  const presas = Number(foraDoAlcance[0]?.n ?? '0');
  if (presas > 0) {
    log.warn('watchdog: mensagens presas em canal que este resgate não alcança', {
      quantidade: presas,
    });
  }

  let sent = 0;
  for (const m of rows) {
    // PARA ENTRE itens (#2823): o shutdown não pode herdar o lote inteiro, mas
    // também não se vira contra quem já saiu — quem está em voo termina e grava
    // o recibo; só o próximo item é recusado, e a mensagem recusada continua
    // `queued` para o tique do processo que subir depois.
    if (signal?.aborted) break;
    const ultimoRecebido = await ultimaRecebidaDaFicha(pool, m, log);
    const chatId = chatIdOf(m, ultimoRecebido);
    if (chatId === null || m.body === null) {
      log.warn('watchdog: queued sem destino/corpo — pulada', { message_id: m.id });
      continue;
    }
    // `jaSaiu` separa os dois desfechos que o `catch` de baixo confundia: a
    // mensagem que nunca saiu (reenviar é certo) e a que JÁ chegou ao cliente
    // (reenviar é mandar duas vezes). Declarado FORA do `try` porque é lá que o
    // `catch` o lê — dentro, ele não existiria para o tratamento do erro, e foi
    // exatamente isso que o `pnpm typecheck` pegou na primeira versão deste
    // conserto (TS2304: Cannot find name 'jaSaiu').
    let jaSaiu = false;
    // Só quem TRAVOU devolve: repor o motivo numa linha que outro vigia levou
    // seria armá-la para um terceiro envio.
    let travou = false;
    // A partir do `fetch` o pedido pode ter chegado ao WAHA: só volta à fila
    // com prova de que não chegou (#6722).
    let chamouProvedor = false;
    try {
      // A lista pode mudar enquanto a mensagem espera ou entre itens do lote.
      // Este redrive fala direto com o WAHA, portanto também precisa da guarda
      // do sink. Falha de leitura cai no catch e NÃO envia.
      const { rows: acesso } = await pool.query<{
        metadata: unknown;
        phone_number: string | null;
        operante: boolean;
        conversation_status?: string | null;
        message_metadata?: unknown;
      }>(
        // A TRAVA (#6722): tirar o motivo É o claim, atômico no UPDATE — o mesmo
        // de `reenvio-desacelerado.handler.ts`. Só um vigia leva a linha; o
        // outro lê zero linhas e segue. Não passa por `sending`: o
        // `recover-stuck-messages` falha `sending` pela idade de `created_at`, e
        // a linha que esperou o canal já nasce velha — ele a marcaria `failed`
        // com o envio no ar. Se o envio não sair, `devolverAFila` repõe o motivo.
        `with travada as (
           update messages m set metadata = m.metadata - 'queued_reason'
           where m.id = $1 and m.organization_id = $2 and m.status = 'queued'
             and m.external_id is null and m.metadata->>'queued_reason' is not null
           returning m.id, m.organization_id, m.channel_session_id, m.contact_id, m.conversation_id, m.metadata
         )
         select s.metadata, c.phone_number, public.fn_org_operante(m.organization_id) as operante,
                v.status as conversation_status, m.metadata as message_metadata
         from travada m
         join channel_sessions s on s.id = m.channel_session_id and s.organization_id = m.organization_id
         join contacts c on c.id = m.contact_id and c.organization_id = m.organization_id
         join conversations v on v.id = m.conversation_id and v.organization_id = m.organization_id`,
        [m.id, m.organization_id],
      );
      // ABORT DURANTE a espera de elegibilidade (#2823): a releitura terminou e
      // NADA foi enviado ainda, então parar aqui não larga envio no meio — é a
      // mesma "para entre itens", no ponto em que o item ainda é barato de
      // recusar. Sem esta linha o `fetch` de baixo rodava com o processo já de
      // saída, e o lote continuaria até o fim.
      travou = acesso.length > 0;
      if (signal?.aborted) {
        if (travou) await devolverAFila(pool, m, log);
        break;
      }
      const atual = acesso[0];
      if (!atual) continue;
      if (
        ehMensagemInstitucional(atual.message_metadata) &&
        conversaEncerradaParaEnvioInstitucional(atual.conversation_status)
      ) {
        await pool.query(
          `update messages set status = 'failed', error_code = 'conversation_closed',
             error_message = 'Envio institucional bloqueado: a conversa foi encerrada.'
           where id = $1 and organization_id = $2 and status = 'queued'`,
          [m.id, m.organization_id],
        );
        log.info('watchdog: reenvio institucional bloqueado — conversa encerrada', { message_id: m.id });
        continue;
      }
      // Organização parada não fala: o resgate direto ao WAHA não pode ser a
      // porta dos fundos da suspensão. Mesmo desfecho que a suspensão grava.
      if (atual.operante !== true) {
        await pool.query(
          `update messages set status = 'failed', error_code = 'org_suspensa',
             error_message = 'Envio automático bloqueado: a organização está suspensa.'
           where id = $1 and organization_id = $2 and status = 'queued'`,
          [m.id, m.organization_id],
        );
        log.info('watchdog: reenvio bloqueado — organização não operante', { message_id: m.id });
        continue;
      }
      // Canal PAUSADO pelo operador: a fila de antes da pausa não sai por aqui.
      // `failed` e não `queued`, o mesmo desfecho que o `messages/_handler`
      // grava: deixá-la na fila faria o resgate mandar tudo de uma vez quando o
      // operador retomasse o canal.
      if (canalDesativado(atual.metadata)) {
        await pool.query(
          `update messages set status = 'failed', error_code = 'channel_disabled',
             error_message = 'Este canal está desativado. Reative-o na Central de Conexões para voltar a enviar.'
           where id = $1 and organization_id = $2 and status = 'queued'`,
          [m.id, m.organization_id],
        );
        log.info('watchdog: reenvio bloqueado — canal pausado', { message_id: m.id });
        continue;
      }
      // A lista vale para o destino do reenvio (`chatId`), não só para o principal.
      const telefoneConferido = ultimoRecebido
        ? telefoneDoDestino(ultimoRecebido, { phoneNumber: atual.phone_number, waLid: m.wa_lid })
        : atual.phone_number;
      if (preGoLiveAtivo(atual.metadata) && !numeroPodeTestar(telefoneConferido ?? '', lerNumerosDeTeste(atual.metadata))) {
        await pool.query(
          `update messages set status = 'failed', error_code = 'pre_go_live',
             error_message = 'Envio automático bloqueado pelo modo de teste do canal.'
           where id = $1 and organization_id = $2 and status = 'queued'`,
          [m.id, m.organization_id],
        );
        log.info('watchdog: reenvio bloqueado pelo modo de teste', { message_id: m.id });
        continue;
      }
      chamouProvedor = true;
      const res = await fetch(`${cfg.wahaBaseUrl}/api/sendText`, {
        method: 'POST',
        headers: { 'X-Api-Key': cfg.wahaApiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: m.waha_session_name, chatId, text: m.body }),
        signal: AbortSignal.timeout(cfg.redriveTimeoutMs ?? 15_000),
      });
      if (!res.ok) {
        // 502/504: o gateway pode ter repassado o pedido ao WAHA e perdido a
        // resposta. Ambíguo, então não volta à fila (#6722).
        const ambiguo = res.status === 502 || res.status === 504;
        log.warn(
          ambiguo
            ? 'watchdog: redrive sem resposta do WAHA — pode ter saído, fica para a Central'
            : 'watchdog: redrive falhou no WAHA — mantida queued para o próximo tick',
          { message_id: m.id, status_code: res.status },
        );
        if (!ambiguo) await devolverAFila(pool, m, log);
        continue;
      }
      jaSaiu = true;
      const data = (await res.json().catch(() => null)) as unknown;
      const externalId = parseWahaMessageId(data);
      // Daqui em diante a mensagem JÁ SAIU para o cliente. Devolvê-la a `queued`
      // é o pior desfecho possível: o `catch` de baixo a trata como falha
      // transiente e o próximo tick a manda de novo — a cada tick, sem limite.
      const idTakenByEcho = await markRedriveSent(pool, m, externalId);
      if (externalId !== null) {
        // O eco desta mensagem pode ter chegado pelo webhook ANTES de a linha
        // acima gravar o id: não casou com nada e virou uma segunda linha com a
        // mesma frase. Mesma limpeza que o envio normal faz
        // (`removerEcoDoProprioEnvio` em `app/api/v1/messages/_handler.ts`), com
        // a mesma lista de ids.
        await removeRedriveEcho(pool, m, externalId, chatId, log);
        if (idTakenByEcho) await stampExternalIdAfterEcho(pool, m, externalId, log);
      }
      sent += 1;
      log.info('watchdog: mensagem presa reenviada', { message_id: m.id, has_external_id: externalId !== null });
    } catch (err) {
      const erro = (err instanceof Error ? err.message : String(err)).slice(0, 120);
      if (jaSaiu) {
        // O comentário acima promete que a mensagem que já saiu não volta para
        // `queued`. A promessa vale para o `23505` (tratado em
        // `markRedriveSent`) e NÃO vale para qualquer outra falha de banco: ali
        // a linha continua `queued` e o próximo tick reenvia ao cliente uma
        // mensagem que ele já recebeu. Não há como consertar daqui — se o banco
        // não aceita escrita, nenhuma marcação passa —, então o mínimo honesto é
        // não chamar isso de transiente e dizer, no nível certo, o que está em
        // risco.
        log.error('watchdog: a mensagem SAIU para o cliente e o banco não registrou — o próximo tick pode reenviar', {
          message_id: m.id,
          error: erro,
        });
      } else if (chamouProvedor && !pedidoNaoChegou(err)) {
        // Timeout ou reset depois de conectar: o WAHA pode ter recebido. Sem
        // motivo a linha não volta ao vigia; o `recover-stuck-messages` a leva à
        // Central (#6722).
        log.warn('watchdog: redrive sem resposta do WAHA — pode ter saído, fica para a Central', {
          message_id: m.id,
          error: erro,
        });
      } else {
        log.warn('watchdog: redrive com erro transiente — mantida queued', {
          message_id: m.id,
          error: erro,
        });
        if (travou) await devolverAFila(pool, m, log);
      }
    }
    // Espaçamento anti-rajada entre reenvios. ABORTÁVEL (#2823): dormir o
    // intervalo inteiro com o processo já de saída é o shutdown herdando o ritmo
    // do anti-rajada. O ouvinte é REMOVIDO no fim de cada espera, como no laço do
    // drain — sem isso cada item deixa um ouvinte morto no mesmo signal.
    await new Promise<void>((resolve) => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      const finish = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, cfg.redriveSpacingMs + Math.random() * cfg.redriveSpacingMs);
      signal?.addEventListener('abort', finish, { once: true });
    });
  }
  return sent;
}

/** Loop do watchdog — reconcilia e redrive a cada tick; erro nunca derruba o worker. */
export async function runSessionWatchdogLoop(
  pool: pg.Pool,
  cfg: WatchdogConfig,
  log: Logger,
  signal: AbortSignal,
): Promise<void> {
  while (!signal.aborted) {
    try {
      const fixed = await reconcileSessions(pool, cfg, log, signal);
      // (a) o abort pode ter chegado DURANTE o tick: sem esta linha o redrive
      // abaixo abriria um lote NOVO com o processo já de saída.
      if (signal.aborted) break;
      const redriven = await redriveQueued(pool, cfg, log, signal);
      if (fixed + redriven > 0) {
        log.info('watchdog: tick com ação', { reconciled: fixed, redriven });
      }
    } catch (err) {
      log.error('watchdog: tick falhou', {
        error: (err instanceof Error ? err.message : String(err)).slice(0, 200),
      });
    }
    // (a) DEPOIS de cada await e ANTES da espera (#2823): o `addEventListener`
    // de um signal JÁ abortado nunca dispara (o `abort` aconteceu antes), então
    // entrar aqui com o sinal dado faria o laço dormir os 60 s do tick — e o
    // `shutdown` do worker espera este promise ANTES de começar o próprio prazo,
    // herdando o atraso inteiro no `docker stop`.
    if (signal.aborted) break;
    await new Promise<void>((resolve) => {
      // O ouvinte é REMOVIDO no fim de cada espera, como no laço do drain: sem
      // isso um worker de dias acumula um ouvinte morto por tick no mesmo
      // AbortSignal — vazamento que não aparece como erro, só como memória.
      const finish = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, cfg.intervalMs);
      signal.addEventListener('abort', finish, { once: true });
    });
  }
}
