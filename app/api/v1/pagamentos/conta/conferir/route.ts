/** POST /api/v1/pagamentos/conta/conferir — refaz a lista "o que falta para cobrar" e o aviso que o gateway tiver perdido. */
import { ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { conferirConta, contaAtiva, contaParaTela } from "@/lib/pagamentos/conta";

import { portaoDosPagamentos } from "../../_portao";

export const dynamic = "force-dynamic";

export async function POST() {
  const suporte = await requireSupportWrite();
  if (suporte) return suporte;
  const p = await portaoDosPagamentos("admin");
  if (!p.ok) return p.response;
  try {
    const conta = await contaAtiva(p.admin, p.organizationId);
    if (!conta) return ok({ conta: null, lida: false, aviso_manual: null }, { requestId: p.requestId });
    const r = await conferirConta(p.admin, conta, { email: p.user.email ?? "" });
    return ok(
      { conta: contaParaTela(r.conta), lida: r.lida, aviso_manual: r.manual ?? null },
      { requestId: p.requestId, headers: { "cache-control": "no-store, max-age=0" } },
    );
  } catch (e) {
    return p.falhou(e);
  }
}
