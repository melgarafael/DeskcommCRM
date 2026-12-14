/**
 * /api/v1/hotelaria/propriedades — os hotéis (hotel, resort, pousada) da
 * empresa. T6 de docs/superpowers/plans/2026-12-03-hotelaria.md.
 *
 * GET: a lista com o estado da conexão ("Recebendo", "Com falha há N
 *   tentativas", "Nunca recebeu"). Gerente.
 * POST: cadastra o hotel. Gera o `path_token` da URL e o segredo do webhook; o
 *   segredo vai em texto SÓ nesta resposta (depois, só girando). Todo hotel tem
 *   funil (decisão 5): sem funil escolhido, o "Hospedagem" é criado — ou
 *   reaproveitado, se a rede já tem um com as cinco etapas.
 *
 * Porta, schemas e o porquê de ser só sessão: `../_configuracao.ts`.
 */
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { audit } from "@/lib/audit";
import { criarFunilDeHospedagem } from "@/lib/hotelaria/funil";
import { logger } from "@/lib/logger";
import { encryptWebhookSecret } from "@/lib/webhooks/secrets";

import {
  abrirPorta,
  caminhoDaEntrada,
  COLUNAS_DA_LISTA,
  COLUNAS_DO_DETALHE,
  corpoJson,
  criarHotelSchema,
  estadoDaConexao,
  FRASE_DA_CIFRA,
  FRASE_DE_FALHA,
  FRASE_DO_NUMERO_DE_FORA,
  gerarSegredo,
  gerarToken,
  numeroDaOrganizacao,
  paraATela,
} from "../_configuracao";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(): Promise<Response> {
  const porta = await abrirPorta("manager");
  if (!porta.ok) return porta.response;
  const { admin, orgId, requestId, t } = porta;

  const { data, error } = await admin
    .from("hotelaria_propriedades")
    .select(COLUNAS_DA_LISTA)
    .eq("organization_id", orgId)
    .order("nome", { ascending: true })
    .limit(500);
  if (error) {
    logger.error("[hotelaria.propriedades] listagem falhou", { requestId, organization_id: orgId, erro: error.message });
    return fail("internal_error", t(FRASE_DE_FALHA), 500, { requestId });
  }
  const linhas = (data ?? []) as unknown as Array<Record<string, unknown>>;
  return ok(
    linhas.map((l) => ({ ...paraATela(l), estado_da_conexao: estadoDaConexao(l) })),
    { requestId },
  );
}

export async function POST(req: NextRequest): Promise<Response> {
  const negado = await requireSupportWrite();
  if (negado) return negado;
  const porta = await abrirPorta("manager");
  if (!porta.ok) return porta.response;
  const { admin, orgId, requestId, t, userId, idioma } = porta;

  const corpo = criarHotelSchema.safeParse(await corpoJson(req));
  if (!corpo.success) {
    return fail("validation_error", t("Confira os dados do hotel."), 422, {
      requestId,
      details: { fieldErrors: z.flattenError(corpo.error).fieldErrors },
    });
  }
  const dados = corpo.data;

  try {
    if (dados.channel_session_id && !(await numeroDaOrganizacao(admin, orgId, dados.channel_session_id))) {
      return fail("validation_error", t(FRASE_DO_NUMERO_DE_FORA), 422, { requestId });
    }

    const segredo = gerarSegredo();
    const segredoCifrado = await encryptWebhookSecret(admin, segredo);
    if (!segredoCifrado) return fail("encryption_unavailable", t(FRASE_DA_CIFRA), 422, { requestId });

    const { data: criada, error } = await admin
      .from("hotelaria_propriedades")
      .insert({
        organization_id: orgId,
        nome: dados.nome,
        ...(dados.fuso ? { fuso: dados.fuso } : {}),
        horario_checkin: dados.horario_checkin ?? null,
        horario_checkout: dados.horario_checkout ?? null,
        link_de_avaliacao: dados.link_de_avaliacao ?? null,
        channel_session_id: dados.channel_session_id ?? null,
        adaptador: dados.adaptador ?? "universal",
        path_token: gerarToken(),
        segredo_cifrado: segredoCifrado,
        created_by: userId,
      })
      .select(COLUNAS_DO_DETALHE)
      .single();
    if (error || !criada) throw new Error(error?.message ?? "propriedade não gravada");
    const propriedade = criada as unknown as Record<string, unknown> & { id: string; path_token: string };

    // Todo hotel tem funil (decisão 5). Falhar aqui não desfaz o hotel: ele
    // existe, a tela mostra "sem funil" e o botão da aba Funil tenta de novo.
    // O id do funil criado agora (para auditar `funnel_created`); `null` = reaproveitado ou falhou.
    let funilNovoId: string | null = null;
    try {
      const funil = await criarFunilDeHospedagem(admin, orgId, idioma);
      const { error: erroDoFunil } = await admin
        .from("hotelaria_propriedades")
        .update({ funil_id: funil.funilId, etapa_por_status: funil.etapaPorStatus, updated_at: new Date().toISOString() })
        .eq("organization_id", orgId)
        .eq("id", propriedade.id);
      if (erroDoFunil) throw new Error(erroDoFunil.message);
      propriedade.funil_id = funil.funilId;
      propriedade.etapa_por_status = funil.etapaPorStatus;
      if (funil.criado) funilNovoId = funil.funilId;
    } catch (erro) {
      logger.error("[hotelaria.propriedades] o funil do hotel não foi criado", {
        requestId,
        organization_id: orgId,
        propriedade_id: propriedade.id,
        erro: erro instanceof Error ? erro.message : String(erro),
      });
    }

    void audit({
      action: "hotelaria.property_created",
      actorUserId: userId,
      organizationId: orgId,
      resourceType: "hotelaria_propriedade",
      resourceId: propriedade.id,
      requestId,
      metadata: { adaptador: dados.adaptador ?? "universal", funil_id: propriedade.funil_id ?? null },
    });
    if (funilNovoId) {
      void audit({
        action: "hotelaria.funnel_created",
        actorUserId: userId,
        organizationId: orgId,
        resourceType: "crm_pipeline",
        resourceId: funilNovoId,
        requestId,
        metadata: { propriedade_id: propriedade.id },
      });
    }

    return ok(
      {
        propriedade: { ...paraATela(propriedade), estado_da_conexao: estadoDaConexao(propriedade) },
        segredo,
        caminho_da_entrada: caminhoDaEntrada(propriedade.path_token),
        ...(propriedade.funil_id ? {} : { aviso: t("O hotel foi cadastrado, mas o funil não. Abra a aba Funil e jornada para criar.") }),
      },
      { status: 201, requestId },
    );
  } catch (erro) {
    logger.error("[hotelaria.propriedades] cadastro falhou", {
      requestId,
      organization_id: orgId,
      erro: erro instanceof Error ? erro.message : String(erro),
    });
    return fail("internal_error", t(FRASE_DE_FALHA), 500, { requestId });
  }
}
