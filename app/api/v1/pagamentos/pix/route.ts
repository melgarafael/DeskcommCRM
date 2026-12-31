/**
 * /api/v1/pagamentos/pix — a chave Pix da empresa, para cobrar sem meio de pagamento
 * (Entrega 3). É para onde o dinheiro vai: só administrador, e a troca fica auditada
 * com o tipo e os quatro últimos da chave antiga e da nova.
 */
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { gravarAjustes, lerAjustes } from "@/lib/pagamentos/ajustes";
import { pixDaEmpresaSchema, type PixDaEmpresa } from "@/lib/pagamentos/pix-da-empresa";

import { portaoDosPagamentos } from "../_portao";

export const dynamic = "force-dynamic";

const resumo = (p: PixDaEmpresa | null) => (p ? { tipo: p.chave.includes("-") ? "aleatoria" : "cnpj", final: p.chave.slice(-4) } : null);
type Portao = Extract<Awaited<ReturnType<typeof portaoDosPagamentos>>, { ok: true }>;

async function trocar(p: Portao, pix: PixDaEmpresa | null) {
  const { pix: antes } = await lerAjustes(p.admin, p.organizationId);
  if (!(await gravarAjustes(p.admin, p.organizationId, { pix }))) throw new Error("chave não gravada");
  await audit({
    action: "pagamento.chave_pix_alterada",
    actorUserId: p.user.id,
    organizationId: p.organizationId,
    bypassedRls: true,
    resourceType: "organization",
    resourceId: p.organizationId,
    requestId: p.requestId,
    metadata: { antes: resumo(antes), depois: resumo(pix) },
  });
  return ok({ pix }, { requestId: p.requestId });
}

export async function GET() {
  const p = await portaoDosPagamentos("admin");
  if (!p.ok) return p.response;
  try {
    return ok({ pix: (await lerAjustes(p.admin, p.organizationId)).pix }, { requestId: p.requestId, headers: { "cache-control": "no-store" } });
  } catch (e) {
    return p.falhou(e);
  }
}

export async function PUT(req: NextRequest) {
  const suporte = await requireSupportWrite();
  if (suporte) return suporte;
  const p = await portaoDosPagamentos("admin");
  if (!p.ok) return p.response;
  const corpo = pixDaEmpresaSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) {
    const daChave = corpo.error.issues.some((i) => i.path[0] === "chave");
    return fail("validation_failed", p.t(daChave ? "Use uma chave aleatória ou o CNPJ da empresa." : "Confira o nome e a cidade de quem recebe."), 400, { requestId: p.requestId });
  }
  try {
    return await trocar(p, corpo.data);
  } catch (e) {
    return p.falhou(e);
  }
}

export async function DELETE() {
  const suporte = await requireSupportWrite();
  if (suporte) return suporte;
  const p = await portaoDosPagamentos("admin");
  if (!p.ok) return p.response;
  try {
    return await trocar(p, null);
  } catch (e) {
    return p.falhou(e);
  }
}
