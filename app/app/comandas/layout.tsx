import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { moduloDaEmpresaLigado } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * A comanda é MÓDULO DE TABELA do ADR-0002 (D2/D3): as cinco tabelas nascem em
 * `fn_financeiro_provisionar()` e só existem onde `modulos_instalados` tem a
 * linha `financeiro` ativa (#1907, item 4). Desinstalado, esta tela não existe
 * para ninguém — é o mesmo desenho de `/app/companies` (crm_b2b) e de
 * `/app/ai/atendimento` (fluxos_atendimento): a porta some, não abre vazia.
 *
 * Quem instala é quem administra a instalação, em `/admin/modulos`, com a linha
 * do catálogo que o #1907 acrescentou (`lib/modulos/catalogo.ts`).
 *
 * ─── O SEGUNDO NÍVEL (#5178) ────────────────────────────────────────────────
 *
 * Instalar é da INSTALAÇÃO; usar é da EMPRESA. Numa instalação que hospeda uma
 * agência com vários nichos, o escritório que não tem comanda precisa poder
 * dizer "aqui não" — e quem responde isso é `moduloDaEmpresaLigado`, que soma o
 * teto da instalação com `settings.financeiro.ativa` da empresa. A conjunção
 * mora lá, num lugar só: menu, tela e rota leem a mesma resposta.
 */
export default async function Layout({ children }: { children: React.ReactNode }) {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (!(await moduloDaEmpresaLigado(createAdminClient(), org.orgId, "comandas"))) notFound();
  return children;
}
