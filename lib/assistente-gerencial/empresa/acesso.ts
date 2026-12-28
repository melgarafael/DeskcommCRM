import "server-only";
import { destinoDaEmpresa } from "./destino";
import { requireRole } from "@/lib/auth/require-role";
import { modulosLigados } from "@/lib/instalacao/modulos";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { destinosDaInterface } from "@/lib/navigation/interface";
import { createAdminClient } from "@/lib/supabase/admin";
import { Impedimento, type ContextoPlano } from "../catalogo/preparar-plano";
export type Sessao = Pick<ContextoPlano, "org" | "usuario" | "requestId">;
export async function telasDaSessao(c: Sessao, admin = false) {
  return (await contextoDaSessao(c, admin)).telas;
}
export async function contextoDaSessao(c: Sessao, admin = false) {
  const auth = await requireRole(admin ? "admin" : "manager", {
    resource: "metrics",
    requestId: c.requestId,
  });
  if (!auth.ok || auth.org.orgId !== c.org || auth.user.id !== c.usuario)
    throw new Impedimento("Sem permissão para esta operação.");
  const db = createAdminClient();
  const [modulos, capacidades] = await Promise.all([
    modulosLigados(db, c.org),
    capacidadesDaOrganizacao(db, c.org),
  ]);
  const telas = new Set(
    destinosDaInterface(auth.org.interface_settings, false, auth.org.role, modulos, capacidades)
      .map((d) => d.href)
      .filter(destinoDaEmpresa),
  );
  return {
    telas,
    modulos,
    capacidades,
    papel: auth.org.role,
    fuso: auth.org.timezone,
    moeda: auth.org.currency,
    idioma: auth.user.idioma,
    segue_empresa: !auth.user.locale,
  };
}
