import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/materiais — a empresa CADASTRA o material que o agente envia.
 *
 * ── O que já existia, e o que esta rota acrescenta ──────────────────────────
 *
 * A tabela (`crm_materiais`), o bucket privado (`crm-materiais`) e a régua de
 * tipo/tamanho existem desde a 9222 e o #5326/#5486: `tipoDeMaterial` aceita
 * documento, imagem e vídeo, e `tamanhoDoMaterialAceito` corta o vídeo em 16 MB
 * (o teto do WhatsApp) mantendo 50 MB para o resto. O que NÃO existia era uma
 * porta: nenhuma rota gravava em `crm-materiais`, então o material só entrava
 * por inserção manual no banco, e o vídeo junto com ele.
 *
 * ═══ A régua é UMA, e é a do módulo ═══
 *
 * Esta rota NÃO tem tabela de MIME nem número de 16 MB próprio. Ela chama
 * `tipoDeMaterial` e `tamanhoDoMaterialAceito` — as mesmas funções que o turno
 * usa para decidir se manda —, e devolve o `motivo` delas ao cliente. Uma
 * segunda cópia da regra aqui divergiria do envio na primeira mudança, e a tela
 * prometeria um material que o agente não manda.
 *
 * ═══ A ORDEM, e por que cada passo está onde está ═══
 *
 *  1. `requireSupportWrite()` na primeira linha — é a cerca do acompanhamento
 *     administrativo (`verify-parte (7)`), e ela vale para toda rota mutante.
 *  2. gate `manager` — cadastrar o que a IA manda ao cliente é decisão de quem
 *     gerencia a empresa, como o catálogo de produtos.
 *  3. teto do CORPO (50 MB + envelope) — antes de materializar bytes.
 *  4. campos de texto e a lista de agentes — 422 antes de qualquer I/O.
 *  5. tipo e tamanho pela régua única — 415/413 ANTES do upload.
 *  6. **agentes conferidos contra o banco** — um id de outra empresa geraria
 *     linha inerte (o trigger da 9222 recusaria com `check_violation`, que
 *     chegaria como 500 sem nome).
 *  7. sobe → grava a linha → grava os vínculos. Se a linha falhar, o arquivo é
 *     removido; se o vínculo falhar, linha e arquivo saem. O material só chega
 *     ao modelo pela lista de `crm_materiais_do_agente` — um material sem
 *     vínculo é um cadastro que não faz nada.
 *
 * ═══ 201 e não 200 ═══
 *
 * A resposta é a LINHA criada, não um `{ ok: true }`: a tela usa o `id` para
 * marcar o material novo na lista, e o teste de rota exige persistência — o
 * caminho que grava arquivo e não grava linha já apareceu neste repo
 * (`references/teste-de-rota-que-nao-grava-nada`).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import {
  BUCKET_DOS_MATERIAIS,
  TAMANHO_MAXIMO_DO_MATERIAL,
  tamanhoDoMaterialAceito,
  tipoDeMaterial,
} from "@/lib/materiais/materiais";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Folga do envelope multipart sobre o teto do arquivo. */
const FOLGA_DO_ENVELOPE = 1_048_576;

/** O mesmo teto da descrição da ferramenta: `quando_enviar` é frase, não parágrafo. */
const QUANDO_ENVIAR_MAXIMO = 140;

/** O CHECK da tabela: 1..200 caracteres depois do `btrim`. */
const NOME_MAXIMO = 200;

/** A forma do caminho que `materialPertenceAOrganizacao` confere depois. */
const EXTENSAO_VALIDA = /^[a-z0-9]{1,8}$/;

const nomeSchema = z.string().trim().min(1).max(NOME_MAXIMO);
const quandoEnviarSchema = z.string().trim().max(QUANDO_ENVIAR_MAXIMO);
const agentesSchema = z.array(z.string().uuid()).max(50);

/** A extensão do arquivo, em minúsculas, ou `null` quando não é uma extensão. */
function extensaoDoArquivo(nome: string): string | null {
  const pedaco = nome.split(".").pop() ?? "";
  if (pedaco === nome) return null;
  const extensao = pedaco.toLowerCase();
  return EXTENSAO_VALIDA.test(extensao) ? extensao : null;
}

