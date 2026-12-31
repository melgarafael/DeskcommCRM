import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { ok, fail } from "@/lib/api/wrappers";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { audit } from "@/lib/audit";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import {
  IMPORT_MAX_BYTES,
  isCsvFilename,
  isXlsxFilename,
  parseImportFile,
} from "@/lib/planilha/ler-arquivo";
import { ProspectingError } from "@/lib/prospecting/provider";
import { adicionarEmpresasCamposSchema } from "@/lib/prospecting/schema";
import { lerPlanilhaDeProspeccao, PLANILHA_MAX_LINHAS } from "@/lib/prospecting/planilha";
import { adicionarEmpresasDaPlanilha } from "@/lib/prospecting/store";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };
/** Quantas recusadas voltam na resposta; o total vai à parte. */
const MAX_RECUSADAS_NA_RESPOSTA = 100;

/**
 * POST /api/v1/prospecting/adicionar — acrescenta as empresas de uma planilha
 * (.csv ou .xlsx) a uma campanha de Prospecção JÁ EXISTENTE (#4359, item 2).
 * Multipart, por isso fora da união JSON de `/api/v1/prospecting`.
 *
 * Só sessão: como a importação que cria campanha, a rota NÃO está em
 * `lib/auth/public-paths.ts` e um token leva 403. Nada do formulário vira
 * organização — ela vem da autenticação; o único campo é a campanha de destino.
 *
 * A régua de quem pode receber empresa é do serviço (`adicionarEmpresasDaPlanilha`):
 * campanha PAUSADA e não arquivada. A triagem é a MESMA da campanha nova
 * (`previaDaPlanilha`), e a escrita soma nas contagens em vez de sobrescrever.
 */
export async function POST(req: NextRequest) {
  const support = await requireSupportWrite();
  if (support) return support;
  const requestId = randomUUID();
  const auth = await resolveAuthDual(req, {
    requestId,
    resource: "prospecting",
    role: "admin",
    scope: "mcp:write",
  });
  if (!auth.ok) return auth.response;
  // A cerca da casa (`rotas-bearer-aplicam-teto-de-escrita`) exige o teto em toda
  // rota com `resolveAuthDual`; aqui o token é recusado logo abaixo, mas o teto
  // vem antes, como nas irmãs.
  const teto = await tetoDeEscritaDoToken(auth, "prospecting", requestId);
  if (teto) return teto;
  if (auth.via === "token")
    return fail("forbidden", "Adicionar empresas exige a tela.", 403, { requestId, headers });
  const org = auth.organizationId;

  // A folga cobre o envelope multipart e o campo de texto além do arquivo.
  const corpo = await lerCorpoComTeto(req, IMPORT_MAX_BYTES + 64 * 1024, {
    requestId,
    headers,
    acimaDoTeto: "Arquivo grande demais (máximo de 2 MB).",
  });
  if (!corpo.ok) return corpo.response;
  let form: FormData;
  try {
    form = await corpo.corpo.formData();
  } catch {
    return fail("validation_failed", "Envie o formulário com o arquivo da planilha.", 422, {
      requestId,
      headers,
    });
  }

  const file = form.get("file");
  if (!(file instanceof File))
    return fail("validation_failed", "Envie o arquivo no campo 'file'.", 422, {
      requestId,
      headers,
    });
  if (!isCsvFilename(file.name) && !isXlsxFilename(file.name))
    return fail("validation_failed", "Formato não suportado — envie .csv ou .xlsx.", 422, {
      requestId,
      headers,
    });
  if (file.size > IMPORT_MAX_BYTES)
    return fail("validation_failed", "Arquivo grande demais (máximo de 2 MB).", 422, {
      requestId,
      headers,
    });

  const texto: Record<string, FormDataEntryValue> = {};
  for (const [chave, valor] of form.entries()) if (chave !== "file") texto[chave] = valor;
  const campos = adicionarEmpresasCamposSchema.safeParse(texto);
  if (!campos.success)
    return fail(
      "validation_failed",
      "Confira a campanha de destino: as empresas entram numa campanha que já existe.",
      422,
      { requestId, headers },
    );

  const lido = await parseImportFile(await file.arrayBuffer(), file.name, {
    maxLinhas: PLANILHA_MAX_LINHAS,
  });
  if (!lido.ok) return fail("validation_failed", lido.error, 422, { requestId, headers });
  const planilha = lerPlanilhaDeProspeccao(lido.sheet);
  if ("erro" in planilha)
    return fail("validation_failed", planilha.erro, 422, { requestId, headers });

  const pool = getRequestPool();
  try {
    const resultado = await adicionarEmpresasDaPlanilha(
      pool,
      org,
      campos.data.campanha_id,
      planilha,
      // Quem assina o contexto da equipe: o usuário da SESSÃO, nunca um campo do corpo.
      auth.actor.type === "user" ? auth.actor.id : null,
    );
    await audit({
      action: "prospecting.changed",
      organizationId: org,
      actorUserId: auth.actor.type === "user" ? auth.actor.id : null,
      resourceType: "prospecting",
      resourceId: resultado.campaign_id,
      // Contagens apenas: sem nome de arquivo (pode ter nome de pessoa) e sem dado de linha.
      metadata: {
        operation: "adicionar_empresas",
        arquivo_bytes: file.size,
        linhas: lido.sheet.rows.length,
        inseridos: resultado.inseridos,
        ja_na_base: resultado.ja_na_base,
        recusadas: resultado.fora.length,
        motivos: resultado.resumo,
      },
      requestId,
    });
    return ok(
      {
        campaign_id: resultado.campaign_id,
        inseridos: resultado.inseridos,
        ja_na_base: resultado.ja_na_base,
        recusadas: resultado.fora.slice(0, MAX_RECUSADAS_NA_RESPOSTA),
        total_recusadas: resultado.fora.length,
        total_linhas: resultado.total_linhas,
        resumo: resultado.resumo,
      },
      { requestId, headers },
    );
  } catch (error) {
    return fail(
      "prospecting_unavailable",
      error instanceof ProspectingError
        ? error.message
        : "Não foi possível adicionar as empresas. Tente novamente.",
      error instanceof ProspectingError ? error.status : 500,
      { requestId, headers },
    );
  }
}
