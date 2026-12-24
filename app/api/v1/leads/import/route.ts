import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/leads/import — o funil a partir da planilha que a empresa já tem.
 * GET  /api/v1/leads/import — a planilha modelo, para quem não sabe por onde começar.
 *
 * Extraído do PR #418 (@clinicacentrodosorrisosc-code). A capacidade é dele; o
 * que muda é ONDE ela roda e com o quê — o racional está em
 * `lib/leads/planilha.ts`.
 *
 * ─── Desfecho POR LINHA, nunca do lote inteiro ─────────────────────────────
 *
 * Uma planilha de 400 nomes não pode morrer inteira pelo valor malformado da
 * linha 7. Linha inválida é pulada com o motivo nominal, que volta no response
 * e fica NA TELA — um toast que some em quatro segundos não serve para quem
 * precisa saber quais linhas corrigir.
 *
 * ─── Reusa `createLeadHandler`, e paga o preço disso ───────────────────────
 *
 * Cada linha passa pelo MESMO caminho de um negócio criado à mão: mesma
 * validação de etapa contra a organização, mesma `position_in_stage`, mesmo
 * `emit_event` e mesmo audit `lead.created`. Custa consultas a mais por linha, e
 * o teto de `CSV_MAX_DATA_ROWS` é o que torna o preço aceitável. A alternativa —
 * um insert em lote com a regra reescrita aqui — criaria a segunda verdade sobre
 * "como um negócio nasce", e é ela que envelhece sozinha.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { ApiError } from "@/lib/api/types";
import { comIdDaRequisicao, fail, ok } from "@/lib/api/wrappers";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { audit } from "@/lib/audit";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { contatosDonosDosExtras } from "@/lib/channels/contato-por-telefone";
import { canonicalPhoneBR, phoneLookupVariants } from "@/lib/channels/phone-variants";
import { CSV_MAX_BYTES, CSV_MAX_DATA_ROWS, decodificarCsv } from "@/lib/contacts/csv";
import { traduzir } from "@/lib/i18n/dicionario";
import { lerPlanilhaDeLeads, type ErroDaLinha } from "@/lib/leads/planilha";
import { createLeadHandler } from "@/app/api/v1/leads/_handler";
import { logger } from "@/lib/logger";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";

export const dynamic = "force-dynamic";