/** A lista de agentes vem como JSON de um campo multipart — texto, não array. */
function lerAgentes(bruto: FormDataEntryValue | null): string[] | null {
  if (bruto === null) return [];
  if (typeof bruto !== "string") return null;
  const texto = bruto.trim();
  if (texto === "") return [];
  try {
    const lido: unknown = JSON.parse(texto);
    const parsed = agentesSchema.safeParse(lido);
    return parsed.success ? [...new Set(parsed.data)] : null;
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();

  const authz = await requireRole("manager", { requestId });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;
  const user = authz.user;
  const t = (texto: string) => traduzir(texto, user.idioma);

  const corpo = await lerCorpoComTeto(req, TAMANHO_MAXIMO_DO_MATERIAL + FOLGA_DO_ENVELOPE, {
    requestId,
    idioma: user.idioma,
    acimaDoTeto: t("O arquivo passa do limite de 50 MB do material."),
  });
  if (!corpo.ok) return corpo.response;

  const form = await corpo.corpo.formData().catch(() => null);
  if (!form) {
    return fail("validation_failed", t("Requisição multipart inválida."), 400, { requestId });
  }

  const nomeLido = nomeSchema.safeParse(form.get("nome"));
  if (!nomeLido.success) {
    return fail("validation_failed", t("Dê um nome ao material (até 200 caracteres)."), 422, {
      requestId,
    });
  }
  const quandoLido = quandoEnviarSchema.safeParse(form.get("quando_enviar") ?? "");
  if (!quandoLido.success) {
    return fail(
      "validation_failed",
      t("O 'quando enviar' é uma frase de até 140 caracteres."),
      422,
      { requestId },
    );
  }
  const agentes = lerAgentes(form.get("agentes"));
  if (agentes === null) {
    return fail("validation_failed", t("A lista de agentes enviada não é válida."), 422, {
      requestId,
    });
  }

  const file = form.get("file");
  // POR FORMA, e não `instanceof File`: `instanceof` compara contra o construtor
  // do realm, e aqui há três (undici no runtime do Next, jsdom na suíte, o
  // browser). Um File legítimo do undici é `false` contra o `File` do jsdom, e
  // a guarda nunca seria exercitada por teste. O que a rota usa é `arrayBuffer()`
  // e `size`, e é isso que a forma exige.
  const pareceArquivo =
    typeof file === "object" &&
    file !== null &&
    typeof (file as { arrayBuffer?: unknown }).arrayBuffer === "function" &&
    typeof (file as { size?: unknown }).size === "number";
  if (!pareceArquivo) {
    return fail("validation_failed", t("Escolha o arquivo do material."), 422, { requestId });
  }
  const escolhido = file as unknown as File;

  const extensao = extensaoDoArquivo(escolhido.name);
  if (!extensao) {
    // Sem extensão o caminho no bucket não teria a forma que a leitura confere
    // (`FORMA_DO_ARQUIVO`), e o material nasceria ilegível para o próprio turno.
    return fail(
      "validation_failed",
      t("O arquivo precisa ter uma extensão (por exemplo .pdf, .png ou .mp4)."),
      422,
      { requestId },
    );
  }

  const caminho = `${orgId}/${randomUUID()}.${extensao}`;

  // A régua ÚNICA — a mesma que o turno chama para decidir se envia.
  const tipo = tipoDeMaterial(caminho, escolhido.type);
  if (!tipo.ok) {
    return fail("unsupported_media_type", tipo.motivo, 415, {
      requestId,
      details: { content_type_declarado: escolhido.type || null, extensao },
    });
  }

  const tamanho = tamanhoDoMaterialAceito(tipo.type, escolhido.size);
  if (!tamanho.ok) {
    return fail(
      tamanho.code === "material_grande_demais" ? "payload_too_large" : "validation_failed",
      tamanho.motivo,
      tamanho.code === "material_grande_demais" ? 413 : 422,
      {
        requestId,
        details: {
          tamanho: escolhido.size,
          maximo: tipo.type === "video" ? 16 * 1024 * 1024 : TAMANHO_MAXIMO_DO_MATERIAL,
        },
      },
    );
  }

  const admin = createAdminClient();

  // Agentes conferidos ANTES do upload: um id de outra empresa não pode virar
  // vínculo (o trigger do banco recusaria, mas chegaria como 500 sem nome).
  if (agentes.length > 0) {
    const { data: existentes, error: erroAgentes } = await admin
      .from("ai_agents")
      .select("id")
      .eq("organization_id", orgId)
      .in("id", agentes);
    if (erroAgentes) {
      logger.error("[materiais] não consegui conferir os agentes", {
        detalhe: erroAgentes.message,
        requestId,
      });
      return fail("internal_error", t("Não consegui conferir os agentes da empresa."), 500, {
        requestId,
      });
    }
    const achados = new Set((existentes ?? []).map((a: { id: string }) => a.id));
    if (achados.size !== agentes.length) {
      return fail(
        "validation_failed",
        t("Um dos agentes escolhidos não é desta empresa. Recarregue a página e escolha de novo."),
        422,
        { requestId },
      );
    }
  }

  const bytes = new Uint8Array(await escolhido.arrayBuffer());
  const { error: erroUpload } = await admin.storage
    .from(BUCKET_DOS_MATERIAIS)
    .upload(caminho, bytes, { contentType: tipo.mime, upsert: false });
  if (erroUpload) {
    logger.error("[materiais] upload falhou", { detalhe: erroUpload.message, requestId });
    return fail("internal_error", t("Falha ao guardar o arquivo do material."), 500, { requestId });
  }

  const { data: gravado, error: erroLinha } = await admin
    .from("crm_materiais")
    .insert({
      organization_id: orgId,
      nome: nomeLido.data,
      storage_path: caminho,
      mime: tipo.mime,
      tamanho: escolhido.size,
      quando_enviar: quandoLido.data,
    })
    .select("id, nome, mime, tamanho, quando_enviar, storage_path, ativo, created_at")
    .single();

  if (erroLinha || !gravado) {
    logger.error("[materiais] insert da linha falhou", {
      detalhe: erroLinha?.message,
      requestId,
    });
    // O arquivo subiu e a linha não existe: sem esta limpeza ele fica órfão no
    // bucket, e ninguém saberia por quê.
    await admin.storage
      .from(BUCKET_DOS_MATERIAIS)
      .remove([caminho])
      .catch(() => null);
    return fail("internal_error", t("Falha ao cadastrar o material."), 500, { requestId });
  }

  const materialId = (gravado as { id: string }).id;

  if (agentes.length > 0) {
    const { error: erroVinculo } = await admin.from("crm_materiais_do_agente").insert(
      agentes.map((agentId) => ({
        organization_id: orgId,
        agent_id: agentId,
        material_id: materialId,
      })),
    );
    if (erroVinculo) {
      logger.error("[materiais] vínculo com os agentes falhou", {
        detalhe: erroVinculo.message,
        requestId,
      });
      // Material sem vínculo não é oferecido a agente nenhum: desfaz os dois
      // lados em vez de deixar um cadastro que não faz nada.
      await admin.from("crm_materiais").delete().eq("id", materialId).eq("organization_id", orgId);
      await admin.storage
        .from(BUCKET_DOS_MATERIAIS)
        .remove([caminho])
        .catch(() => null);
      return fail("internal_error", t("Falha ao ligar o material aos agentes."), 500, {
        requestId,
      });
    }
  }

  // FORMA, nunca conteúdo: quem põs o material, qual tipo e quantos agentes o
  // enviam. O nome do arquivo não entra — a trilha é lida por quem opera a
  // plataforma inteira.
  await audit({
    action: "crm.material_created",
    actorUserId: user.id,
    organizationId: orgId,
    resourceType: "crm_materiais",
    resourceId: materialId,
    requestId,
    ip: ipDoCliente(req.headers),
    userAgent: req.headers.get("user-agent") ?? null,
    metadata: { mime: tipo.mime, tamanho: escolhido.size, agentes: agentes.length },
  });

  return ok({ ...(gravado as Record<string, unknown>), agentes }, { status: 201, requestId });
}
