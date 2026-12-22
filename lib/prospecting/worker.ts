import { randomUUID } from "node:crypto";
import { audit } from "@/lib/audit";
import type pg from "pg";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { loadChannelKnobs, loadPacingState, recordSend } from "@/lib/agent-engine/pacing/store";
import {
  dayStartInTz,
  decidePacing,
  janelaDeProspeccaoAberta,
  proximaAberturaDaProspeccao,
} from "@/lib/agent-engine/pacing/engine";
import { gerarAbordagemDeFormulario } from "@/lib/agent-engine/agent/abordagem-de-formulario";
import { llmEdgeConfigFromEnv } from "@/lib/agent-engine/edge/llm/credentials";
import { assertServiceBoundarySupabase } from "@/lib/atendimento/origem";
import { corpoDaPrimeiraMensagem, saidaVaiNaPrimeiraMensagem } from "./saida-da-abordagem";
import { splitForSend } from "@/lib/agent-engine/agent/split-message";
import type { Message } from "@/lib/types/messaging";
import {
  proximoEnvioDaEsteiraFria,
  tetoDiarioDaEsteiraFria,
} from "./ritmo-da-esteira-fria";
import { parseServiceBoundary } from "@/lib/atendimento/fronteira";
import { autorizarContatoParaIA } from "@/lib/ai/elegibilidade/autorizacao";
import { decidirPreGoLiveDoCanalViaSupabase } from "@/lib/ai/elegibilidade/consulta-pre-go-live";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  assertProspectingContinuation,
  assertProspectingDelivery,
  vetoDoContatoAntesDaVaga,
} from "./guard";
import { entradasDaAbordagem, estrategiaDoCandidato } from "./estrategia-site";
import {
  INTERVALO_MINIMO_ENTRE_TENTATIVAS_MIN,
  LIMITE_TENTATIVAS,
  siteEfetivo,
} from "./site-efetivo";
import { previaAprovadaDoAgente, previaDoAgente } from "./previa";
import { blocoVozVendedor, personalizacaoDaOrganizacao } from "./personalizar";
import { campaignConfigSchema, type OfertaDaCampanha } from "./schema";
import { prepararCandidatos } from "./preparo";
import { provedoresQueConferemNumero } from "@/lib/channels";
import { empresasComModuloDesligado, moduloLigado } from "@/lib/instalacao/modulos";
import { CanalReconectandoError, ProspectingError } from "./provider";
import { mensagemDaRecusaDoCanal } from "./motivo-da-pausa";
import { canalDaCampanha } from "./canal-da-campanha";
import {
  janelaDa,
  janelaDaCampanhaAberta,
  pausarCampanhasForaDaJanela,
  proximaAberturaDaJanelaDaCampanha,
  retomarCampanhasNaJanela,
} from "./janela-da-campanha";
import { fusoUtilizavel } from "@/lib/tempo/fusos";
// O carimbo do pedido da prospecção: `prospecting:` — nunca `rule:` (#3072).
import { pedidoDaProspeccao } from "./pedido-da-prospeccao";
import {
  abordagensComMidiaDesde,
  prepararMidiaDaAbordagem,
  TETO_DE_LEGENDA,
  TETO_DIARIO_DE_MIDIA_POR_NUMERO,
} from "./midia-da-abordagem";
import { OrgNaoOperanteError } from "@/lib/organizacao/operante";
import {
  withProspectingLock,
  synchronizeSearch,
  validateConfig,
  prepararCandidatoNoEnvio,
  MSG_CANAL_DESCONECTADO,
  type Campaign,
  type Candidate,
} from "./store";

/**
 * Teto de mensagens FÍSICAS da abordagem fria — o mesmo do turno de conversa
 * (`MAX_SENDS_PER_TURN`, padrão 3, em `lib/agent-engine/env.ts`), que desde o
 * #1724 vale também para as bolhas. O que passar dele segue junto na última
 * bolha (`splitForSend`). Constante local, e não import de `inbound-turn.ts`:
 * aquilo puxaria o motor de turno inteiro para a rota de cron da prospecção.
 * ponytail: não lê o env; se o operador mexer em MAX_SENDS_PER_TURN, a fria segue em 3.
 */
const TETO_DE_BOLHAS_DA_ABORDAGEM = 3;

/**
 * TETO DO ADIAMENTO DA RECONEXÃO (issue #3073) — quanto tempo a campanha pode
 * esperar o canal voltar ao `WORKING` antes de a espera virar PAUSA.
 *
 * A régua é `prospecting_campaigns.channel_down_since`: gravado a partir da
 * PRIMEIRA vez que a campanha viu o canal fora (`coalesce(channel_down_since,
 * now())`) e zerado quando ela o vê em `WORKING`. Conta, portanto, desde o
 * PRIMEIRO adiamento desta espera (até um tick depois do último `WORKING` que o
 * tick observou). O relógio do PRÓPRIO canal
 * (`channel_sessions.last_status_change_at`) NÃO serve: ele reinicia a cada
 * TRANSIÇÃO de status (#5522), então um canal que alterna `STARTING`↔`STOPPED`
 * reiniciaria a contagem a cada volta.
 *
 * 30 minutos, e o número sai da cadência MEDIDA da campanha, não do gosto:
 * - o tick roda a cada minuto (`docs/features/prospeccao-nativa.md`) e o passo do
 *   adiamento é de 1 minuto (`CanalReconectandoError.retomarEmMs`), então 30 é o
 *   30º adiamento;
 * - é 2× o intervalo padrão entre envios (`interval_minutes`, default 15): duas
 *   vagas perdidas já é a campanha "Ativa" sem fazer o trabalho dela;
 * - é ~180× a queda de SEGUNDOS que abriu a issue — uma reconexão normal não
 *   chega perto, e o teto não regride ao defeito de pausar por um soluço;
 * - o vigia religa `STOPPED` em ≤60 s (`WATCHDOG_INTERVAL_MS`, default em
 *   `lib/agent-engine/env.ts`), então 30 min fora do ar é a sessão GENUINAMENTE
 *   presa — e `STARTING` preso não gera aviso de saúde nenhum
 *   (`lib/channels/health.ts`): a pausa, com o motivo no cartão da campanha, é o
 *   único sinal que sobra;
 * - e é 1/4 das 2h dos dois casos de teste do mantenedor, então os dois pausam
 *   com folga.
 *
 * Pausar é reversível num clique ("Retomar fila") e a campanha pausada diz o
 * motivo; seguir "Ativa" sem enviar não diz nada a ninguém.
 */
export const TETO_DO_ADIAMENTO_MS = 30 * 60_000;

/**
 * O FUSO DA JANELA DA CAMPANHA é o da ORGANIZAÇÃO (#4830) — não o do número.
 *
 * Quem opera pensa no horário da empresa ("de manhã é 7h às 12h"), e a
 * `organizations.timezone` é a régua que o resto do produto já usa para
 * "hoje". A coluna não tem CHECK: `fusoUtilizavel` degrada para o padrão em vez
 * de lançar — a mesma doutrina de `lib/propostas/data-no-fuso.ts`.
 */
async function fusoDaOrganizacaoNoBanco(db: pg.PoolClient, org: string): Promise<string> {
  const { rows } = await db.query<{ timezone: string | null }>(
    "select timezone from organizations where id=$1",
    [org],
  );
  return fusoUtilizavel(rows[0]?.timezone);
}