interface ResumoDaImportacao {
  total_linhas: number;
  criados: number;
  contatos_criados: number;
  erros: ErroDaLinha[];
  colunas_ignoradas: string[];
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  // Mesma régua do POST unitário de lead: escrita é `agent` para cima.
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "crm_leads",
    role: "agent",
    scope: "mcp:write",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "leads_import", requestId);
  if (teto) return teto;
  const { organizationId, actor, idioma } = authz;
  const orgId = organizationId;
  const t = (texto: string) => traduzir(texto, idioma ?? IDIOMA_PADRAO);

  // 64 KB de folga para o envelope multipart; o tamanho do CSV é conferido abaixo.
  const corpo = await lerCorpoComTeto(req, CSV_MAX_BYTES + 64 * 1024, {
    requestId,
    idioma: authz.idioma,
    acimaDoTeto: t("Arquivo maior que ") + `${Math.floor(CSV_MAX_BYTES / 1024 / 1024)}MB.`,
  });
  if (!corpo.ok) return corpo.response;

  let form: FormData;
  try {
    form = await corpo.corpo.formData();
  } catch {
    return fail("validation_failed", t("Envie o arquivo como multipart/form-data."), 422, {
      requestId,
    });
  }

  const arquivo = form.get("file");
  // ⚠️ POR FORMA, e não `instanceof File`, que é o que as duas rotas de
  // importação mais antigas usam.
  //
  // `instanceof` compara contra o construtor do REALM em que o código roda, e
  // aqui há três: undici (o runtime do Next), jsdom (o ambiente da suíte) e o
  // browser. O objeto que o `formData()` devolve é um File legítimo em todos, e
  // mesmo assim o `instanceof` é falso quando o construtor global vem de outro
  // realm. Consequência prática: a guarda de entrada daquelas rotas NUNCA foi
  // exercitada por teste — o único teste que as menciona lê o código-fonte
  // delas, não o comportamento. Guarda que ninguém consegue exercitar é guarda
  // que ninguém sabe se funciona.
  //
  // O que interessa é o que a rota vai FAZER com o valor: ler os bytes e o
  // tamanho. É isso que a forma abaixo exige, e é isso que um campo de texto
  // solto no multipart não tem.
  const pareceArquivo =
    typeof arquivo === "object" &&
    arquivo !== null &&
    typeof (arquivo as { arrayBuffer?: unknown }).arrayBuffer === "function" &&
    typeof (arquivo as { size?: unknown }).size === "number";
  if (!pareceArquivo) {
    return fail("validation_failed", t("Envie o arquivo no campo 'file'."), 422, { requestId });
  }
  const enviado = arquivo as unknown as File;
  // ⚠️ O funil vem do FORM, e é conferido contra a organização ativa logo
  // abaixo por `createLeadHandler` — que já responde 404 para etapa de outra
  // org e 422 para etapa que não é do funil informado. É o mesmo gate do POST
  // unitário; reescrevê-lo aqui seria a segunda verdade.
  const pipelineId = String(form.get("pipeline_id") ?? "");
  // `stage_id` é OPCIONAL de propósito: o `ImportarLeads.tsx` nunca manda esse
  // campo (comentário no próprio componente — planilha traz gente NOVA, e
  // gente nova entra na primeira etapa ABERTA do funil). Resolvida logo abaixo,
  // depois que o Supabase client existir.
  //
  // ⚠️ CONVERGÊNCIA INDEPENDENTE entre os PRs #597 e #600. O #597 REMOVEU a
  // validação que exigia `stage_id` (o front nunca manda esse campo, então ela
  // devolvia 422 em 100% das importações); o #600, saído da mesma main, envolveu
  // ESSA MESMA linha errada em `t()`. Nenhum dos dois lados sozinho está certo —
  // um devolve o bug, o outro perde a tradução. Vale a lógica do #597 com a
  // tradução do #600, e as duas frases novas entraram no dicionário.
  let stageId = String(form.get("stage_id") ?? "");
  if (!pipelineId) {
    return fail("validation_failed", t("Escolha o funil de destino."), 422, { requestId });
  }

  if (enviado.size > CSV_MAX_BYTES) {
    return fail(
      "validation_failed",
      t("Arquivo maior que ") + `${Math.floor(CSV_MAX_BYTES / 1024 / 1024)}MB.`,
      413,
      { requestId },
    );
  }

  const decodificado = decodificarCsv(await enviado.arrayBuffer());
  if ("erro" in decodificado) {
    return fail("validation_failed", t(decodificado.erro), 422, { requestId });
  }

  const lido = lerPlanilhaDeLeads(decodificado.texto, t);
  if ("erro" in lido) {
    return fail("validation_failed", lido.erro, 422, { requestId });
  }
  if (lido.leads.length > CSV_MAX_DATA_ROWS) {
    return fail(
      "validation_failed",
      `${t("A planilha tem")} ${lido.leads.length} ${t("linhas; o limite é")} ${CSV_MAX_DATA_ROWS} ${t("por importação.")}`,
      422,
      { requestId },
    );
  }

  const supabase = authz.supabase;

  if (!stageId) {
    // Primeira etapa ABERTA do funil, por posição, dentro da organização ativa —
    // nunca confia em `pipeline_id` sozinho (poderia ser de outro tenant).
    //
    // ⚠️ `is_won`/`is_lost` fora, espelhando `funilDeEntrada` em
    // `lib/leads/nascimento-do-lead.ts` — que é a irmã canônica desta consulta e
    // carrega o racional: um lead não nasce fechado, e um funil mal ordenado não
    // pode fazer alguém entrar como "Perdido". Sem os dois filtros, um funil em
    // que "Pago" foi arrastado para a primeira coluna faz a planilha inteira
    // nascer como negócio JÁ GANHO (o trigger `fn_crm_lead_close_on_stage`
    // sobrescreve o `status: "open"` que o handler grava), e no caso simétrico de
    // perda o segundo trigger aborta cada linha com `lost_reason_required` — 200
    // na tela, zero leads criados.
    const { data: primeiraEtapa, error: erroEtapa } = await supabase
      .from("crm_stages")
      .select("id")
      .eq("pipeline_id", pipelineId)
      .eq("organization_id", orgId)
      .eq("is_archived", false)
      .eq("is_won", false)
      .eq("is_lost", false)
      .order("position", { ascending: true })
      .limit(1)
      .maybeSingle();

    if (erroEtapa) {
      return fail("internal_error", erroEtapa.message, 500, { requestId });
    }
    if (!primeiraEtapa) {
      return fail("validation_failed", t("Este funil não tem etapas abertas."), 422, { requestId });
    }
    stageId = (primeiraEtapa as { id: string }).id;
  }

  const resumo: ResumoDaImportacao = {
    total_linhas: lido.leads.length + lido.erros.length,
    criados: 0,
    contatos_criados: 0,
    erros: [...lido.erros],
    colunas_ignoradas: lido.colunasIgnoradas,
  };

  // O mesmo telefone repetido na planilha vira UM contato, não N. Sem isto, uma
  // lista com três negócios do mesmo cliente criaria três contatos idênticos —
  // e o produto passaria a ter duplicata que ele mesmo fabricou.
  const contatoPorTelefone = new Map<string, string>();

  // Só os contatos que ESTA requisição criou, na ordem em que criou — é esta
  // lista que `desfazContatosCriados` devolve ao banco quando a importação cai
  // no meio (#2297, caminho 3). Os contatos que JÁ existiam não entram aqui:
  // apagá-los seria destruir dado de quem veio antes de nós.
  const contatosCriados: string[] = [];

  for (const linha of lido.leads) {
    try {
      let contactId: string | null = null;
      if (linha.telefone) {
        contactId = contatoPorTelefone.get(linha.telefone) ?? null;
        if (!contactId) {
          const { data: existente } = await supabase
            .from("contacts")
            .select("id")
            .eq("organization_id", orgId)
            // A merged row retains this number. Its live owner may list it as an extra.
            .is("is_merged_into", null)
            .in("phone_number", phoneLookupVariants(linha.telefone))
            .limit(1)
            .maybeSingle();

          // Sem principal com o número, a ficha que o tem como EXTRA é o contato:
          // o negócio entra nela, e não se tenta um insert que o banco recusaria.
          const donaDoExtra = existente
            ? null
            : ((await contatosDonosDosExtras(supabase, orgId, [linha.telefone])).get(
                canonicalPhoneBR(linha.telefone),
              ) ?? null);

          if (existente) {
            contactId = (existente as { id: string }).id;
          } else if (donaDoExtra) {
            contactId = donaDoExtra;
          } else {
            const { data: criado, error: erroContato } = await supabase
              .from("contacts")
              .insert({
                organization_id: orgId,
                display_name: linha.nome_do_contato ?? linha.title,
                phone_number: linha.telefone,
                email: linha.email,
                source: linha.source,
              })
              .select("id")
              .single();
            if (erroContato) {
              // Contato que não entra NÃO derruba o negócio: o card entra sem
              // contato e a pessoa liga o telefone depois, corrigindo um card em
              // vez de reimportar a planilha inteira.
              resumo.erros.push({
                linha: linha.linha,
                motivo: t("o contato não pôde ser criado — o negócio entrou sem ele"),
              });
            } else {
              contactId = (criado as { id: string }).id;
              resumo.contatos_criados += 1;
              contatosCriados.push(contactId);
            }
          }
          if (contactId) contatoPorTelefone.set(linha.telefone, contactId);
        }
      }

      await createLeadHandler(
        supabase,
        { organization_id: orgId, actor, requestId },
        {
          pipeline_id: pipelineId,
          stage_id: stageId,
          title: linha.title,
          description: linha.description,
          contact_id: contactId,
          value_cents: linha.value_cents,
          tags: linha.tags,
          source: linha.source,
          via_planilha: true,
        },
      );
      resumo.criados += 1;
    } catch (err) {
      // A ETAPA ERRADA DERRUBA A IMPORTAÇÃO INTEIRA, e de propósito: se a etapa
      // não é desta organização, ela não será na linha 2 nem na 300. Seguir
      // gastaria 300 tentativas para dar o mesmo erro 300 vezes.
      if (err instanceof ApiError && (err.status === 404 || err.status === 422)) {
        // O QUE JÁ TINHA SIDO FEITO NÃO PODE SOBRAR (#2297, caminho 3): o
        // contato da linha 1 é criado ANTES do `createLeadHandler` da linha 1 —
        // e a recusa da régua (422) morre a importação inteira logo em seguida.
        // Sem este desfazimento o cadastro ficava com um contato órfão que
        // ninguém pediu e que nenhum negócio aponta. Só os contatos DESTA
        // requisição, e só os que ficaram sem negócio: o de linha que já virou
        // card é do cliente e fica.
        await desfazContatosCriados(supabase, orgId, contatosCriados);
        return fail(err.code, err.message, err.status, { requestId });
      }
      resumo.erros.push({
        linha: linha.linha,
        motivo: err instanceof Error ? err.message : t("linha recusada pelo banco"),
      });
    }
  }

  await audit({
    organizationId: orgId,
    actorUserId: authz.actor.type === "user" ? authz.actor.id : null,
    actorApiTokenId: authz.apiTokenId ?? null,
    action: "lead.imported",
    resourceType: "crm_leads",
    requestId,
    metadata: {
      pipeline_id: pipelineId,
      stage_id: stageId,
      total_linhas: resumo.total_linhas,
      criados: resumo.criados,
      recusadas: resumo.erros.length,
    },
  });

  return ok(resumo, { requestId });
}

