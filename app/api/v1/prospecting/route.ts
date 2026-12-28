import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import type { ContextoDeCriacao } from "@/lib/api/criacao-revisada";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { createAdminClient } from "@/lib/supabase/admin";
import { capabilitiesOf } from "@/lib/channels/capabilities";
import type { ChannelProvider } from "@/lib/channels/types";
import { ProspectingError } from "@/lib/prospecting/provider";
import {
  campaignConfigSchema,
  prospectingInputSchema,
  type CampaignConfig,
  type Prospect,
} from "@/lib/prospecting/schema";
import { listarCampanhasDaLista } from "@/lib/prospecting/campanhas-da-lista";
import { arquivadaEm } from "@/lib/prospecting/arquivamento";
import { configPadraoDaOrganizacao } from "@/lib/prospecting/config-padrao";
import {
  provedorAceitaArea,
  provedorExigeCredencialDaOrganizacao,
} from "@/lib/prospecting/provedor";
import { auditarSite } from "@/lib/prospecting/site-fetch";
import {
  aprovarPrevia,
  gravarPrevia,
  previaDoAgente,
} from "@/lib/prospecting/previa";
import { gerarPreviaDoCandidato } from "@/lib/prospecting/previa-gerar";
import { enriquecerSitesPendentes } from "@/lib/prospecting/site-enrich";
import { lerPersonalizacao } from "@/lib/prospecting/personalizar";
import {
  completarLinksDoContato,
  contatoPrecisaDeLinks,
  linksDoCandidato,
} from "@/lib/prospecting/links-do-candidato";
import {
  activateCampaign,
  adjustPace,
  adjustTags,
  arquivarCampanha,
  assertCanalLivre,
  configureCredential,
  createSearch,
  desarquivarCampanha,
  descartarDesmarcadas,
  editBriefing,
  enfileirarCandidatos,
  exigirAprovacaoAntesDoPrimeiroContato,
  moverListaParaNovaCampanha,
  selecionarNaFila,
  validateConfig,
  withProspectingLock,
  type Campaign,
  type Candidate,
} from "@/lib/prospecting/store";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
const headers = { "Cache-Control": "no-store" };
const ACOES_ABERTAS_AO_TOKEN = new Set<string>(["configure", "search", "pause"]);
/**
 * Espelho SQL de `pontuarCandidato` (oferta `site` + automação via
 * `c.config->'ofertas'->>0`). Ordenação com paginação; o TS exibe badge+motivo.
 */
const ORDENACAO_POR_SCORE = `(least(greatest(coalesce((p.data->>'rating')::float, 0) - 4.0, 0), 1) * 40
  + least(coalesce((p.data->>'reviews')::int, 0), case when coalesce(c.config->'ofertas'->>0, 'site') like '%automacao%' then 150 else 100 end)
    * case when coalesce(c.config->'ofertas'->>0, 'site') like '%automacao%' then 0.4 else 0.3 end
  + case when coalesce((p.data->'site'->>'provisorio')::boolean, false) then 18
    else case coalesce(p.data->'site'->>'classe', '')
      when 'nao-medido' then 18
      when 'sem-site' then case when coalesce(c.config->'ofertas'->>0, 'site') like '%automacao%' then 20 else 30 end
      when 'agregador' then case when coalesce(c.config->'ofertas'->>0, 'site') like '%automacao%' then 20 else 30 end
      when 'site-ruim' then case when coalesce(c.config->'ofertas'->>0, 'site') like '%automacao%' then 14 else 22 end
      when 'fora-do-ar' then case when coalesce(c.config->'ofertas'->>0, 'site') like '%automacao%' then 16 else 25 end
      when 'ssl-invalido' then case when coalesce(c.config->'ofertas'->>0, 'site') like '%automacao%' then 16 else 25 end
      when 'site-ok' then case when coalesce(c.config->'ofertas'->>0, 'site') like '%automacao%' then 14 else 10 end
      else 0 end end) desc, p.created_at desc`;
