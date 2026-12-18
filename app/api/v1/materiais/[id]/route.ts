/**
 * PATCH /api/v1/materiais/:id — altera um material já cadastrado (#6078).
 *
 * O cadastro (#5815) não tinha volta: nome, "quando enviar", agentes e o estado
 * `ativo` só mudavam por SQL. Esta rota altera esses quatro; o ARQUIVO não — a
 * troca pede caminho novo no bucket (a cópia da conversa tem nome determinístico
 * e seria reaproveitada com a versão antiga), e é outra fatia.
 *
 * ═══ Campo ausente não é campo vazio ═══
 *
 * Só muda o que veio no corpo. `agentes: []` desliga todos; sem `agentes`, os
 * vínculos ficam como estão. O corpo é estrito: um campo que esta rota não
 * altera (`storage_path`, `mime`) é 422, e não um silêncio que parece sucesso.
 *
 * ═══ A ordem das escritas ═══
 *
 * Tudo é conferido antes da primeira escrita (material e agentes são DESTA
 * organização — o cliente é service role, sem RLS). Depois: liga quem falta,
 * desliga quem sobra, grava a linha. Ligar vem antes de desligar para a falha no
 * meio deixar agente a MAIS, e nunca um material que ninguém envia.
 *
 * Desativar não apaga nada: o turno filtra por `ativo` na lista e de novo no
 * envio (`materiais-da-empresa.ts`), e a próxima mensagem já não o oferece.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import {
  agentesSchema,
  conferirAgentesDaOrganizacao,
  nomeSchema,
  quandoEnviarSchema,
} from "@/lib/materiais/cadastro";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const COLUNAS = "id, nome, mime, tamanho, quando_enviar, storage_path, ativo, created_at";

const alteracaoSchema = z
  .strictObject({
    nome: nomeSchema.optional(),
    quando_enviar: quandoEnviarSchema.optional(),
    agentes: agentesSchema.optional(),
    ativo: z.boolean().optional(),
  })
  .refine((corpo) => Object.values(corpo).some((valor) => valor !== undefined));

/** A recusa no vocabulário do cadastro: a pessoa lê o que corrigir, não "dados inválidos". */
function motivoDaRecusa(erro: z.ZodError): string {
  switch (erro.issues[0]?.path[0]) {
    case "nome":
      return "Dê um nome ao material (até 200 caracteres).";
    case "quando_enviar":
      return "O 'quando enviar' é uma frase de até 140 caracteres.";
    case "agentes":
      return "A lista de agentes enviada não é válida.";
    default:
      return "Dados inválidos.";
  }
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();

  const authz = await requireRole("manager", { requestId });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;
  const user = authz.user;
  const t = (texto: string) => traduzir(texto, user.idioma);

  const { id } = await ctx.params;
  const naoEncontrado = () => fail("not_found", t("Material não encontrado."), 404, { requestId });
  if (!z.string().uuid().safeParse(id).success) return naoEncontrado();

  const lido = alteracaoSchema.safeParse(await req.json().catch(() => null));
  if (!lido.success) {
    return fail("validation_failed", t(motivoDaRecusa(lido.error)), 422, { requestId });
  }
  const { agentes: agentesPedidos, ...campos } = lido.data;

  const admin = createAdminClient();
  const falha = (passo: string, detalhe: string | undefined) => {
    logger.error("[materiais] alteração falhou", { passo, detalhe, requestId });
    return fail(
      "internal_error",
      t("Não consegui salvar o material. Recarregue a página e confira antes de tentar de novo."),
      500,
      { requestId },
    );
  };

  const { data: atual, error: erroAtual } = await admin
    .from("crm_materiais")
    .select(COLUNAS)
    .eq("organization_id", orgId)
    .eq("id", id)
    .maybeSingle();
  if (erroAtual) return falha("ler o material", erroAtual.message);
  if (!atual) return naoEncontrado();

  const { data: vinculos, error: erroVinculos } = await admin
    .from("crm_materiais_do_agente")
    .select("agent_id")
    .eq("organization_id", orgId)
    .eq("material_id", id);
  if (erroVinculos) return falha("ler os agentes do material", erroVinculos.message);
  const ligados = (vinculos ?? []).map((v: { agent_id: string }) => v.agent_id);

  const agentes = agentesPedidos ? [...new Set(agentesPedidos)] : ligados;
  const ligar = agentes.filter((a) => !ligados.includes(a));
  const desligar = ligados.filter((a) => !agentes.includes(a));

  const conferidos = await conferirAgentesDaOrganizacao(admin, orgId, ligar);
  if (!conferidos.ok) {
    if (conferidos.erro !== null) return falha("conferir os agentes", conferidos.erro);
    return fail(
      "validation_failed",
      t("Um dos agentes escolhidos não é desta empresa. Recarregue a página e escolha de novo."),
      422,
      { requestId },
    );
  }

  if (ligar.length > 0) {
    // `upsert` e não `insert`: dois gestores ligando o mesmo agente ao mesmo
    // tempo querem a mesma coisa, e o segundo não deve receber um 500.
    const { error } = await admin.from("crm_materiais_do_agente").upsert(
      ligar.map((agentId) => ({ organization_id: orgId, agent_id: agentId, material_id: id })),
      { onConflict: "agent_id,material_id", ignoreDuplicates: true },
    );
    if (error) return falha("ligar agentes", error.message);
  }
  if (desligar.length > 0) {
    const { error } = await admin
      .from("crm_materiais_do_agente")
      .delete()
      .eq("organization_id", orgId)
      .eq("material_id", id)
      .in("agent_id", desligar);
    if (error) return falha("desligar agentes", error.message);
  }

  let gravado = atual;
  if (Object.keys(campos).length > 0) {
    const { data, error } = await admin
      .from("crm_materiais")
      .update(campos)
      .eq("organization_id", orgId)
      .eq("id", id)
      .select(COLUNAS)
      .maybeSingle();
    if (error) return falha("gravar o material", error.message);
    if (!data) return naoEncontrado();
    gravado = data;
  }

  // FORMA, nunca conteúdo, como no cadastro: QUAIS campos mudaram e quantos
  // agentes entraram e saíram. O estado `ativo` entra porque é o ato que tira o
  // material da boca do agente.
  await audit({
    action: "crm.material_updated",
    actorUserId: user.id,
    organizationId: orgId,
    resourceType: "crm_materiais",
    resourceId: id,
    requestId,
    ip: ipDoCliente(req.headers),
    userAgent: req.headers.get("user-agent") ?? null,
    metadata: {
      campos: [...Object.keys(campos), ...(agentesPedidos ? ["agentes"] : [])],
      agentes_ligados: ligar.length,
      agentes_desligados: desligar.length,
      ...(campos.ativo === undefined ? {} : { ativo: campos.ativo }),
    },
  });

  return ok({ ...(gravado as Record<string, unknown>), agentes }, { requestId });
}