export async function sendNextCandidate(
  pool: pg.Pool,
  db: pg.PoolClient,
  admin: SupabaseClient,
  c: Campaign,
  /**
   * A pausa ENTRE bolhas, injetável para o teste (mesmo expediente do `sleep`
   * do turno). Bolhas são mensagens FÍSICAS no mesmo número: saírem no mesmo
   * milissegundo é a cadência de robô que a detecção de automação procura, e o
   * ritmo do número (`throttle_ms` + `jitter_max_ms`, 0010) já existe para
   * isto. Só entre bolhas — a primeira sai já.
   */
  dormir: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms)),
) {
  const cfgLida = campaignConfigSchema.parse(c.config);
  // A coluna `sem_rodape` (migration 9778) e o `config` guardam o mesmo
  // interruptor; qualquer um ligado tira o rodapé da campanha.
  const cfg = c.sem_rodape === true ? { ...cfgLida, sem_rodape: true } : cfgLida;
  // O NÚMERO da campanha: coluna (fonte da verdade desde a 9221) e `config`
  // têm de dizer o MESMO número. Divergência é estado impossível de propósito
  // (o `start` e o `resume` gravam os dois juntos): seguir com um dos dois
  // mandaria por um número e contaria o teto em outro — a conta do aquecimento
  // sai do número que ENVIA, e nesse estado ninguém sabe qual é.
  const canal = canalDaCampanha(c);
  if (!canal)
    throw new ProspectingError(
      "A campanha não tem conexão de WhatsApp definida. Pause e inicie de novo escolhendo uma conexão.",
    );
  if (c.channel_session_id && c.channel_session_id !== cfg.channel_session_id)
    throw new ProspectingError(
      "A conexão gravada na campanha diverge da configuração dela. Pause e inicie de novo escolhendo uma conexão.",
    );
  await validateConfig(db, c.organization_id, cfg);
  // O CANAL ESTÁ `WORKING` — a validação passou, e a espera da reconexão acabou.
  // Limpa a marca do adiamento para a PRÓXIMA espera começar a contar do zero
  // (issue #3073): sem isto, uma espera antiga envelheceria junto com o canal já
  // recuperado e pausaria a campanha no adiamento seguinte. Só escreve quando há
  // o que limpar — o caminho feliz comum não paga uma query a mais.
  if (c.channel_down_since != null)
    await db.query(
      "update prospecting_campaigns set channel_down_since=null,updated_at=now() where organization_id=$1 and id=$2",
      [c.organization_id, c.id],
    );
  if (new Date(c.next_send_at).getTime() > Date.now()) return;
  const { knobs, numberActivatedAt } = await loadChannelKnobs(db, c.organization_id, canal);
  const now = new Date();
  // O PORTÃO DA PROSPECÇÃO: dias próprios (`prospeccao_dias`, 0642) + horas de
  // disparo — e NÃO o domingo compartilhado. As horas são as DO DIA (#5716:
  // `horario_por_dia` no número, ex. sábado 8h-14h) e caem em `window_*` quando
  // o dia não tem entrada própria. Fora dele, o envio fica agendado
  // para a próxima abertura, sem tentativa e sem queimar quota: a fila espera,
  // não morre. Resposta, massa e retomada seguem o portão genérico delas.
  const nextWindow = janelaDeProspeccaoAberta(now, knobs)
    ? null
    : proximaAberturaDaProspeccao(now, knobs);
  if (nextWindow) {
    await db.query(
      "update prospecting_campaigns set next_send_at=$3 where organization_id=$1 and id=$2",
      [c.organization_id, c.id, nextWindow],
    );
    return;
  }
  // A JANELA DA CAMPANHA (#4830, saída 1) — a SEGUNDA régua, e não um substituto
  // da do número: só dispara onde as DUAS estão abertas. Fora dela, nada sai —
  // nem tentativa, nem quota, nem candidato marcado; a fila espera a próxima
  // abertura, pelo mesmo `next_send_at` que já serve à janela do número.
  // (Sem `janela` no config, este bloco não custa nem uma query.)
  const janelaPropria = janelaDa(c.config);
  if (janelaPropria) {
    const fuso = await fusoDaOrganizacaoNoBanco(db, c.organization_id);
    if (!janelaDaCampanhaAberta(now, janelaPropria, fuso)) {
      await db.query(
        "update prospecting_campaigns set next_send_at=$3,updated_at=now() where organization_id=$1 and id=$2",
        [c.organization_id, c.id, proximaAberturaDaJanelaDaCampanha(now, janelaPropria, fuso)],
      );
      return;
    }
  }
  const pacingState = await loadPacingState(db, c.organization_id, canal, {
    now,
    timezone: knobs.timezone,
    numberActivatedAt,
  });
  const channel = (
    await db.query(
      "select daily_message_limit from channel_sessions where organization_id=$1 and id=$2 and archived_at is null",
      [c.organization_id, canal],
    )
  ).rows[0];
  if (!channel) throw new ProspectingError("Conexão de saída indisponível.");
  const pacing = decidePacing({
    now,
    knobs,
    state: pacingState,
    crmDailyLimit: channel.daily_message_limit,
    // Sem isto, o veto de domingo do portão genérico calaria a prospecção no
    // dia que os dias próprios liberaram — o atalho acima deixaria passar e o
    // gate barraria: a fila andaria um dia e pararia no outro, sem motivo visível.
    prospeccao: true,
  });
  if (!pacing.allow || pacing.waitMs > 0) {
    const next = pacing.allow ? new Date(now.getTime() + pacing.waitMs) : pacing.nextAllowedAt;
    await db.query(
      "update prospecting_campaigns set next_send_at=$3 where organization_id=$1 and id=$2",
      [c.organization_id, c.id, next],
    );
    return;
  }
  // TETO, INTERVALO E AQUECIMENTO SÃO DESTE NÚMERO (issue #3896).
  //
  // Antes a contagem era da ORGANIZAÇÃO inteira: com duas campanhas em números
  // diferentes rodando, as duas dividiam as mesmas 50 abordagens do dia e o
  // MESMO intervalo mínimo — dois números valendo o de um só, que é
  // exatamente a queixa do pedido. Agora a chave é o `channel_session_id` da
  // campanha do candidato, e não a campanha: uma campanha PAUSADA no mesmo
  // número já queimou tentativas daquele número nas últimas 24 h, e essas
  // contam para o aquecimento dele.
  const { rows: counts } = await db.query<{
    campaign: number;
    total: number;
    retry_at: Date | null;
    last_attempt: Date | null;
  }>(
    "select count(*) filter(where p.campaign_id=$2)::int as campaign,count(*)::int as total,max(p.attempted_at) as last_attempt,min(p.attempted_at)+interval '24 hours' as retry_at from prospecting_candidates p join prospecting_campaigns pc on pc.organization_id=p.organization_id and pc.id=p.campaign_id where p.organization_id=$1 and pc.channel_session_id=$3 and p.attempted_at>now()-interval '24 hours'",
    [c.organization_id, c.id, canal],
  );
  const count = counts[0]!;
  // O TETO DO WARM-UP DESTA ESTEIRA. Os degraus da casa (20 no primeiro dia)
  // foram calibrados para a esteira de RESPOSTA, onde cada saída tem uma entrada
  // correspondente. Vinte PRIMEIRAS abordagens saindo de um número novo, todas
  // para quem nunca falou com a empresa, é o retrato do que a plataforma pune —
  // e quem perde o número é o cliente que instalou.
  const idadeEmDias = numberActivatedAt
    ? Math.floor((now.getTime() - new Date(numberActivatedAt).getTime()) / 86_400_000)
    : 0; // sem data registrada = degrau mais conservador, como o motor da casa faz
  const tetoFrio = tetoDiarioDaEsteiraFria(knobs, idadeEmDias);
  if (tetoFrio !== null && count.total >= tetoFrio) {
    await db.query(
      "update prospecting_campaigns set next_send_at=$3 where organization_id=$1 and id=$2",
      [c.organization_id, c.id, count.retry_at],
    );
    return;
  }
  if (count.campaign >= cfg.daily_limit || count.total >= 50) {
    await db.query(
      "update prospecting_campaigns set next_send_at=$3 where organization_id=$1 and id=$2",
      [c.organization_id, c.id, count.retry_at],
    );
    return;
  }
  if (count.last_attempt) {
    const next = new Date(new Date(count.last_attempt).getTime() + cfg.interval_minutes * 60000);
    if (next > now) {
      await db.query(
        "update prospecting_campaigns set next_send_at=$3 where organization_id=$1 and id=$2",
        [c.organization_id, c.id, next],
      );
      return;
    }
  }
  const queued = (
    await db.query<Candidate>(
      "select * from prospecting_candidates where organization_id=$1 and campaign_id=$2 and status='queued' order by created_at,id limit 1",
      [c.organization_id, c.id],
    )
  ).rows[0];
  if (!queued) {
    await db.query(
      "update prospecting_campaigns set status='completed',updated_at=now() where organization_id=$1 and id=$2 and status='running'",
      [c.organization_id, c.id],
    );
    return;
  }
  // Aprovação da prévia é OPÇÃO da campanha, desligada por padrão: campanha sem
  // a chave (inclusive as que já rodavam antes dela existir) envia como sempre.
  if (
    cfg.exigir_aprovacao_da_previa &&
    (queued.automatic_sends ?? 0) === 0 &&
    !previaAprovadaDoAgente(queued.data, cfg.agent_id, cfg.briefing_editado_em, cfg.fonte_da_abordagem ?? "estrategia")
  ) {
    const pause = await db.query(
      "update prospecting_campaigns set status='paused',error='A primeira abordagem aguarda revisão e aprovação humana da prévia.',updated_at=now() where organization_id=$1 and id=$2 and status='running' returning id",
      [c.organization_id, c.id],
    );
    if ((pause.rowCount ?? 0) > 0) {
      await audit({
        action: "prospecting.approval_required",
        organizationId: c.organization_id,
        resourceType: "prospecting",
        resourceId: c.id,
        metadata: { candidateId: queued.id },
        requestId: randomUUID(),
      });
    }
    return;
  }
  // A checagem do canal olha o telefone desta empresa (modo de teste, lista liberada) e vem
  // ANTES de qualquer criação: se ela recusar, a campanha pausa sem ter deixado contato,
  // negócio nem conversa para trás — que é exatamente o que o modo `on_send` quer evitar.
  const preflight = await decidirPreGoLiveDoCanalViaSupabase(admin, {
    organizationId: c.organization_id,
    channelSessionId: canal,
    contactPhoneNumber: queued.phone ?? "",
  });
  if (!preflight.permite)
    // O motivo que o preflight devolve é vocabulário de código
    // (`fora_da_lista_de_teste`): vai para a tela traduzido por um mapa único
    // (`./motivo-da-pausa.ts`, #4170). Motivo sem frase própria continua
    // saindo cru — o comportamento de antes.
    throw new ProspectingError(mensagemDaRecusaDoCanal(preflight.motivo));
  // MODO `on_send`: a empresa está na fila, mas ainda NÃO existe no CRM — contato,
  // negócio e conversa nascem agora, na vez dela de ser abordada. Se ela saiu da fila
  // no caminho (virou contato por outro lado, ou o CRM recusou o cadastro), não houve
  // tentativa: `attempted_at` não foi gravado, e a próxima rodada pega a seguinte.
  const p =
    cfg.funnel_entry === "on_send" && !queued.conversation_id
      ? await prepararCandidatoNoEnvio(db, admin, c, cfg, queued)
      : queued;
  if (!p) return;
  // O idioma da instalação decide a PALAVRA de saída. Uma consulta por envio, no
  // mesmo caminho que já faz várias — e o envio é limitado a 1 por vez pelo
  // ritmo anti-banimento, então não há volume aqui para otimizar.
  const locale =
    (
      await db.query<{ locale: string | null }>(
        "select locale from organizations where id=$1",
        [c.organization_id],
      )
    ).rows[0]?.locale ?? null;
  const boundary = parseServiceBoundary(p.service_boundary);
  if (!boundary || !p.contact_id || !p.conversation_id)
    // DO CANDIDATO: este não tem contato/conversa resolvidos. O próximo pode ter.
    throw new ProspectingError(
      "Destino da abordagem incompleto para este candidato.",
      422,
      "candidato",
    );
  // A MARCA DO CONTATO é conferida ANTES de reservar a vaga do número. A guarda
  // cheia, mais abaixo, vem depois da transação que grava `attempted_at`, o
  // intervalo e o `recordSend`: sem esta leitura, cada empresa vetada gastaria
  // uma vaga do teto diário e do aquecimento, mais um intervalo inteiro, sem
  // mandar nada. Aqui ela sai `failed` com o motivo e SEM `attempted_at` (não
  // houve tentativa), e a próxima rodada pega a seguinte sem esperar.
  const vetoAntes = await vetoDoContatoAntesDaVaga(admin, c.organization_id, p.contact_id);
  if (vetoAntes) {
    await db.query(
      "update prospecting_candidates set status='failed',error=$3,updated_at=now() where organization_id=$1 and id=$2 and status='queued'",
      [c.organization_id, p.id, vetoAntes],
    );
    logger.warn("[prospecting] contato vetado antes de reservar a vaga; a campanha segue", {
      organization_id: c.organization_id,
      campaign_id: c.id,
      error: vetoAntes,
    });
    return;
  }
  await db.query("begin");
  try {
    await db.query(
      "update prospecting_candidates set status='sending',attempted_at=now(),updated_at=now() where organization_id=$1 and id=$2",
      [c.organization_id, p.id],
    );
    // O agendamento leva JITTER: o intervalo exato (`now + N minutos`, sempre o
    // mesmo número de milissegundos) é cadência de robô, que é justamente o que
    // a detecção de automação procura. A doutrina da casa manda throttle+jitter
    // em todo envio; aqui faltava. O jitter só ATRASA, nunca adianta, para não
    // furar o intervalo mínimo que o operador configurou.
    await db.query(
      "update prospecting_campaigns set next_send_at=$3 where organization_id=$1 and id=$2",
      [
        c.organization_id,
        c.id,
        proximoEnvioDaEsteiraFria(new Date(), cfg.interval_minutes, knobs),
      ],
    );
    // Reserve the shared channel budget before the external effect, including uncertain attempts.
    await recordSend(db, c.organization_id, canal, now);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
  const guard = {
    organizationId: c.organization_id,
    candidateId: p.id,
    conversationId: p.conversation_id,
  };
  try {
    await assertProspectingDelivery(admin, guard);
    await assertServiceBoundarySupabase(admin, boundary);
    const agent = (
      await db.query<{
        published_version_id: string;
        operation_revision: number | string;
        split_messages: boolean | null;
        split_max_chars: number | null;
      }>(
        // O ESTILO DE RESPOSTA do agente mora na versão publicada (`ai_agent_versions`,
        // migration 0059), não no agente: é a MESMA coluna que a tela "Estilo de
        // resposta" grava e que o turno inbound lê. `LEFT JOIN` porque a ponta é o
        // agente — sem versão publicada a linha continua vindo, e o teste de
        // `published_version_id` abaixo responde com o mesmo erro de antes.
        "select a.published_version_id,a.operation_revision,v.split_messages,v.split_max_chars from ai_agents a left join ai_agent_versions v on v.organization_id=a.organization_id and v.id=a.published_version_id where a.organization_id=$1 and a.id=$2 and a.operation_mode='automatic' and a.paused_at is null and a.archived_at is null",
        [c.organization_id, cfg.agent_id],
      )
    ).rows[0];
    if (!agent?.published_version_id)
      throw new ProspectingError("Agente pausado ou sem versão publicada.");
    // A MESMA estratégia e a MESMA prévia da tela (B1). O veredito sai de
    // `siteEfetivo` — a leitura única que `prever_abordagem` também usa — para o
    // par tela×envio não divergir (quem não tem site já é `sem-site` derivado,
    // sem rede). A prévia guardada só entra se ainda estiver ancorada na
    // auditoria atual E escrita pelo MESMO agente (`previaDoAgente`); vencida ou
    // de outro agente (a do padrão da organização), o envio escreve do zero.
    const personalizacao = await personalizacaoDaOrganizacao(db, c.organization_id);
    const site = siteEfetivo(p.data, new Date().toISOString());
    // A estratégia continua sendo calculada — ela é o diagnóstico que a TELA mostra. Quem
    // decide se ela sobe para a instrução (sem ficha digital, #4829, ou pelo prompt do
    // agente, não sobe) é `entradasDaAbordagem`.
    const estrategia = site
      ? estrategiaDoCandidato(p.data, site, {
          ofertas: (cfg.ofertas ?? ["site"]) as OfertaDaCampanha[],
          nicho: c.search?.niche ?? p.data.category ?? "",
          sobrescritaVocabulario: personalizacao.vocabulario ?? null,
          status: p.status,
        })
      : null;
    // Modo "saída na 2ª": a 1ª mensagem só cumprimenta, então nada de ângulo de
    // venda — nem estratégia (na instrução) nem Auditoria/Detalhe/Rascunho (nos
    // dados), que o prompt frio deixa citar "como o motivo do contato". Sem ficha
    // digital, nem os fatos da ficha nem a prévia guardada. Pelo prompt do agente,
    // sem estratégia nem auditoria. A decisão mora em `entradasDaAbordagem`, a MESMA
    // que a prévia chama. A prévia guardada só entra se for da MESMA fonte e do texto
    // ATUAL da campanha (`briefing_editado_em`).
    const fonte = cfg.fonte_da_abordagem ?? "estrategia";
    const { instrucao, dados, comContextoDaEquipe, semFichaDigital } = entradasDaAbordagem({
      config: cfg,
      data: p.data,
      site,
      estrategia,
      voz: blocoVozVendedor(personalizacao),
      previa: previaDoAgente(p.data, cfg.agent_id, cfg.briefing_editado_em, fonte),
    });
    const generated = await gerarAbordagemDeFormulario(pool, llmEdgeConfigFromEnv(env), {
      tenantId: c.organization_id,
      agentId: cfg.agent_id,
      leadId: p.contact_id,
      instrucao,
      origem: "Pesquisa de empresas",
      // NÃO é `automacao`: a pessoa não entrou em funil nenhum. O prompt do
      // ramo frio é o único que proíbe afirmar preenchimento — ver blocoDeModo.
      origemDaAbordagem: "prospeccao_fria",
      dados,
      comContextoDaEquipe,
      semFichaDigital,
    });
    if (!generated.ok)
      // DO CANDIDATO: o modelo não produziu texto para ESTES dados.
      throw new ProspectingError(
        `A IA não produziu uma abordagem: ${generated.reason}.`,
        422,
        "candidato",
      );
    await assertProspectingDelivery(admin, guard);
    const authorization = await autorizarContatoParaIA(admin, {
      organizationId: c.organization_id,
      contactId: p.contact_id,
      reason: `campanha:${c.id}`,
    });
    if (!authorization.ok)
      throw new ProspectingError("Não foi possível preparar o atendimento da resposta.");
    // `ok` é "o banco respondeu"; `autorizou` é "a IA pode assumir". Com
    // `ai_opt_out` ("sempre atendimento humano") o update casa 0 linhas e volta
    // `{ok:true, autorizou:false}` — e só olhar `ok` mandava a abordagem a quem a
    // operação trancou. A recusa é DESTE contato: a campanha segue.
    if (authorization.autorizou === false)
      throw new ProspectingError(
        "A IA não pode atender este contato.",
        409,
        "candidato",
      );
    // A SAÍDA é montada aqui — não pedida ao modelo — e vai JUNTO DA PRIMEIRA
    // BOLHA quando a CAMPANHA manda oferecê-la aí (`exit_offer`, migration 0705:
    // ver o `if` depois de `splitForSend`). Sem ela, a saída que a pessoa usa é
    // "Denunciar spam", que é
    // invisível ao sistema e queima o número do CLIENTE que instalou. O idioma
    // sai de `organizations.locale`: um rodapé em português numa instalação em
    // espanhol oferece uma palavra que a pessoa não responde, e o detector de
    // opt-out só reconhece a palavra ISOLADA.
    //
    // POR QUE NA PRIMEIRA, e não na última (revisão do PR #2680): quem está do
    // outro lado não abre a conversa por partes. Se qualquer bolha depois da
    // primeira não sair — veto do canal, status não confirmado, ou a pessoa
    // respondendo no meio — quem recebeu a apresentação fica SEM saída numa
    // mensagem fria, que é o desfecho que mais queima número. O rodapé é a única
    // parte da abordagem que não pode depender do resto ter dado certo.
    //
    // O corte vem ANTES do rodapé por isso: o texto do modelo é que é fatiado no
    // estilo configurado, e o rodapé (parágrafo próprio, ~60 caracteres) entra na
    // primeira bolha já pronta. Isso a deixa alguns caracteres acima de
    // `split_max_chars` — é o mesmo preço que o `splitForSend` já paga quando o
    // teto de bolhas do turno é atingido: a alternativa seria picar a saída em
    // duas mensagens, e aí ela voltaria a depender de uma bolha posterior.
    // A MÍDIA FIXA DA CAMPANHA (#4581) muda o RECORTE do texto, e por isso ela é
    // decidida ANTES do corte: com mídia, a 1ª bolha não é "a primeira de N
    // mensagens de texto" — é a LEGENDA do arquivo, e legenda tem teto próprio no
    // WhatsApp (`TETO_DE_LEGENDA`, 1024). Um teto de bolha maior que isso
    // (o schema do agente aceita até 4000) mandaria uma legenda que a plataforma
    // corta ou recusa, e a primeira frase da abordagem — a única que a pessoa lê
    // antes de decidir se responde — chegaria pela metade.
    //
    // O teto da legenda RESERVA o espaço da SAÍDA: ela entra na 1ª bolha logo
    // abaixo e, se o corte enchesse os 1024 caracteres, o "responda PARAR" seria
    // exatamente o que a plataforma cortaria — a pessoa receberia a apresentação
    // e ficaria sem caminho de volta, que é o desfecho que a saída existe para
    // evitar. `comSaida("")` devolve só o que ela acrescenta, então a folga é
    // medida, não estimada.
    //
    // SEM mídia nada disto roda: estilo e teto são os de sempre, bolha a bolha.
    //
    // O TETO DIÁRIO DE MÍDIA DO NÚMERO (doc 358 › 2A) vem antes de tudo isso:
    // passado o teto, a abordagem é a de uma campanha sem mídia — texto puro, no
    // estilo do agente — e a campanha segue. O "dia" é o do fuso da janela do
    // número (`knobs.timezone`), a mesma régua do portão 7h–22h.
    const midiaOmitidaPeloTeto =
      cfg.midia_da_abordagem != null &&
      (await abordagensComMidiaDesde(
        db,
        c.organization_id,
        canal,
        dayStartInTz(now, knobs.timezone),
      )) >= TETO_DIARIO_DE_MIDIA_POR_NUMERO;
    if (midiaOmitidaPeloTeto)
      logger.info("[prospecting] teto diário de mídia do número atingido; a abordagem sai só com texto", {
        organization_id: c.organization_id,
        campaign_id: c.id,
        channel_session_id: canal,
        teto: TETO_DIARIO_DE_MIDIA_POR_NUMERO,
      });
    const comMidia = cfg.midia_da_abordagem != null && !midiaOmitidaPeloTeto;
    const folgaDaSaida =
      comMidia && saidaVaiNaPrimeiraMensagem(cfg)
        ? corpoDaPrimeiraMensagem("", cfg, locale).length
        : 0;
    const tetoDaBolha = comMidia
      ? Math.min(agent.split_max_chars ?? 600, Math.max(80, TETO_DE_LEGENDA - folgaDaSaida))
      : (agent.split_max_chars ?? 600);
    const baloes = splitForSend(
      generated.texto,
      comMidia ? true : (agent.split_messages ?? false),
      tetoDaBolha,
      TETO_DE_BOLHAS_DA_ABORDAGEM,
    );
    // Texto vazio com o estilo ligado não devolve bolha nenhuma (`splitForSend` →
    // `[]`), e a abordagem fria não pode sair sem bolha nenhuma: neste caso a
    // primeira bolha é vazia (e, no modo `first_message`, é ela que leva o rodapé).
    if (baloes.length === 0) baloes.push("");
    // A SAÍDA ENTRA NA 1ª BOLHA SÓ QUANDO A CONFIGURAÇÃO MANDA OFERECÊ-LA JÁ NA
    // PRIMEIRA MENSAGEM. `exit_offer` (migration 0705, `prospecting_saida_configuravel`)
    // tem dois valores: em `"first_message"` a saída sai junto da PRIMEIRA
    // mensagem — é o caso acima, e sem ela quem recebe a apresentação fica SEM
    // caminho de volta; em `"second_message"` a saída é RESERVADA por
    // `saida-configuravel.ts` (`exit_offered_at`) e servida na SEGUNDA mensagem
    // (é o `context.ts` que manda o agente só cumprimentar na primeira). Pôr o
    // rodapé aqui incondicionalmente ofereceria a saída DUAS vezes — e na
    // mensagem que o operador não escolheu.
    // O TEXTO é da campanha (`config.texto_da_saida`, #4370) e não do modelo:
    // vazio cai na frase padrão de sempre, e texto sem a palavra que o detector
    // reconhece é trocado pelo padrão em `rodape-de-saida.ts` — a saída não pode
    // depender da redação ter dado certo.
    if (saidaVaiNaPrimeiraMensagem(cfg)) baloes[0] = corpoDaPrimeiraMensagem(baloes[0]!, cfg, locale);
    // A MÍDIA VAI JUNTO DA PRIMEIRA BOLHA — e é a MESMA mensagem física, não uma
    // segunda logo antes dela. Três razões, todas medidas no caminho que já
    // existe:
    //
    //   1. ORDEM: o handler manda o que recebe e devolve o status; mandar a mídia
    //      "antes" seria um segundo envio cuja ordem eu mesmo teria de garantir —
    //      exatamente o que a legenda dispensa. Um envio, uma ordem.
    //   2. IDEMPOTÊNCIA: a 1ª bolha é a ÚNICA que leva `internalMessageId`
    //      (`p.message_id`). Numa repetição com o mesmo id, o handler acha a linha
    //      (`_handler.ts`, ramo 23505) e devolve sem falar com o canal — então a
    //      mídia não tem como sair duas vezes. Numa mensagem separada e sem id, a
    //      repetição reenviaria o arquivo, e o contato receberia a mesma imagem
    //      duas vezes (o desfecho que mais queima número).
    //   3. SAÍDA: o rodapé já está na 1ª bolha, então "responda PARAR" viaja junto
    //      do arquivo em vez de depender de uma bolha que pode não sair.
    //
    // A assinatura acontece AQUI e não a cada bolha: uma URL para o envio inteiro.
    // Falha de assinatura RECUSA a abordagem (a configuração pediu um arquivo, e
    // entregar texto puro seria outra abordagem) — o `ProspectingError` sem escopo
    // é `campanha`, que é o certo: o arquivo é o mesmo para a fila inteira.
    const midiaPreparada = await prepararMidiaDaAbordagem(
      admin,
      comMidia ? cfg.midia_da_abordagem : null,
    );
    if (midiaPreparada && !midiaPreparada.ok) throw new ProspectingError(midiaPreparada.motivo);
    const midia = midiaPreparada && midiaPreparada.ok ? midiaPreparada : null;
    let mensagem: Message | undefined;
    let falhouEm: Message | undefined;
    /** A conversa deixou de ser fria ENTRE bolhas: a pessoa respondeu ou um humano assumiu. */
    let parouEm: string | undefined;
    /** Uma bolha DEPOIS da primeira lançou no envio (agente pausado no meio, erro transitório). */
    let lancouEm: string | undefined;
    /** Bolhas FÍSICAS confirmadas — é o "o que saiu" que a trilha registra. */
    let entregues = 0;
    for (let i = 0; i < baloes.length; i++) {
      if (i > 0) {
        // Bolhas são mensagens FÍSICAS no mesmo número: saírem juntas é a cadência
        // de robô que a detecção procura. O ritmo do número (throttle + jitter,
        // knobs 0010) que decide a pausa — a primeira sai sem esperar.
        await dormir(
          (knobs.throttleMs ?? 1200) + Math.floor(Math.random() * (knobs.jitterMaxMs ?? 800)),
        );
        // A guarda de PRIMEIRO CONTATO já cumpriu o papel dela na 1ª bolha (é ela
        // que recusa conversa com `last_outbound_at` — carimbo que o PRÓPRIO
        // handler grava ao enviar a 1ª). Entre as seguintes vale a conferência
        // leve: a pessoa respondeu, foi bloqueada ou um humano assumiu → PARA,
        // mas só ESTE candidato: a campanha não é pausada, porque nada nela
        // falhou (e a pessoa responder é o desfecho que ela procura).
        try {
          await assertProspectingContinuation(admin, {
            organizationId: c.organization_id,
            candidateId: p.id,
            conversationId: p.conversation_id,
          });
        } catch (error) {
          parouEm =
            error instanceof ProspectingError
              ? error.message
              : "A abordagem foi interrompida entre bolhas.";
          break;
        }
      }
      try {
        mensagem = await sendMessageHandler(
          admin,
          {
            organization_id: c.organization_id,
            actor: { type: "ai_agent", id: p.id, agent_id: cfg.agent_id, role: "ai_operator" },
            requestId: pedidoDaProspeccao(p.id),
            serviceBoundary: boundary,
            // O RECIBO E A IDEMPOTÊNCIA do candidato moram na PRIMEIRA bolha: é a
            // linha `messages` de id estável (`p.message_id`) que o `sending`
            // grava antes, e o eco do próprio envio casa por ela. As demais são
            // mensagens próprias — repetir o id faria o handler devolver a linha
            // de antes sem enviar (o ramo 23505).
            // A GUARDA CHEIA acompanha a PRIMEIRA bolha, e só ela: o handler a
            // roda na entrada de cada envio (`_handler.ts:437`) e ela recusa
            // conversa com `last_outbound_at` — que é o carimbo que o próprio
            // handler grava logo depois de enviar esta bolha. Repetida nas
            // seguintes, ela recusava a 2ª com 409 de escopo `campanha`, pausava a
            // campanha no primeiro contato e deixava a pessoa sem a saída.
            ...(i === 0
              ? { internalMessageId: p.message_id, prospectingDelivery: guard }
              : {}),
            proactiveContext: { organizationId: c.organization_id, contactId: p.contact_id },
            agentOperation: {
              organizationId: c.organization_id,
              agentId: cfg.agent_id,
              versionId: agent.published_version_id,
              revision: String(agent.operation_revision),
            },
          },
          // A 1ª bolha leva a MÍDIA junto, como LEGENDA: `type` diz ao canal o que
          // é o arquivo, `media_*` entregam o endereço assinado e o `body` continua
          // sendo o texto desta bolha (com a saída, no modo `first_message`). As
          // seguintes saem `text` puro — e SEM mídia este ramo é o de sempre,
          // byte a byte.
          midia && i === 0
            ? {
                conversation_id: p.conversation_id,
                type: midia.tipo,
                // Legenda vazia é AUSÊNCIA de legenda, não `body: ""`: o schema do
                // envio exige `body` com pelo menos 1 caractere quando ele existe.
                ...(baloes[i] ? { body: baloes[i]! } : {}),
                media_url: midia.url,
                media_mime: midia.mime,
              }
            : {
                conversation_id: p.conversation_id,
                type: "text",
                body: baloes[i]!,
              },
        );
      } catch (error) {
        // Na 1ª bolha nada saiu: o erro segue para o `catch` de fora (candidato
        // `failed`, campanha decidida pelo tick), como antes. Depois dela a
        // pessoa JÁ recebeu a apresentação: o handler revalida a cada envio o
        // que muda com o tempo (agente pausado ou editado, agenda, erro de
        // banco), e deixar isso subir pausaria a campanha, marcaria `failed`
        // quem foi abordado e perderia a trilha. Para só este candidato.
        if (i === 0) throw error;
        lancouEm = "Uma mensagem depois da primeira não pôde ser enviada.";
        logger.warn("[prospecting] bolha seguinte lançou no envio; a abordagem parou aqui", {
          organization_id: c.organization_id,
          campaign_id: c.id,
          candidate_id: p.id,
          sent_bubbles: entregues,
          error: error instanceof Error ? error.message : String(error),
        });
        break;
      }
      // Veto/bloqueio/falha: para aqui, como o `sendInBubbles` do turno. Não se
      // segue mandando bolha atrás de um canal que acabou de recusar. A falha
      // numa bolha DEPOIS da primeira é do CANDIDATO: a abordagem dele parou no
      // meio. Nunca da campanha — as outras pessoas não têm nada a ver com o
      // canal ter recusado este texto, e pausar a fila inteira por isso é o que
      // a casa não faz em lugar nenhum.
      if (!["sent", "delivered", "read"].includes(mensagem.status)) {
        falhouEm = mensagem;
        break;
      }
      entregues++;
    }
    const sent = falhouEm === undefined && parouEm === undefined && lancouEm === undefined;
    if (falhouEm) {
      // This lane never auto-retries an uncertain send. The Inbox keeps the evidence.
      // O id é o da bolha que falhou (pode não ser a primeira).
      await db.query(
        "update messages set status='failed' where organization_id=$1 and id=$2 and status in ('queued','sending')",
        [c.organization_id, falhouEm.id ?? p.message_id],
      );
    }
    if (parouEm)
      logger.info("[prospecting] a conversa deixou de ser fria entre bolhas; a campanha segue", {
        organization_id: c.organization_id,
        campaign_id: c.id,
        candidate_id: p.id,
        sent_bubbles: entregues,
        reason: parouEm,
      });
    // A abordagem SAIU quando a PRIMEIRA bolha foi confirmada — pare o resto
    // porque a pessoa respondeu, porque o canal não confirmou uma bolha seguinte
    // ou porque ela lançou. A pessoa recebeu a apresentação: `failed` aqui a
    // tiraria de `SQL_CONTAR_ENVIO_AUTOMATICO` (`saida-configuravel.ts`) e do
    // `context.ts`, que só enxergam `sending`/`sent` — e no modo
    // `second_message` ela nunca receberia a saída. O que não saiu fica na
    // conversa (a bolha marcada `failed`) e na trilha (`bubbles_sent`).
    const abordou = entregues > 0;
    const ehPrimeira = saidaVaiNaPrimeiraMensagem(cfg);
    await db.query(
      `update prospecting_candidates set status=$3,
        automatic_sends = case when $3 = 'sent' then 1 else automatic_sends end,
        exit_offered_at = case when $3 = 'sent' and ${ehPrimeira} then now() else exit_offered_at end,
        error=$4, updated_at=now() where organization_id=$1 and id=$2`,
      [
        c.organization_id,
        p.id,
        abordou ? "sent" : "failed",
        abordou ? null : "Envio não confirmado. Consulte a conversa antes de reenviar.",
      ],
    );

    /*
     * A TRILHA DA ABORDAGEM FRIA — quem foi abordado, por qual campanha, quando.
     *
     * Esta é a única linha do produto que fala PRIMEIRO com alguém que nunca
     * falou com a empresa, e o titular pode perguntar "por que vocês me
     * escreveram?". Sem esta entrada, a resposta não existe em lugar nenhum:
     * `prospecting_candidates.status` guarda o ESTADO atual (e é reescrito no
     * próximo passo), não o fato de que a mensagem saiu naquele instante.
     *
     * Auditado quando houve EFEITO — a tentativa, bem ou malsucedida —, nunca
     * rodada de cron vazia: o tick sem candidato não passa por aqui, que é a
     * regra do CLAUDE.md ("rodada de cron que não fez nada NÃO é mutação").
     * `sent` entra no metadata em vez de virar duas ações: a pergunta que a
     * trilha responde é "houve abordagem para este contato", e a recusa do
     * transporte é parte dessa história, não outra.
     *
     * Com bolhas, `sent` (todas confirmadas) deixou de ser a resposta inteira: a
     * abordagem fatiada pode sair em parte — a 1ª bolha entregue e a 2ª recusada
     * —, e é justamente num caso desses que "por que vocês me escreveram?"
     * precisa de resposta. Por isso `bubbles_sent`/`bubbles_total` vão junto: a
     * trilha registra O QUE SAIU, não só que alguma coisa foi tentada.
     *
     * Sem PII: nem telefone, nem o texto gerado. Os ponteiros bastam para
     * chegar à conversa, e o texto vive nela.
     */
    void audit({
      action: "prospecting.approach_sent",
      organizationId: c.organization_id,
      bypassedRls: true,
      resourceType: "prospecting_candidate",
      resourceId: p.id,
      metadata: {
        campaign_id: c.id,
        contact_id: p.contact_id,
        conversation_id: p.conversation_id,
        agent_id: cfg.agent_id,
        channel_session_id: canal,
        sent,
        // Bolhas FÍSICAS confirmadas / bolhas em que o texto foi fatiado.
        bubbles_sent: entregues,
        bubbles_total: baloes.length,
        // A abordagem saiu COM o arquivo da campanha (#4581). Sem PII e sem o
        // endereço assinado: o tipo basta para responder, depois, "quem recebeu
        // aquele arquivo" — a pergunta que a régua de banimento faz.
        ...(midia ? { media_type: midia.tipo } : {}),
        // A campanha tem mídia, mas este número já passou do teto do dia (doc 358
        // › 2A): a abordagem saiu só com texto, e é aqui que isso fica dito.
        ...(midiaOmitidaPeloTeto
          ? { media_omitted: "teto_diario_por_numero", media_daily_cap: TETO_DIARIO_DE_MIDIA_POR_NUMERO }
          : {}),
        // Por que as seguintes não saíram, quando a conversa deixou de ser fria.
        ...(parouEm || lancouEm ? { stopped_reason: parouEm ?? lancouEm } : {}),
      },
      requestId: pedidoDaProspeccao(p.id),
    });
  } catch (error) {
    // Organização parada: a porta de saída lança ANTES de qualquer envio, então
    // o candidato não foi tentado. Volta à fila (`queued`); marcá-lo `failed`
    // o tiraria da lista para sempre por algo que não é dele.
    if (error instanceof OrgNaoOperanteError) {
      await db.query(
        "update prospecting_candidates set status='queued',updated_at=now() where organization_id=$1 and id=$2",
        [c.organization_id, p.id],
      );
      throw error;
    }
    await db.query(
      "update prospecting_candidates set status='failed',error=$3,updated_at=now() where organization_id=$1 and id=$2",
      [
        c.organization_id,
        p.id,
        error instanceof ProspectingError
          ? error.message
          : "A abordagem foi interrompida. Verifique o agente, a conexão e o histórico.",
      ],
    );
    throw error;
  }
}

/**
 * Organizações com candidato esperando o PREPARO AUTOMÁTICO (B2) e SEM campanha
 * rodando nem busca ativa — as que a consulta do bloco com bloqueio não alcança:
 * campanha em rascunho ou pausada. Barata de propósito: um `exists` que para no
 * primeiro candidato pendente, e a régua `fn_org_operante` no SQL, antes do
 * `limit 20` (mesma razão da primeira consulta: filtrar depois deixaria a org
 * parada no topo da ordem para sempre).
 *
 * "Pendente" = marcada, ainda na fila, e (a) site na web sem veredito, ou
 * (b) com veredito definitivo (ou sem site) e sem prévia (agente da campanha ou o padrão).
 * É o espelho em SQL de `precisaDeRede`/`previaPorGerar`; quem decide de verdade
 * é o preparo, em TS — esta consulta só escolhe quem vale a pena abrir.
 */
const ORGS_COM_PREPARO_PENDENTE =
  "select pc.organization_id from prospecting_campaigns pc where pc.status in ('draft','paused') " +
  "and public.fn_org_operante(pc.organization_id) " +
  "and exists (select 1 from prospecting_candidates c where c.organization_id=pc.organization_id " +
  "and c.campaign_id=pc.id and c.selected is not false and c.status in ('new','queued') and (" +
  // (a) verificação por fazer: site na web sem veredito, ou provisório já elegível a nova tentativa
  // (os interruptores da busca: `avaliar_site` e `gerar_previa` desligados tiram a organização da rodada;
  // chave ausente = avaliação ligada e prévia DESLIGADA, a mesma régua de `opcoesDoPreparo`)
  "(coalesce(pc.search->>'avaliar_site','true') <> 'false' and " +
  "nullif(trim(c.data->>'website'), '') is not null and (c.data->'site' is null " +
  `or (coalesce((c.data->'site'->>'provisorio')::boolean, false) ` +
  `and coalesce(nullif(c.data->'site'->>'tentativas', '')::int, 0) < ${LIMITE_TENTATIVAS} ` +
  `and coalesce(nullif(c.data->'site'->>'verificado_em', '')::timestamptz, 'epoch'::timestamptz) <= now() - interval '${INTERVALO_MINIMO_ENTRE_TENTATIVAS_MIN} minutes'))) ` +
  // (b) prévia por gerar: veredito definitivo (ou sem site) e nenhuma prévia. Sem exigir agente
  // na campanha: o agente padrão da organização a atende (`config-padrao.ts`); quem decide se
  // existe um é o preparo, em TS.
  "or (coalesce(pc.search->>'avaliar_site','true') <> 'false' and coalesce(pc.search->>'gerar_previa','false') = 'true' and c.data->'previa' is null " +
  "and ((c.data->'site' is not null and not coalesce((c.data->'site'->>'provisorio')::boolean, false)) " +
  "or (c.data->'site' is null and nullif(trim(c.data->>'website'), '') is null))) " +
  // (c) WhatsApp por conferir (`whatsapp.ts`): telefone sem veredito, e uma conexão
  // conectada cujo canal sabe perguntar ($1 = `provedoresQueConferemNumero()`, ou vazio
  // com o módulo `conferir_whatsapp` desligado). Sem ela a organização NÃO entra —
  // senão voltaria toda rodada para nada. Pela mesma razão, $2 = as empresas que
  // desligaram o módulo (#4871): o preparo delas não confere, e a pendência nunca sumiria.
  "or (nullif(trim(c.data->>'phone'), '') is not null and c.data->'whatsapp' is null " +
  "and not (pc.organization_id = any($2::uuid[])) " +
  "and exists (select 1 from channel_sessions s where s.organization_id=pc.organization_id " +
  "and s.provider = any($1::text[]) and s.status='WORKING' and s.archived_at is null)))) " +
  "group by pc.organization_id order by min(pc.updated_at) limit 20";

/** Teto de tempo do preparo de UMA organização dentro do tick. */
const PRAZO_DO_PREPARO_MS = 100_000;

/**
 * Quem CONFERE WhatsApp nesta rodada (#4871) — decidido POR EMPRESA, mesmo num
 * tick que percorre até 20 organizações de uma vez.
 *
 * O cron não tem "a empresa do request": o tick é GLOBAL e a pergunta certa é
 * "esta empresa ainda confere?", respondida aqui. A ordem é a da camada por
 * empresa, e ela é a MESMA de `lib/instalacao/modulos.ts`:
 *
 *   1. instalação desligada VENCE — nem a linha `ligado` da empresa liga;
 *   2. a linha `desligado` da empresa tira a empresa;
 *   3. sem linha, a empresa herda a instalação;
 *   4. `desligadas === null` é leitura que falhou, e falha de leitura não
 *      confere o número de ninguém (fecha, não abre).
 *
 * Puro de propósito: a rodada lê `organization_modules` UMA vez
 * (`empresasComModuloDesligado`) e esta função responde por cada empresa sem
 * tocar no banco — o teste prova as combinações sem dublê da decisão.
 */
export function confereWhatsapp(
  instalacaoLigada: boolean,
  desligadas: ReadonlySet<string> | null,
  organizacaoId: string,
): boolean {
  if (!instalacaoLigada) return false;
  if (desligadas === null) return false;
  return !desligadas.has(organizacaoId);
}

export async function tickProspecting(pool: pg.Pool, admin: SupabaseClient, requestId?: string) {
  // Organização parada (suspensa, redigida, arquivada) não prospecta: a busca é
  // paga e a abordagem sai para fora. O corte é no SQL, antes do `limit 20`:
  // a ordem é `min(updated_at)`, e a org pulada nunca toca `updated_at` —
  // filtrar depois a deixaria no topo para sempre. A régua é a SQL
  // `fn_org_operante` (mesma de `organizations.status = 'active'`) — não se
  // trafega a lista de ids das paradas na consulta (cortaria em `max_rows`).
  //
  // A verificação de site e a prévia (B2) rodam por aqui, no PREPARO AUTOMÁTICO
  // (`prepararCandidatos`) — FORA do bloqueio da organização, com teto por rodada
  // e bloqueio próprio. Dentro do bloqueio elas seguravam a organização por
  // minutos (409 na tela) com 100+ leads; fora, o envio e a tela não esperam.
  const { rows: organizations } = await pool.query<{ organization_id: string }>(
    "select pc.organization_id from prospecting_campaigns pc where (pc.status='running' or pc.search_status in ('starting','running') or pc.pausada_pela_janela) and public.fn_org_operante(pc.organization_id) group by pc.organization_id order by min(pc.updated_at) limit 20",
  );
  // Segunda consulta, à parte (a primeira não muda): quem só tem rascunho/pausada.
  // Fail-open: se ela falhar, as organizações que já rodam seguem como antes.
  let apenasPreparo: string[] = [];
  // O TETO da instalação, como antes: desligado, ninguém confere WhatsApp.
  let conferirNaInstalacao = false;
  // #4871 — a camada POR EMPRESA, lida UMA vez para a rodada inteira (o tick é
  // global). `null` = a leitura falhou: ninguém confere nesta rodada.
  let semConferencia: ReadonlySet<string> | null = null;
  try {
    conferirNaInstalacao = await moduloLigado(admin, "conferir_whatsapp");
    // A empresa que desligou o módulo não precisa ser lida quando a instalação já
    // negou a todos: a instalação vence, e a leitura extra não mudaria resposta.
    semConferencia = conferirNaInstalacao
      ? await empresasComModuloDesligado(admin, "conferir_whatsapp")
      : new Set<string>();
    // Módulo desligado na instalação OU leitura ilegível (o padrão): lista vazia,
    // e o ramo (c) não seleciona ninguém.
    apenasPreparo = (
      await pool.query<{ organization_id: string }>(ORGS_COM_PREPARO_PENDENTE, [
        conferirNaInstalacao && semConferencia !== null ? provedoresQueConferemNumero() : [],
        [...(semConferencia ?? [])],
      ])
    ).rows.map((r) => r.organization_id);
  } catch (error) {
    logger.error("[prospecting] consulta das organizações a preparar falhou", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  const deadline = Date.now() + 180000;
  let processed = 0;
  for (const { organization_id: org } of organizations) {
    if (Date.now() >= deadline) break;
    try {
      await withProspectingLock(pool, org, async (db) => {
        await db.query(
          "update prospecting_campaigns set search_status='unknown',error='Busca sem confirmação. Consulte o histórico no provedor antes de repetir.',updated_at=now() where organization_id=$1 and search_status='starting' and created_at<now()-interval '2 minutes'",
          [org],
        );
        await db.query(
          "update prospecting_candidates set status='failed',error='Execução interrompida; envio não será repetido automaticamente.',updated_at=now() where organization_id=$1 and status='sending' and attempted_at<now()-interval '10 minutes'",
          [org],
        );
        const searches = (
          await db.query<Campaign>(
            "select * from prospecting_campaigns where organization_id=$1 and search_status='running' order by created_at limit 2",
            [org],
          )
        ).rows;
        for (const c of searches) {
          try {
            await synchronizeSearch(db, admin, c);
          } catch (error) {
            await db.query(
              "update prospecting_campaigns set error=$3,updated_at=now() where organization_id=$1 and id=$2",
              [
                org,
                c.id,
                error instanceof ProspectingError
                  ? error.message
                  : "Falha ao consultar os resultados. A próxima rodada tentará novamente.",
              ],
            );
          }
        }
        // (Nada de fetch de site aqui dentro: a verificação e a prévia são do
        // `prepararCandidatos`, depois deste bloco e fora do bloqueio.)
        // A JANELA DA CAMPANHA (#4830): PAUSA quem fechou, RETOMA quem abriu —
        // nesta ordem, e antes da seleção de envio, porque é essa ordem que
        // libera o número para a campanha do horário seguinte no MESMO tick. Os
        // dois caminhos são os da tela (`status='paused'` e `assertCanalLivre`),
        // e a marca `pausada_pela_janela` é o que autoriza a volta automática.
        const fuso = await fusoDaOrganizacaoNoBanco(db, org);
        const agoraDaJanela = new Date();
        await pausarCampanhasForaDaJanela(db, org, agoraDaJanela, fuso);
        await retomarCampanhasNaJanela(db, org, agoraDaJanela, fuso);
        // TODAS as campanhas `running` da organização, em ordem determinística
        // (#3896). Antes era `.rows[0]` SEM `order by`: com duas campanhas em
        // números diferentes, só UMA enviava por rodada — e qual delas não era
        // determinístico. O volume do segundo número ficava parado sem ninguém
        // ver, e a escolha mudava de rodada para rodada.
        const rodando = (
          await db.query<Campaign>(
            "select * from prospecting_campaigns where organization_id=$1 and status='running' order by next_send_at,id",
            [org],
          )
        ).rows;
        for (const escolhida of rodando) {
          // O PRAZO DO TICK vale dentro da organização também: com N campanhas
          // (uma por número), o laço de fora só confere entre organizações, e
          // uma org com muitos números estouraria os 180 s sozinha.
          if (Date.now() >= deadline) break;
          // RELÊ A CAMPANHA ANTES DE ENVIAR. Entre a seleção e a vez dela, o
          // operador pode ter pausado — e enviar com a linha velha seria o
          // envio que ninguém pediu. O claim do candidato (`status='sending'`
          // dentro da transação) continua sendo a garantia contra duplicar
          // depois de um restart; esta leitura cobre o intervalo ANTERIOR.
          const c = (
            await db.query<Campaign>(
              "select * from prospecting_campaigns where organization_id=$1 and status='running' and id=$2",
              [org, escolhida.id],
            )
          ).rows[0];
          if (!c) continue;
          try {
            await sendNextCandidate(pool, db, admin, c);
          } catch (error) {
            // Organização parada entre a escolha do tick e o envio (a porta de
            // saída lança `OrgNaoOperanteError`): não é falha da campanha nem do
            // candidato. Pausar deixaria a lista parada DEPOIS da reativação,
            // esperando alguém retomar à mão. Ela segue `running`; o filtro do
            // tick (`idsDeOrgsParadas`) a deixa de fora até a org voltar. O
            // `return` pula o carimbo de `updated_at` e a contagem: nesta rodada
            // a org não devia nem estar aqui.
            if (error instanceof OrgNaoOperanteError) {
              logger.info("[prospecting] organização parada no envio; a campanha segue", {
                organization_id: org,
                campaign_id: c.id,
              });
              return;
            }
            // DE QUEM É A FALHA decide se a fila para.
            //
            // Antes, QUALQUER exceção pausava a campanha inteira: um número
            // inválido numa lista de mil, um contato que virou bloqueado entre a
            // busca e o envio, uma instabilidade de um segundo no provedor — e a
            // lista só voltava se alguém abrisse a tela e retomasse à mão. É o
            // oposto do que a casa faz em todo lugar: item ruim marca o ITEM.
            const doCandidato =
              error instanceof ProspectingError && error.escopo === "candidato";
            const motivo =
              error instanceof ProspectingError
                ? error.message
                : "Falha inesperada no envio. Confira o histórico antes de retomar.";

            // TERCEIRO CASO, e o único dos três que NÃO é falha: a conexão saiu
            // de `WORKING` por instantes (reconexão). Antes ele caía no MESMO
            // `else` da pausa, e a campanha ia para `paused` no instante exato
            // da queda — a sessão voltava a `WORKING` em segundos e a lista
            // seguia parada esperando alguém retomar à mão (issue #3073).
            //
            // Aqui a fila ESPERA, pelo mesmo mecanismo que ela já usa para
            // janela fechada, teto diário e ritmo: `next_send_at`. Nenhum
            // candidato foi tentado (a checagem do canal vem antes de
            // `attempted_at`), então não há quota queimada, nem candidato a
            // marcar, nem erro a gravar na campanha — a lista não perdeu nada.
            if (error instanceof CanalReconectandoError) {
              // O TETO (issue #3073): esperar o canal voltar TEM LIMITE. Passado
              // `TETO_DO_ADIAMENTO_MS` desde o primeiro adiamento desta espera
              // (`c.channel_down_since`), a "reconexão" já não é um
              // soluço: a campanha PAUSA com a recusa de canal DESCONECTADO — a
              // mesma frase do `FAILED` —, em vez de seguir "Ativa" sem enviar e
              // sem aviso para sempre. Pausar deixa o motivo no cartão e volta
              // num clique; seguir ativa não diz nada a ninguém.
              const desde = c.channel_down_since
                ? new Date(c.channel_down_since).getTime()
                : null;
              if (desde !== null && Date.now() - desde >= TETO_DO_ADIAMENTO_MS) {
                await db.query(
                  "update prospecting_campaigns set status='paused',error=$3,channel_down_since=null,updated_at=now() where organization_id=$1 and id=$2",
                  [org, c.id, MSG_CANAL_DESCONECTADO],
                );
                logger.warn("[prospecting] reconexão além do teto; a campanha foi pausada", {
                  organization_id: org,
                  campaign_id: c.id,
                  esperando_desde: c.channel_down_since,
                  teto_ms: TETO_DO_ADIAMENTO_MS,
                });
              } else {
                await db.query(
                  // `greatest`, como a retomada: a vaga já agendada (com o jitter da
                  // esteira fria) não é ANTECIPADA para o passo curto do adiamento.
                  "update prospecting_campaigns set next_send_at=greatest(next_send_at,$3),channel_down_since=coalesce(channel_down_since,now()),updated_at=now() where organization_id=$1 and id=$2",
                  [org, c.id, new Date(Date.now() + error.retomarEmMs)],
                );
                logger.info("[prospecting] conexão reconectando; o envio foi adiado e a campanha segue", {
                  organization_id: org,
                  campaign_id: c.id,
                  error: error.message,
                  retomar_em_ms: error.retomarEmMs,
                });
              }
            } else if (doCandidato) {
              // Marca o candidato e SEGUE: a próxima rodada pega o próximo.
              // `attempted_at` já foi gravado antes do envio, então ele não
              // volta para a fila sozinho.
              await db.query(
                "update prospecting_candidates set status='failed',error=$3,updated_at=now() where organization_id=$1 and campaign_id=$2 and status='sending'",
                [org, c.id, motivo],
              );
              logger.warn("[prospecting] candidato falhou; a campanha segue", {
                organization_id: org,
                campaign_id: c.id,
                error: motivo,
              });
            } else {
              // Vale para todos: pausar é o certo, e o erro fica na campanha
              // para a tela explicar a quem for retomar.
              await db.query(
                "update prospecting_campaigns set status='paused',error=$3,updated_at=now() where organization_id=$1 and id=$2",
                [org, c.id, motivo],
              );
            }
          }
        }
        await db.query(
          "update prospecting_campaigns set updated_at=now() where organization_id=$1 and (status='running' or search_status='running' or pausada_pela_janela)",
          [org],
        );
        processed++;
      });
    } catch (error) {
      if (!(error instanceof ProspectingError && error.status === 409))
        logger.error("[prospecting] rodada falhou", {
          organization_id: org,
          // Era a constante "prospecting_tick_failed". O erro estava capturado
          // na variável e descartado na hora de escrever: o log existia e não
          // dizia nada além de "falhou" — o que é quase pior que não logar,
          // porque parece cobertura. Agora vai a causa.
          error: error instanceof Error ? error.message : String(error),
        });
    }
  }
  // Fase do PREPARO, DEPOIS de todos os blocos com bloqueio: ela é a parte lenta
  // (rede + modelo) e não pode comer o prazo do tick antes de uma organização
  // posterior ter a vez de enviar. Fora do bloqueio de cada organização; o
  // preparo tem o bloqueio próprio, o teto e o prazo dele. Uma falha daqui
  // nunca impede as outras organizações (fail-open).
  const paraPreparar = [...new Set([...organizations.map((o) => o.organization_id), ...apenasPreparo])];
  for (const org of paraPreparar) {
    if (Date.now() >= deadline) break;
    try {
      await prepararCandidatos(
        pool,
        admin,
        org,
        requestId ?? randomUUID(),
        Math.min(deadline, Date.now() + PRAZO_DO_PREPARO_MS),
        {
          // #4871: a decisão da rodada, em memória e POR EMPRESA — a empresa
          // desligada não tem o número dos leads conferido, e a ligada é preparada
          // na MESMA execução, sem uma leitura de módulos por organização. O resto
          // das dependências continua sendo o padrão do preparo.
          conferirWhatsapp: async (_admin, organizacaoId) =>
            confereWhatsapp(conferirNaInstalacao, semConferencia, organizacaoId),
        },
      );
    } catch (error) {
      logger.error("[prospecting] preparo automático falhou", {
        organization_id: org,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { processed };
}
