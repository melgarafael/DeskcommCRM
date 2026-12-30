/**
 * GET   /api/v1/campaigns/:id — a campanha, com os números do snapshot.
 * PATCH /api/v1/campaigns/:id — edita o RASCUNHO.
 *
 * Só rascunho aceita edição: depois da preparação, cada destinatário carrega o
 * texto congelado com que foi preparado, e mudar a campanha ali faria a tela
 * mostrar um texto e a fila enviar outro. Para editar, volta-se ao rascunho
 * (o que invalida a lista) — e isso só vale enquanto nada saiu.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { fail, ok } from "@/lib/api/wrappers";
import { carregarCampanha } from "@/lib/campanhas/acoes";
import { ehEditavel, ehTerminal } from "@/lib/campanhas/maquina-de-estados";
import { gravarPool, lerPoolExtra } from "@/lib/campanhas/pool-de-numeros";
import { conferirIntervalo } from "@/lib/campanhas/ritmo";
import {
  decidirConteudo,
  decidirVelocidade,
  fraseDaRecusa,
  lerModoDoCanal,
} from "@/lib/campanhas/conteudo-do-canal";
import { janelasDosNumeros } from "@/lib/campanhas/janelas-dos-numeros";
import { colunasDaMidia, lerMidiaDaCampanha, prepararMidiaDaCampanha } from "@/lib/campanhas/midia";
import { variaveisDaCampanhaSchema } from "@/lib/campanhas/modelo";
import { avisoDoModoDeTesteDoCanal } from "@/lib/campanhas/modo-de-teste-do-canal";
import { editarCampanhaSchema, MENSAGEM_DA_JANELA_INVALIDA } from "@/lib/campanhas/schemas";
import { ehVelocidadeDaCampanha } from "@/lib/campanhas/tipos";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const COLUNAS =
  "id, name, description, status, channel_session_id, message_body, email_subject, base_legal, lia_ref, " +
  "audience_filter, audience_version, content_version, snapshot_total, snapshot_eligible, " +
  "snapshot_excluded, scheduled_at, prepared_at, started_at, paused_at, completed_at, " +
  "cancelled_at, failure_code, failure_detail, intervalo_segundos, intervalo_max_segundos, janela_inicio_hora, janela_fim_hora, " +
  "teto_diario, teto_horario, pipeline_id, stage_id, agent_id, created_at, created_by, " +
  "message_mode, provider_template_name, provider_template_language, provider_template_variables, velocidade, " +
  "provider_broadcast_id, split_messages, midia_storage_path, midia_media_mime, midia_media_size_bytes";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "campaigns",
    role: "manager",
    scope: "mcp:read",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "campaigns_detalhe", requestId);
  if (teto) return teto;
  const t = (texto: string) => traduzir(texto, authz.idioma ?? IDIOMA_PADRAO);
  const org = { orgId: authz.organizationId };
  const { id } = await ctx.params;

  const supabase = authz.supabase;
  const { data } = await supabase
    .from("campaigns")
    .select(COLUNAS)
    .eq("organization_id", org.orgId)
    .eq("id", id)
    .maybeSingle();
  if (!data) return fail("campanha_nao_encontrada", t("Campanha não encontrada."), 404, { requestId });

  const admin = createAdminClient();
  // O pool vem junto: a tela precisa dele para mostrar por quantos números a
  // campanha fala, e uma segunda chamada para isso seria round-trip à toa.
  const extras = await lerPoolExtra(admin, org.orgId, id);
  // A prévia da mídia salva (#6888): assina a URL se houver arquivo configurado.
  // Se o arquivo faltar no Storage, devolve `null` sem derrubar o GET da campanha.
  const midia = lerMidiaDaCampanha(
    data as {
      midia_storage_path?: string | null;
      midia_media_mime?: string | null;
      midia_media_size_bytes?: number | null;
    },
  );
  const midiaPreparada = midia ? await prepararMidiaDaCampanha(admin, org.orgId, midia) : null;
  const midiaUrl = midiaPreparada?.ok ? midiaPreparada.url : null;
  // O aviso ANTES de "Iniciar envio" (#5386, saída 2): com o número em modo de
  // teste, a lista quase inteira falha. Só é calculado onde as ações existem
  // ("ready" tem Iniciar e Enviar teste) — a contagem lê a fila, e não vale
  // pagá-la numa campanha concluída que ninguém vai iniciar.
  const status = (data as { status?: string }).status;
  const modoDeTeste =
    status === "ready"
      ? await avisoDoModoDeTesteDoCanal(admin, {
          organizationId: org.orgId,
          channelSessionId: (data as { channel_session_id?: string | null }).channel_session_id ?? null,
          campaignId: id,
        })
      : null;
  // A janela dos números, para a confirmação de "Iniciar envio" dizer se a
  // campanha sai agora ou espera (#6145). O broadcast não reveza: só o principal
  // manda (`transmissao.ts`), então só a janela dele conta.
  const { channel_session_id: principal, velocidade } = data as {
    channel_session_id?: string | null;
    velocidade?: string;
  };
  const janelas =
    status === "ready" && principal
      ? await janelasDosNumeros(admin, org.orgId, [
          principal,
          ...(velocidade === "transmissao" ? [] : extras.filter((x) => x !== principal)),
        ])
      : null;
  return ok(
    {
      ...(data as object),
      channel_session_ids: extras,
      modo_de_teste: modoDeTeste,
      janelas_dos_numeros: janelas,
      midia_url: midiaUrl,
    },
    { requestId },
  );
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;

  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "campaigns",
    role: "manager",
    scope: "mcp:write",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "campaigns_editar", requestId);
  if (teto) return teto;
  const t = (texto: string) => traduzir(texto, authz.idioma ?? IDIOMA_PADRAO);
  const org = { orgId: authz.organizationId };
  // Autor só quando é uma pessoa logada; o token entra como NULL.
  const autor = authz.actor.type === "user" ? authz.actor.id : null;
  const { id } = await ctx.params;

  const parsed = editarCampanhaSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    // A regra da janela já traz a frase que a tela mostra; os demais erros de
    // forma seguem no texto genérico (as mensagens do Zod são em inglês).
    const janelaInvalida = parsed.error.issues.some(
      (issue) =>
        issue.path[0] === "janela_fim_hora" && issue.message === MENSAGEM_DA_JANELA_INVALIDA,
    );
    return fail(
      "validation_failed",
      t(janelaInvalida ? MENSAGEM_DA_JANELA_INVALIDA : "Dados inválidos."),
      422,
      {
        requestId,
        details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
      },
    );
  }
  const entrada = parsed.data;

  // Client ADMIN na escrita (ver o comentário em `campaigns/route.ts`): o papel
  // `authenticated` só tem SELECT. O GET acima segue na sessão de propósito —
  // ali a RLS é a segunda tranca, de graça.
  const supabase = createAdminClient();
  const carregada = await carregarCampanha(supabase, org.orgId, id);
  if (!carregada.ok) {
    return fail(carregada.codigo, t(carregada.mensagem), carregada.status, { requestId });
  }
  const campanha = carregada.campanha;

  // ═══ Duas classes de campo, duas permissões ═══
  //
  // CONTEÚDO e PÚBLICO só mudam em rascunho: depois da preparação cada
  // destinatário carrega o texto congelado, e editar ali faria a tela mostrar um
  // texto e a fila enviar outro.
  //
  // RITMO muda em qualquer estado vivo, e isso é deliberado: quem vê a campanha
  // andando rápido demais precisa poder desacelerá-la AGORA. Obrigar a duplicar
  // a campanha para trocar um intervalo é obrigar a recomeçar o envio — ou, pior,
  // a deixar correndo do jeito errado porque recomeçar custa caro.
  const CAMPOS_DE_RITMO = [
    "channel_session_ids",
    "intervalo_segundos",
    "intervalo_max_segundos",
    "janela_inicio_hora",
    "janela_fim_hora",
    "teto_diario",
    "teto_horario",
    "velocidade",
    "split_messages",
  ] as const;
  const mexeEmConteudo = Object.entries(entrada).some(
    ([campo, valor]) =>
      valor !== undefined && !(CAMPOS_DE_RITMO as readonly string[]).includes(campo),
  );

  if (ehTerminal(campanha.status)) {
    return fail(
      "campanha_nao_editavel",
      t("Campanha concluída ou cancelada não muda mais. Duplique para mandar de novo."),
      409,
      { requestId },
    );
  }
  if (mexeEmConteudo && !ehEditavel(campanha.status)) {
    return fail(
      "campanha_nao_editavel",
      t("Só um rascunho aceita mudar o texto e o público. O ritmo você pode ajustar a qualquer momento."),
      409,
      { requestId },
    );
  }

  // A tela pode ter sido aberta quando a campanha ainda era texto livre; nesse
  // meio-tempo o número virou oficial e o modelo entrou. Gravar o corpo sozinho
  // deixaria o modo template com um texto que o envio ignora — peça recarregar.
  // `message_body: null` não é texto novo (é o valor que o GET devolve, ou um
  // pedido de limpar): segue o caminho de sempre, como na `main`.
  if (
    entrada.message_body != null &&
    campanha.message_mode === "template" &&
    entrada.message_mode === undefined &&
    entrada.channel_session_id === undefined
  ) {
    return fail(
      "campanha_modo_do_canal",
      t("Esta campanha passou a usar modelo aprovado. Recarregue a tela para editar o modelo."),
      422,
      { requestId },
    );
  }

  const baseLegal = entrada.base_legal ?? campanha.base_legal;
  const liaRef = entrada.lia_ref === undefined ? campanha.lia_ref : entrada.lia_ref;
  if (baseLegal === "legitimate_interest" && (liaRef ?? "").trim() === "") {
    return fail(
      "campanha_base_legal_invalida",
      t("Interesse legítimo exige a referência da avaliação (LIA)."),
      422,
      { requestId },
    );
  }

  // A27: o intervalo máximo só existe com o mínimo, e nunca abaixo dele. Quem esvazia o mínimo sem
  // dizer o máximo leva o máximo junto (a tela manda os dois, mas um cliente de API pode não mandar).
  const minimoAlvo = entrada.intervalo_segundos !== undefined ? entrada.intervalo_segundos : campanha.intervalo_segundos;
  const limparMaximo = entrada.intervalo_segundos === null && entrada.intervalo_max_segundos === undefined;
  const maximoAlvo = limparMaximo
    ? null
    : entrada.intervalo_max_segundos !== undefined
      ? entrada.intervalo_max_segundos
      : campanha.intervalo_max_segundos;
  const erroDoIntervalo = conferirIntervalo(minimoAlvo, maximoAlvo);
  if (erroDoIntervalo) {
    return fail(
      "campanha_estado_invalido",
      erroDoIntervalo === "sem_minimo"
        ? t("Para usar o intervalo máximo, preencha também o mínimo.")
        : t("O intervalo máximo não pode ser menor que o mínimo."),
      422,
      { requestId },
    );
  }

  // Funil e etapa são um par: uma etapa do funil antigo não pode ser gravada num
  // funil novo (o card de resposta nasceria com um destino impossível).
  if (entrada.pipeline_id !== undefined || entrada.stage_id !== undefined) {
    const pipelineAlvo = entrada.pipeline_id !== undefined ? entrada.pipeline_id : campanha.pipeline_id;
    const etapaAlvo = entrada.stage_id !== undefined ? entrada.stage_id : campanha.stage_id;
    if (etapaAlvo !== null && pipelineAlvo === null) {
      return fail("campanha_estado_invalido", t("Escolha o funil antes da etapa."), 422, { requestId });
    }
    if (etapaAlvo !== null && pipelineAlvo !== null) {
      const { data: etapa } = await supabase
        .from("crm_stages")
        .select("id")
        .eq("organization_id", org.orgId)
        .eq("id", etapaAlvo)
        .eq("pipeline_id", pipelineAlvo)
        .maybeSingle();
      if (!etapa) {
        return fail(
          "campanha_estado_invalido",
          t("A etapa escolhida não pertence ao funil atual da campanha. Recarregue a tela."),
          409,
          { requestId },
        );
      }
    }
  }

  const mudanca: Record<string, unknown> = { updated_by: autor };
  for (const campo of [
    "name",
    "description",
    "message_body",
    "audience_filter",
    "intervalo_segundos",
    "intervalo_max_segundos",
    "janela_inicio_hora",
    "janela_fim_hora",
    "teto_diario",
    "teto_horario",
    "split_messages",
    "channel_session_id",
    "pipeline_id",
    "stage_id",
    "agent_id",
  ] as const) {
    if (entrada[campo] !== undefined) mudanca[campo] = entrada[campo];
  }
  if (limparMaximo) mudanca.intervalo_max_segundos = null;
  if (entrada.base_legal !== undefined) mudanca.base_legal = entrada.base_legal;
  if (entrada.lia_ref !== undefined) mudanca.lia_ref = entrada.lia_ref;
  // Mexer no TEXTO sobe a versão do conteúdo: é ela que o destinatário carrega,
  // e é por ela que se sabe se a mensagem preparada é a mensagem de hoje.
  if (entrada.message_body !== undefined && entrada.message_body !== campanha.message_body) {
    mudanca.content_version = campanha.content_version + 1;
  }

  // ═══ O conteúdo segue o que o número aceita (migration 0710) ═══
  //
  // Trocar o número, o modelo, o mapa de variáveis ou os números extras passa
  // pela MESMA decisão da criação: texto livre no QR, modelo aprovado e
  // conferido no oficial, um número só quando há modelo. Trocar de número sem
  // dizer o modelo descarta o anterior — cada número tem os próprios modelos.
  // A campanha salva é a autoridade: um pedido de `message_mode: "email"` num
  // rascunho de WhatsApp não pode trocar o canal em silêncio; ele segue para a
  // conferência do número e é recusado se o número não for de e-mail.
  const ehEmail = campanha.message_mode === "email";
  // #5310: com mídia salva, o texto é legenda e tem teto próprio.
  const midiaSalva = lerMidiaDaCampanha(campanha);
  const tocaConteudo =
    (
      [
        "channel_session_id",
        "channel_session_ids",
        "message_mode",
        "email_subject",
        "provider_template_name",
        "provider_template_language",
        "provider_template_variables",
        "midia",
      ] as const
    ).some((campo) => entrada[campo] !== undefined) ||
    // Corpo sozinho também é conteúdo de e-mail — e é legenda quando a campanha
    // tem mídia: sem isto, um PATCH parcial gravaria um e-mail sem corpo ou uma
    // legenda acima do teto.
    ((ehEmail || midiaSalva !== null) && entrada.message_body !== undefined);
  if (tocaConteudo) {
    // E-mail não tem número: sem `channel_session_id` no pedido, ignora resíduo.
    const canalAlvo =
      ehEmail && entrada.channel_session_id === undefined
        ? null
        : (entrada.channel_session_id ?? campanha.channel_session_id);
    const canal = await lerModoDoCanal(supabase, org.orgId, canalAlvo);
    if (!canal.existe) {
      return fail(
        "campanha_canal_indisponivel",
        t("Escolha uma conexão de WhatsApp desta organização."),
        409,
        { requestId },
      );
    }
    const trocouDeNumero =
      entrada.channel_session_id !== undefined &&
      entrada.channel_session_id !== campanha.channel_session_id;
    const antigo = <T,>(novo: T | undefined, velho: T): T | null =>
      novo !== undefined ? novo : trocouDeNumero ? null : velho;
    const variaveisAntigas = variaveisDaCampanhaSchema.safeParse(campanha.provider_template_variables ?? {});
    const decisao = await decidirConteudo(supabase, {
      organizationId: org.orgId,
      channelSessionId: canalAlvo,
      extras: entrada.channel_session_ids ?? (await lerPoolExtra(supabase, org.orgId, id)),
      modoDoCanal: canal.modo,
      pedido: {
        message_mode: entrada.message_mode,
        // Só `undefined` herda o valor salvo; `null`/vazio explícito é recusado.
        // Com mídia, a legenda é conferida contra o corpo que a campanha VAI ter.
        message_body: entrada.message_body !== undefined ? entrada.message_body : campanha.message_body,
        // A mídia salva segue enquanto o número for por QR; num número oficial ou
        // no e-mail ela não vale, e é limpa abaixo em vez de recusar a troca.
        midia: entrada.midia !== undefined ? entrada.midia : canal.modo === "text" ? midiaSalva : null,
        email_subject: antigo(entrada.email_subject, campanha.email_subject),
        provider_template_name: antigo(entrada.provider_template_name, campanha.provider_template_name),
        provider_template_language: antigo(entrada.provider_template_language, campanha.provider_template_language),
        provider_template_variables:
          entrada.provider_template_variables ??
          (trocouDeNumero || !variaveisAntigas.success ? {} : variaveisAntigas.data),
      },
    });
    if (!decisao.ok) {
      return fail(decisao.codigo, t(decisao.mensagem), decisao.status, { requestId });
    }
    const { email_subject: assuntoDoCanal, ...restoDoConteudo } = decisao.colunas;
    Object.assign(mudanca, restoDoConteudo);
    // PATCH parcial não reescreve o campo que não veio.
    if (
      entrada.email_subject !== undefined ||
      (decisao.modo !== "email" && campanha.email_subject !== null)
    ) {
      mudanca.email_subject = assuntoDoCanal;
    }
    // A mídia só muda quando o pedido a toca; trocar para modelo/e-mail grava o
    // estado novo (o CHECK do banco recusaria mídia fora de `text`).
    if (entrada.midia !== undefined || decisao.modo !== "text") {
      Object.assign(mudanca, colunasDaMidia(decisao.modo === "text" ? decisao.midia : null));
      if (entrada.midia !== undefined) {
        mudanca.content_version = campanha.content_version + 1;
      }
    }
    if (decisao.modo === "template") mudanca.message_body = null;
    // O corpo do e-mail é gravado com o trim que a conferência fez.
    if (decisao.conteudoDeEmail && entrada.message_body !== undefined) {
      mudanca.message_body = decisao.conteudoDeEmail.corpo;
    }
    // Trocar o modelo, o mapa, o assunto ou o corpo do e-mail é trocar o texto:
    // sobe a versão do conteúdo.
    const mudouOModelo =
      decisao.colunas.provider_template_name !== campanha.provider_template_name ||
      decisao.colunas.provider_template_language !== campanha.provider_template_language ||
      decisao.colunas.email_subject !== campanha.email_subject ||
      (decisao.conteudoDeEmail !== undefined &&
        decisao.conteudoDeEmail.corpo !== (campanha.message_body ?? "").trim()) ||
      JSON.stringify(decisao.colunas.provider_template_variables) !==
        JSON.stringify(campanha.provider_template_variables ?? {});
    if (mudouOModelo && mudanca.content_version === undefined) {
      mudanca.content_version = campanha.content_version + 1;
    }
  }

  // ═══ A velocidade segue o conteúdo (migrations 0711 e 0712) ═══
  // Rápida e broadcast só com modelo. Pedida num número por QR, recusa; uma
  // campanha que trocou para um número por QR volta a gradual (a única que ali
  // existe). O broadcast pede ainda o número que o faz e variáveis de texto fixo
  // — e por isso a decisão roda também quando o modelo ou o mapa mudam.
  if (entrada.velocidade !== undefined || tocaConteudo) {
    // O mesmo resíduo não pode decidir a velocidade do canal de e-mail.
    const canalAlvo =
      (mudanca.message_mode ?? campanha.message_mode) === "email"
        ? null
        : ((mudanca.channel_session_id as string | null | undefined) ?? campanha.channel_session_id);
    const canal = await lerModoDoCanal(supabase, authz.organizationId, canalAlvo);
    const variaveis = variaveisDaCampanhaSchema.safeParse(
      mudanca.provider_template_variables ?? campanha.provider_template_variables ?? {},
    );
    const velocidade = decidirVelocidade({
      pedida: entrada.velocidade,
      atual: ehVelocidadeDaCampanha(campanha.velocidade) ? campanha.velocidade : "gradual",
      modo: (() => {
        const modo = mudanca.message_mode ?? campanha.message_mode;
        return modo === "template" ? "template" : modo === "email" ? "email" : "text";
      })(),
      transmissao: canal.existe && canal.transmissao,
      variaveis: variaveis.success ? variaveis.data : {},
    });
    if (!velocidade.ok) {
      return fail(velocidade.codigo, fraseDaRecusa(velocidade, t), velocidade.status, { requestId });
    }
    // A lista já está com o provedor: trocar a velocidade agora deixaria quem
    // está nela sem ninguém acompanhando o relatório. Para parar, cancele.
    if (campanha.provider_broadcast_id && velocidade.velocidade !== campanha.velocidade) {
      return fail(
        "campanha_transmissao_entregue",
        t("A lista já foi entregue ao provedor por broadcast. Para parar o envio, cancele a campanha."),
        409,
        { requestId },
      );
    }
    mudanca.velocidade = velocidade.velocidade;
  }

  // O compare-and-set prende o estado que foi CONFERIDO acima — não o literal
  // `draft`: ajuste de ritmo numa campanha `running` tem de passar, e continua
  // recusando se o estado mudou entre a conferência e a escrita.
  const { data, error } = await supabase
    .from("campaigns")
    .update(mudanca)
    .eq("organization_id", org.orgId)
    .eq("id", id)
    .eq("status", campanha.status)
    .select(COLUNAS)
    .maybeSingle();
  if (error) {
    const codigo = (error as { code?: string }).code;
    // Um PATCH parcial (só uma ponta da janela) pode encostar no CHECK da
    // 0375; o texto cru da restrição (`campaigns_janela_check`) nunca vai para
    // a resposta.
    if (codigo === "23514") {
      const violouJanela = error.message.includes("campaigns_janela_check");
      return fail(
        "validation_failed",
        t(violouJanela ? MENSAGEM_DA_JANELA_INVALIDA : "Dados inválidos."),
        422,
        { requestId },
      );
    }
    return fail("internal_error", error.message, 500, { requestId });
  }
  if (!data) {
    return fail(
      "campanha_nao_editavel",
      t("O estado da campanha mudou enquanto esta edição era salva. Recarregue a tela."),
      409,
      { requestId },
    );
  }

  if (entrada.channel_session_ids !== undefined) {
    const r = await gravarPool(supabase, {
      organizationId: org.orgId,
      campanhaId: id,
      principal: (data as unknown as { channel_session_id: string }).channel_session_id,
      extras: entrada.channel_session_ids,
    });
    if (!r.ok) {
      return fail(
        "campanha_canal_indisponivel",
        t("Um dos números escolhidos não é uma conexão desta organização."),
        409,
        { requestId },
      );
    }
  }

  // Editar rascunho NÃO audita: nada saiu dele, e auditar cada tecla encheria o
  // log com o que não tem consequência. Quem audita são as mudanças de estado.
  return ok({ ...(data as object), channel_session_ids: await lerPoolExtra(supabase, org.orgId, id) }, { requestId });
}