function failure(error: unknown, requestId: string) {
  return fail(
    // O CÓDIGO do erro quando ele declara um (conflito de número:
    // `prospecting_channel_busy`); sem ele, o genérico de sempre.
    error instanceof ProspectingError
      ? (error.codigo ?? "prospecting_unavailable")
      : "prospecting_unavailable",
    error instanceof ProspectingError
      ? error.message
      : "Não foi possível concluir a operação. Verifique a configuração e tente novamente.",
    error instanceof ProspectingError ? error.status : 500,
    {
      requestId,
      headers,
      // `details` é o caminho para a tela oferecer "abrir essa campanha" em vez
      // de só mostrar a frase — sem ele o 409 do número ocupado obrigava o
      // operador a procurar a campanha a pé.
      ...(error instanceof ProspectingError && error.detalhes
        ? { details: error.detalhes }
        : {}),
    },
  );
}
async function validateConfigUsingPool(
  pool: ReturnType<typeof getRequestPool>,
  organizationId: string,
  config: CampaignConfig,
): Promise<CampaignConfig> {
  const client = await pool.connect();
  try {
    return await validateConfig(client, organizationId, config);
  } finally {
    client.release();
  }
}
export async function GET(req: NextRequest) {
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "prospecting",
    role: "admin",
    scope: "mcp:read",
  });
  if (!auth.ok) return auth.response;
  const ordenar = req.nextUrl.searchParams.get("ordenar");
  if (ordenar !== null && ordenar !== "score")
    return fail("validation_failed", "Ordenação inválida: use 'score' ou omita.", 422, {
      requestId,
      headers,
    });
  try {
    const db = getRequestPool();
    const org = auth.organizationId;
    const ordemCandidatos =
      ordenar === "score" ? ORDENACAO_POR_SCORE : "p.created_at desc";
    const [settings, campaigns, candidates, agents, channels, stages, organizacao] = await Promise.all([
      db.query("select organization_id from prospecting_settings where organization_id=$1", [org]),
      // #4947: a contagem do cartão vem das LINHAS da lista, e não da coluna
      // `result_count` — ver `campanhas-da-lista.ts`. A ordem (#4359) e o teto de 50
      // continuam lá, junto da explicação.
      listarCampanhasDaLista(db, org),
      db.query(
        `select p.id,p.campaign_id,p.data,p.status,p.selected,p.error,p.lead_id,p.conversation_id,p.attempted_at,p.automatic_sends,p.exit_offered_at,m.status as message_status,ct.is_blocked,case when l.stage_id::text=c.config->>'qualified_stage_id' then 'qualified' when v.last_inbound_at is not null then 'replied' else p.status end as progress from prospecting_candidates p join prospecting_campaigns c on c.organization_id=p.organization_id and c.id=p.campaign_id left join crm_leads l on l.organization_id=p.organization_id and l.id=p.lead_id left join conversations v on v.organization_id=p.organization_id and v.id=p.conversation_id left join messages m on m.organization_id=p.organization_id and m.id=p.message_id left join contacts ct on ct.organization_id=p.organization_id and ct.id=p.contact_id where p.organization_id=$1 and not ($2::boolean and coalesce(ct.is_personal, false)) order by ${ordemCandidatos} limit 5000`,
        // Token não lê candidato que é contato pessoal; a tela da empresa lista todos.
        [org, auth.via === "token"],
      ),
      db.query(
        "select id,name from ai_agents where organization_id=$1 and published_version_id is not null and archived_at is null and paused_at is null and operation_mode='automatic' order by name",
        [org],
      ),
      db.query(
        "select id,display_name,phone_number,provider,status from channel_sessions where organization_id=$1 and archived_at is null order by created_at",
        [org],
      ),
      db.query(
        "select s.id,s.name,s.pipeline_id,p.name as pipeline_name from crm_stages s join crm_pipelines p on p.id=s.pipeline_id and p.organization_id=s.organization_id where s.organization_id=$1 and not s.is_archived and not s.is_won and not s.is_lost order by p.name,s.position",
        [org],
      ),
      // O idioma da ORGANIZAÇÃO, a mesma fonte do rodapé que o worker envia: a dica
      // da tela cita a frase enviada, não a do idioma da interface. `settings` traz
      // a personalização da prospecção (voz e vocabulário).
      db.query<{ settings: unknown; locale: string | null }>(
        "select settings, locale from organizations where id=$1",
        [org],
      ),
    ]);
    // A tela só promete "Gerando prévia…" a uma campanha sem agente se existe um
    // agente padrão para escrevê-la (`config-padrao.ts`). Falha aqui não derruba a lista.
    const previaPadrao = await configPadraoDaOrganizacao(db, org)
      .then((p) => p !== null)
      .catch(() => false);
    // `configured` libera a busca na tela. O `local-http` (#2942) não grava chave
    // por organização (a URL é da instalação), então a linha em
    // prospecting_settings nunca existe para ele. Escolha desconhecida cai na
    // régua antiga: a busca falha fechado no POST, a lista não cai aqui.
    const configured =
      !!settings.rows.length ||
      !(await provedorExigeCredencialDaOrganizacao(db, org).catch(() => true));
    // A tela só oferece o mapa com raio a quem o provedor atende (`area-da-busca.ts`).
    // Escolha desconhecida não derruba a lista: sem mapa, e a busca falha fechado no POST.
    const aceitaArea = await provedorAceitaArea(db, org).catch(() => false);
    const personalizacao = lerPersonalizacao(
      (organizacao.rows[0] as { settings?: unknown } | undefined)?.settings,
    );
    return ok(
      {
        configured,
        aceita_area: aceitaArea,
        campaigns,
        candidates: candidates.rows,
        previa_padrao: previaPadrao,
        personalizacao,
        agents: agents.rows,
        channels: channels.rows.filter((c) => {
          try {
            return capabilitiesOf(c.provider as ChannelProvider).freeformOutsideWindow;
          } catch {
            return false;
          }
        }),
        stages: stages.rows,
        organization_locale: organizacao.rows[0]?.locale ?? null,
      },
      { requestId, headers },
    );
  } catch (error) {
    return failure(error, requestId);
  }
}
export async function POST(
  req: NextRequest,
  ctx: ContextoDeCriacao<{ versao: string; lista: string }> = { params: Promise.resolve({}) },
) {
  const support = await requireSupportWrite();
  if (support) return support;
  const requestId = ctx.revisao?.id ?? randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "prospecting",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  const teto = await tetoDeEscritaDoToken(auth, "prospecting", requestId);
  if (teto) return teto;

  const parsed = prospectingInputSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return fail(
      "validation_failed",
      "Confira os campos: público, região, limites e configuração da campanha.",
      422,
      { requestId, headers },
    );
  const body = parsed.data;
  if (
    ctx.revisao &&
    (body.action !== "select" ||
      body.candidate_ids.length !== 1 ||
      auth.via !== "session" ||
      auth.actor.type !== "user" ||
      auth.actor.id !== ctx.revisao.usuario ||
      auth.organizationId !== ctx.revisao.empresa)
  ) return fail("conflict", "Os dados mudaram. Peça uma nova revisão.", 409, { requestId, headers });
  // Lista de PERMISSÃO, não de negação: iniciar e retomar campanha ENVIAM
  // mensagem a quem nunca falou com a empresa, e a #1875 pede o envio sob
  // controle humano. Ação nova da prospecção nasce fechada ao token até alguém
  // decidir abri-la aqui.
  if (auth.via === "token" && !ACOES_ABERTAS_AO_TOKEN.has(body.action))
    return fail(
      "forbidden",
      "Por token, a prospecção só configura, pesquisa e pausa. Iniciar ou retomar campanha exige a tela: o envio fica sob controle de uma pessoa.",
      403,
      { requestId, headers },
    );
  const org = auth.organizationId;
  try {
    const pool = getRequestPool();
    const admin = createAdminClient();
    let result: unknown;
    let auditMetadata: Record<string, unknown> = { operation: body.action };
    if (body.action === "configure") {
      await configureCredential(pool, admin, org, body.api_key);
      result = { configured: true };
    } else if (body.action === "search")
      result = await createSearch(pool, admin, org, body.request_id, body.search);
    else if (body.action === "start")
      result = await activateCampaign(pool, admin, org, body.id, body.config);
    else if (body.action === "pause") {
      // Pause does not wait for the worker lock; the delivery guard sees it before sending.
      // #4830/#4847: a rota aceita TAMBÉM a campanha que a janela pausou
      // (`status='paused'` com a marca), gravando `pausada_pela_janela=false` —
      // sem isso, quem quer parar às 14h a campanha da manhã não consegue: o
      // tick a retoma às 7h do dia seguinte. A expressão do `SET` lê o valor
      // ANTIGO da linha (regra do Postgres): o motivo da pausa automática, que
      // diz "volta sozinha", é limpo só nesse caso; a pausa de uma `running`
      // segue intacta, erro anterior incluso. Pausa manual, arquivamento e
      // início limpam a marca — uma campanha que a pessoa pausou não volta sozinha nunca.
      const changed = await pool.query(
        "update prospecting_campaigns set status='paused',pausada_pela_janela=false,error=case when status='paused' and pausada_pela_janela then null else error end,updated_at=now() where organization_id=$1 and id=$2 and (status='running' or (status='paused' and pausada_pela_janela)) returning id",
        [org, body.id],
      );
      if (!changed.rows.length)
        throw new ProspectingError("Campanha em execução não encontrada.", 404);
      result = { paused: true };
    } else if (body.action === "adjust_pace") {
      const { previous, next } = await adjustPace(pool, org, body.id, {
        daily_limit: body.daily_limit,
        interval_minutes: body.interval_minutes,
      });
      result = next;
      // O histórico precisa dizer DE QUANTO PARA QUANTO — só o nome da ação não diz.
      auditMetadata = { operation: body.action, previous, next };
    } else if (body.action === "move_list") {
      const movida = await moverListaParaNovaCampanha(pool, org, body.id, body.request_id);
      result = movida;
      // Só contagens e ids de campanha: nenhuma linha de empresa vai para a trilha.
      auditMetadata = {
        operation: body.action,
        new_campaign_id: movida.campaign_id,
        moved: movida.moved,
        repeated: movida.repeated,
      };
    } else if (body.action === "adjust_tags") {
      // Mesma régua do ritmo (spec 27): só campanha pausada, e a auditoria diz de quanto para quanto.
      const { previous, next } = await adjustTags(pool, org, body.id, body.contact_tags);
      result = next;
      auditMetadata = { operation: body.action, previous, next };
    } else if (body.action === "edit_briefing") {
      // Mesma régua do ritmo (#4570): só campanha pausada. O texto e as ofertas são
      // lidos da config a cada turno, então o que se grava aqui alcança as próximas
      // conversas — e o histórico já trocado não é reescrito. A auditoria guarda o
      // texto anterior, que é o único registro de como a campanha falava antes.
      const { previous, next } = await editBriefing(pool, org, body.id, {
        instruction: body.instruction,
        qualification: body.qualification,
        ofertas: body.ofertas,
        usar_ficha_digital: body.usar_ficha_digital,
        fonte_da_abordagem: body.fonte_da_abordagem,
      });
      result = next;
      auditMetadata = { operation: body.action, previous, next };
    } else if (body.action === "select") {
      result = await withProspectingLock(pool, org, async (db) => {
        const campaign = (
          await db.query(
            "select id from prospecting_campaigns where organization_id=$1 and id=$2 and status='draft'",
            [org, body.id],
          )
        ).rows[0];
        if (!campaign)
          throw new ProspectingError("A campanha não está em preparação para selecionar empresas.", 409);
        if (ctx.revisao) {
          const { rows } = await db.query<{ id: string }>(
            `update prospecting_candidates p
             set selected = $3, updated_at = now()
             from prospecting_campaigns c
             where p.organization_id = $1 and p.campaign_id = $2 and p.id = $4
               and p.status = 'new' and p.updated_at = $5::timestamptz and p.selected <> $3
               and c.organization_id = p.organization_id and c.id = p.campaign_id
               and c.status = 'draft' and c.name = $6
             returning p.id`,
            [org, body.id, body.selected, body.candidate_ids[0], ctx.revisao.versao, ctx.revisao.lista],
          );
          if (rows.length !== 1)
            throw new ProspectingError("Os dados mudaram. Peça uma nova revisão.", 409);
          return { selected: body.selected, candidates_id: rows.map((row) => row.id) };
        }
        const { rows } = await db.query<{ id: string }>(
          "update prospecting_candidates set selected=$3,updated_at=now() where organization_id=$1 and campaign_id=$2 and status='new' and id=any($4::uuid[]) returning id",
          [org, body.id, body.selected, body.candidate_ids],
        );
        return { selected: body.selected, candidates_id: rows.map((r) => r.id) };
      });
    } else if (body.action === "select_in_queue") {
      const fila = await selecionarNaFila(pool, org, body.id, body.candidate_ids, body.selected);
      result = fila;
      // Quantas empresas de fato mudaram (o servidor ignora as que não podiam mudar).
      auditMetadata = {
        operation: body.action,
        selected: body.selected,
        changed: fila.changed_ids.length,
      };
    } else if (body.action === "discard_unselected") {
      const descarte = await descartarDesmarcadas(pool, org, body.id);
      result = descarte;
      // O histórico precisa dizer QUANTAS linhas saíram: apagar é o único gesto desta rota
      // que não tem volta, e "alguém excluiu" sem número não deixa conferir nada depois.
      auditMetadata = { operation: body.action, discarded: descarte.discarded };
    } else if (body.action === "reanalisar_site") {
      const reanalise = await withProspectingLock(pool, org, async (db) => {
        const alvos = (
          await db.query<{ id: string; website: string | null }>(
            "select id, data->>'website' as website from prospecting_candidates where organization_id=$1 and campaign_id=$2 and id=any($3::uuid[])",
            [org, body.id, body.candidate_ids],
          )
        ).rows;
        const agoraIso = new Date().toISOString();
        const classes: Record<string, number> = {};
        let reenriquecidos = 0;
        for (const alvo of alvos) {
          if (!alvo.website || alvo.website.trim() === "") continue;
          try {
            const veredito = await auditarSite(alvo.website, agoraIso);
            const atualizado = await db.query(
              "update prospecting_candidates set data = data || jsonb_build_object('site', $4::jsonb), updated_at = now() where organization_id=$1 and campaign_id=$2 and id=$3",
              [org, body.id, alvo.id, JSON.stringify(veredito)],
            );
            if ((atualizado.rowCount ?? 0) > 0) {
              reenriquecidos++;
              classes[veredito.classe] = (classes[veredito.classe] ?? 0) + 1;
            }
          } catch {
            continue;
          }
        }
        return { reenriquecidos, classes };
      });
      result = reanalise;
      auditMetadata = {
        operation: body.action,
        reenriquecidos: reanalise.reenriquecidos,
        classes: reanalise.classes,
      };
    } else if (body.action === "prever_abordagem") {
      // Gera a copy, GUARDA a prévia no candidato (B1) e audita. Deixou de ser
      // somente leitura: a copy que a pessoa revisa vira o rascunho que o tick
      // envia, e a gravação precisa de trilha.
      const linhas = await pool.query(
        "select pc.id, pc.data, pc.status, pc.contact_id, pc.campaign_id, c.config, c.search, c.status as campaign_status from prospecting_candidates pc join prospecting_campaigns c on c.organization_id=pc.organization_id and c.id=pc.campaign_id where pc.organization_id=$1 and pc.campaign_id=$2 and pc.id=$3",
        [org, body.id, body.candidate_id],
      );
      const linha = linhas.rows[0] as
        | {
            id: string;
            data: Prospect;
            status: string;
            contact_id: string | null;
            config: unknown;
            search: { niche?: string };
            campaign_status: string;
          }
        | undefined;
      if (!linha) throw new ProspectingError("Candidato não encontrado.", 404);
      // A geração mora em `gerarPreviaDoCandidato` (B2), a MESMA que o preparo
      // automático do tick chama: o que o operador revisa aqui e o que o sistema
      // guarda sozinho saem do mesmo código. Esta rota só traduz o motivo em HTTP.
      // Campanha ainda sem agente (busca nova): a prévia usa o agente PADRÃO da
      // organização, como o preparo automático — o botão e o tick não divergem.
      if (body.config && linha.campaign_status !== "draft" && linha.campaign_status !== "paused")
        throw new ProspectingError("Pause a campanha antes de preparar ou revisar uma prévia.", 409);
      const configParaPrevia = body.config
        ? await validateConfigUsingPool(pool, org, body.config)
        : linha.config;
      const configDaCampanha = campaignConfigSchema.safeParse(configParaPrevia);
      const padrao =
        configDaCampanha.success && configDaCampanha.data.agent_id
          ? null
          : await configPadraoDaOrganizacao(pool, org);
      const gerada = await gerarPreviaDoCandidato(
        pool,
        org,
        padrao ? { ...linha, config: padrao.config } : { ...linha, config: configParaPrevia },
      );
      if (!gerada.ok) {
        if (gerada.motivo === "auditoria_pendente")
          // Quem tem site na web e ainda espera a auditoria. Quem não tem site
          // próprio já tem `sem-site` derivado e nunca cai aqui.
          throw new ProspectingError(
            "Auditoria pendente para este candidato. Aguarde o tick ou use Reanalisar site.",
            409,
          );
        // Config parcial salva pelo meio (sem `agent_id`) não é campanha
        // configurada: 422 que a tela entende, não um ZodError (500).
        if (gerada.motivo === "sem_agente")
          throw new ProspectingError("Escolha o agente da campanha para pré-visualizar.", 422);
        throw new ProspectingError(`A IA não produziu uma abordagem: ${gerada.detalhe}.`, 422);
      }
      const { previa, estrategia, score } = gerada;
      // A prévia é ancorada na CHAVE da auditoria, nunca num instante solto.
      // FAIL-OPEN: se a gravação falhar, a pessoa ainda recebe a copy
      // (`salva:false`) — perder a prévia por erro de escrita seria pior do que
      // não guardá-la. O log NUNCA carrega o TEXTO.
      let salva = false;
      try {
        await gravarPrevia(pool, {
          organizationId: org,
          campaignId: body.id,
          candidateId: body.candidate_id,
          previa,
        });
        salva = true;
        await audit({
          action: "prospecting.preview_saved",
          organizationId: org,
          actorUserId: auth.actor.type === "user" ? auth.actor.id : null,
          actorApiTokenId: auth.apiTokenId ?? null,
          resourceType: "prospecting",
          resourceId: body.candidate_id,
          metadata: { operation: body.action, score: score?.valor ?? null },
          requestId,
        });
      } catch (error) {
        logger.warn("prospecting.preview_not_saved", {
          requestId,
          campaignId: body.id,
          candidateId: body.candidate_id,
          message: error instanceof Error ? error.message : "erro desconhecido",
        });
      }
      result = { mensagem: gerada.texto, estrategia, score, salva };
    } else if (body.action === "aprovar_previa") {
      if (auth.actor.type !== "user")
        return fail("forbidden", "A aprovação da primeira abordagem exige uma sessão humana.", 403, {
          requestId,
          headers,
        });
      const aprovadoEm = new Date().toISOString();
      result = await withProspectingLock(pool, org, async (db) => {
        const linha = (
          await db.query<{
            id: string;
            data: Prospect;
            status: string;
            selected: boolean;
            config: unknown;
            campaign_status: string;
          }>(
            "select pc.id,pc.data,pc.status,pc.selected,c.config,c.status as campaign_status from prospecting_candidates pc join prospecting_campaigns c on c.organization_id=pc.organization_id and c.id=pc.campaign_id where pc.organization_id=$1 and pc.campaign_id=$2 and pc.id=$3",
            [org, body.id, body.candidate_id],
          )
        ).rows[0];
        if (!linha) throw new ProspectingError("Candidato não encontrado.", 404);
        if (linha.selected === false || !["new", "queued"].includes(linha.status))
          throw new ProspectingError("Só é possível aprovar uma empresa ainda não abordada e selecionada.", 409);
        if (!["draft", "paused"].includes(linha.campaign_status))
          throw new ProspectingError("Pause a campanha antes de aprovar a prévia.", 409);
        const configBruta = body.config ?? campaignConfigSchema.parse(linha.config);
        const config = await validateConfig(db, org, configBruta);
        const previa = previaDoAgente(linha.data, config.agent_id, config.briefing_editado_em, config.fonte_da_abordagem ?? "estrategia");
        if (!previa)
          throw new ProspectingError("Gere uma nova prévia com o agente escolhido antes de aprová-la.", 409);
        const gravada = await aprovarPrevia(db, {
          organizationId: org,
          campaignId: body.id,
          candidateId: body.candidate_id,
          agentId: config.agent_id,
          baseadaEm: previa.baseada_em,
          geradaEm: previa.gerada_em,
          approverUserId: auth.actor.id,
          approvedAt: aprovadoEm,
        });
        if (!gravada) throw new ProspectingError("A prévia mudou. Gere e revise a versão atual.", 409);
        return { approved: true, approved_at: aprovadoEm };
      });
      await audit({
        action: "prospecting.preview_approved",
        organizationId: org,
        actorUserId: auth.actor.type === "user" ? auth.actor.id : null,
        resourceType: "prospecting",
        resourceId: body.candidate_id,
        metadata: { campaignId: body.id },
        requestId,
      });
      return ok(result, { requestId, headers });
    } else if (body.action === "verificar_sites") {
      // "Verificar agora" (spec 24): ADIANTA o que o preparo automático do tick
      // faria sozinho (`prepararCandidatos`) — o MESMO enriquecimento, com teto de
      // 30 candidatos e prazo de lote por dentro, então a requisição termina e o
      // lock não fica preso. Diferente do tick, esta rota segura o bloqueio da
      // organização enquanto roda; o tick não. Pode ser chamado de novo enquanto
      // houver "A verificar".
      const enriquecido = await withProspectingLock(pool, org, async (db) =>
        enriquecerSitesPendentes(db, org, requestId, Date.now() + 120_000, body.id),
      );
      result = enriquecido;
      auditMetadata = {
        operation: body.action,
        enriquecidos: enriquecido.enriquecidos,
        classes: enriquecido.classes,
      };
    } else if (body.action === "completar_fichas") {
      // "Completar fichas" (spec 26 §3.3): para cada candidato da campanha que já tem
      // contato, acrescenta à ficha os links que faltam (o que a pessoa digitou fica).
      // Teto de 100 GRAVAÇÕES por clique: quem já está completo não escreve e não conta
      // no teto, então clicar de novo avança. `faltam` = quem ainda precisa depois do
      // teto, medido só por leitura (mesmo predicado da escrita). Ordem por id: a mesma
      // em todo clique. Toda leitura e escrita filtra `organization_id` (fonte: a sessão).
      const TETO_DE_GRAVACOES = 100;
      const resumo = await withProspectingLock(pool, org, async (db) => {
        const candidatos = (
          await db.query<{ contact_id: string; data: Prospect }>(
            "select contact_id, data from prospecting_candidates where organization_id=$1 and campaign_id=$2 and contact_id is not null order by id",
            [org, body.id],
          )
        ).rows;
        let completadas = 0;
        let jaCompletas = 0;
        let semLinks = 0;
        let faltam = 0;
        for (const candidato of candidatos) {
          const links = linksDoCandidato(candidato.data);
          if (Object.keys(links).length === 0) {
            semLinks++;
            continue;
          }
          if (completadas >= TETO_DE_GRAVACOES) {
            if (await contatoPrecisaDeLinks(db, org, candidato.contact_id, links)) faltam++;
            else jaCompletas++;
            continue;
          }
          if (await completarLinksDoContato(db, org, candidato.contact_id, links)) completadas++;
          else jaCompletas++;
        }
        return { completadas, ja_completas: jaCompletas, sem_links: semLinks, faltam };
      });
      result = resumo;
      // Sem endereços na trilha: só contagens (o log não carrega dado de contato).
      auditMetadata = {
        operation: body.action,
        completadas: resumo.completadas,
        ja_completas: resumo.ja_completas,
        sem_links: resumo.sem_links,
      };
    } else if (body.action === "arquivar" || body.action === "desarquivar") {
      // #4359 — ARQUIVAR NÃO EXCLUI. O único efeito é o marcador `config.arquivada_em`
      // (e a pausa de uma campanha que estava `running`): negócio, conversa,
      // candidato e custo ficam intactos. Fechada ao token, porque esconder campanha
      // é gesto de quem está lendo a lista.
      const arquivamento =
        body.action === "arquivar"
          ? await arquivarCampanha(pool, org, body.id)
          : await desarquivarCampanha(pool, org, body.id);
      result = arquivamento;
      // O estado DEPOIS do gesto vai para a trilha: "arquivei" sem dizer que a
      // campanha ficou pausada não deixa conferir, depois, se o envio parou.
      auditMetadata = {
        operation: body.action,
        ja_estava: arquivamento.ja_estava,
        status: arquivamento.status,
      };
    } else {
      result = await withProspectingLock(pool, org, async (db) => {
        const c = (
          await db.query<Campaign>(
            "select * from prospecting_campaigns where organization_id=$1 and id=$2 and status='paused'",
            [org, body.id],
          )
        ).rows[0];
        if (!c?.config) throw new ProspectingError("Campanha pausada não encontrada.", 404);
        // #4359: campanha ARQUIVADA não retoma pelo servidor. Ela saiu da lista para
        // não ser mais vista; voltar a enviar sem passar pelo "desarquivar" seria uma
        // campanha invisível disparando mensagem. Desarquivar primeiro devolve o
        // cartão à lista, e aí o Retomar vira um gesto de quem está vendo a campanha.
        if (arquivadaEm(c.config))
          throw new ProspectingError("Desarquive a campanha antes de retomar.", 409);
        const config = await validateConfig(db, org, c.config);
        // A MESMA régua do `start` (#3896): a retomada também é do NÚMERO. Com
        // a checagem só no início, retomar uma campanha pausada continuava
        // travada pela organização — o caminho inverso do mesmo defeito.
        await assertCanalLivre(db, org, body.id, config.channel_session_id);
        // Aprovação da prévia é OPÇÃO da campanha (desligada por padrão): só com
        // ela ligada a retomada confere quem ainda não recebeu o primeiro contato.
        if (config.exigir_aprovacao_da_previa) {
          const candidatos = await db.query<{
            id: string;
            data: Prospect;
            phone: string | null;
            selected: boolean;
            automatic_sends: number;
          }>(
            "select id,data,phone,selected,automatic_sends from prospecting_candidates where organization_id=$1 and campaign_id=$2 and status='queued' and selected is not false and coalesce(automatic_sends,0)=0",
            [org, body.id],
          );
          exigirAprovacaoAntesDoPrimeiroContato(candidatos.rows, config);
        }
        // #4359, item 2: a campanha pausada pode ter recebido empresas novas
        // (`/api/v1/prospecting/adicionar`), que nascem `new`. RETOMAR é o
        // momento de colocá-las na fila com a MESMA triagem da ativação — sem
        // isto a planilha adicionada nunca seria abordada, porque o tick só lê
        // `queued`. Vem DEPOIS de toda recusa (número ocupado, prévia pendente), como
        // no `activateCampaign`: o `on_start` cria contato, negócio e conversa, e o
        // lock não abre transação — um 409 depois deixaria isso gravado.
        const novas = (
          await db.query<Candidate>(
            "select * from prospecting_candidates where organization_id=$1 and campaign_id=$2 and status='new' order by created_at,id",
            [org, body.id],
          )
        ).rows;
        if (novas.length) {
          exigirAprovacaoAntesDoPrimeiroContato(novas, config);
          await enfileirarCandidatos(db, admin, org, c, config, novas);
        }
        try {
          await db.query(
            "update prospecting_campaigns set status='running',pausada_pela_janela=false,channel_session_id=$3,error=null,channel_down_since=null,next_send_at=greatest(next_send_at,now()+interval '1 minute'),updated_at=now() where organization_id=$1 and id=$2",
            [org, body.id, config.channel_session_id],
          );
        } catch (error) {
          // 23505 = `prospecting_one_running_canal`: alguém ocupou o número
          // entre a checagem e o UPDATE. Vira o MESMO 409 com o nome de quem
          // ocupa — nunca um 500.
          if ((error as { code?: string }).code === "23505")
            await assertCanalLivre(db, org, body.id, config.channel_session_id);
          throw error;
        }
        return { resumed: true };
      });
    }
    const resourceId = "id" in body ? body.id : null;
    // A prévia audita DENTRO do bloco (só quando a gravação venceu): aqui é só
    // devolver, para não gravar uma trilha de "changed" que não houve.
    if (body.action === "prever_abordagem") return ok(result, { requestId, headers });
    await audit({
      action: "prospecting.changed",
      organizationId: org,
      actorUserId: auth.actor.type === "user" ? auth.actor.id : null,
      actorApiTokenId: auth.apiTokenId ?? null,
      resourceType: "prospecting",
      resourceId,
      metadata: auditMetadata,
      requestId,
    });
    return ok(result, { requestId, headers });
  } catch (error) {
    return failure(error, requestId);
  }
}