/**
 * Devolve ao banco os contatos que ESTA importação criou e que ficaram sem
 * negócio (#2297, caminho 3).
 *
 * A ordem da rota é a defeituosa: o contato nasce antes do `createLeadHandler`
 * da mesma linha, e um 404 (etapa de outra organização) ou um 422 (a régua de
 * campos obrigatórios) derruba a importação INTEIRA logo depois — a linha 1 já
 * tinha gravado o contato, e ele ficava órfão no cadastro.
 *
 * O corte é deliberado em DUAS pontas:
 *
 *   - só contatos DESTA requisição (a lista `contatosCriados`), nunca os que a
 *     busca por telefone já encontrava: apagar um contato pré-existente seria
 *     destruir dado do cliente para consertar o nosso erro;
 *   - só os que NENHUM negócio aponta (`crm_leads.contact_id`): uma linha que
 *     passou antes daquela que derrubou já nasceu com card, e o contato dela é
 *     dado de verdade.
 *
 * Nunca lança e nunca mascara o erro original: falhou, loga com os ids e a rota
 * devolve o 404/422 que a pessoa precisa ver. Um desfazimento que virasse 500
 * trocaria um resto rastreável por uma importação sem diagnóstico.
 */
async function desfazContatosCriados(
  supabase: SupabaseClient,
  orgId: string,
  ids: string[],
): Promise<void> {
  if (ids.length === 0) return;
  try {
    // Em lotes: a recusa na linha 300 traz ~300 ids, ~11 KB num `.in()` só — o
    // gateway recusava a URL e o desfazimento morria no `catch` com os órfãos lá.
    const { data: usados, error: erroDaLeitura } = await buscaEmLotes(ids, (lote) =>
      supabase.from("crm_leads").select("contact_id").eq("organization_id", orgId).in("contact_id", lote),
    );
    if (erroDaLeitura) throw new Error(erroDaLeitura.message);

    const comNegocio = new Set(
      usados.map((linha) => (linha as { contact_id: string | null }).contact_id),
    );
    const orfaos = ids.filter((id) => !comNegocio.has(id));
    if (orfaos.length === 0) return;

    const { error: erroDoDelete } = await buscaEmLotes(orfaos, async (lote) => {
      const { error } = await supabase.from("contacts").delete().eq("organization_id", orgId).in("id", lote);
      return { data: [], error };
    });
    if (erroDoDelete) throw new Error(erroDoDelete.message);
  } catch (err) {
    logger.warn("[leads.import] não devolvi os contatos criados após a recusa", {
      organizationId: orgId,
      contatos: ids,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 200),
    });
  }
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "crm_leads",
    role: "agent",
    scope: "mcp:read",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "leads_import", requestId);
  if (teto) return teto;

  // ⚠️ VALOR E TAGS ENTRE ASPAS, e não é estilo: "12.500,00" tem uma vírgula
  // dentro, e o delimitador desta planilha É a vírgula. Sem as aspas o modelo
  // que a gente entrega seria lido errado pelo importador que a gente escreveu —
  // e a primeira coisa que a pessoa faz é mandar o modelo de volta.
  const modelo = [
    "nome,nome do contato,telefone,email,valor,origem,tags,observacao",
    'Reforma do apartamento 402,Ana Souza,11988887777,ana@exemplo.com,"12.500,00",indicacao,"quente;retorno",Pediu orcamento para junho',
    'Plano anual,Bruno Lima,(21) 97777-6666,,"1.200,00",site,,Veio pelo formulario',
  ].join("\n");

  return comIdDaRequisicao(new Response(`﻿${modelo}\n`, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="modelo-leads.csv"',
      "x-request-id": requestId,
    },
  }), requestId);
}
