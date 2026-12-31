import { notFound } from "next/navigation";

import { QuadroDoModulo } from "@/components/modulo/QuadroDoModulo";
import { requireRole } from "@/lib/auth/require-role";
import { ferramentaPorSlug } from "@/lib/navigation/ferramentas-externas";
import { lerInterface } from "@/lib/navigation/interface";

export const dynamic = "force-dynamic";

/**
 * A TELA DE UMA FERRAMENTA EXTERNA EM IFRAME: `/app/ferramenta/<slug>` (#6197).
 *
 * A configuração vem de `organizations.interface_settings` da EMPRESA da sessão
 * (nunca da URL); o item é procurado já filtrado pelo papel de quem abriu e
 * precisa ser do modo `iframe`. Item de outro papel, de outra empresa, de modo
 * link ou inexistente responde 404 — mesmo silêncio do módulo conectado.
 * O iframe usa a MESMA moldura/sandbox do `QuadroDoModulo`, mas sem ponte,
 * sem token e sem `postMessage`.
 */
export default async function FerramentaExternaPage({
  params,
}: {
  params: Promise<{ ferramenta: string }>;
}) {
  const { ferramenta: slug } = await params;

  const authz = await requireRole("viewer", { resource: "organization_extensions" });
  if (!authz.ok) notFound();

  const settings = lerInterface(authz.org.interface_settings).settings;
  const platform = Boolean(authz.user.is_platform_admin && !authz.user.support);
  const ferramenta = ferramentaPorSlug(
    settings.ferramentas_externas,
    slug,
    platform,
    authz.org.role,
  );
  if (!ferramenta) notFound();

  return (
    <>
      <title>{ferramenta.nome}</title>
      <div className="h-full p-4">
        <QuadroDoModulo ferramenta={ferramenta} />
      </div>
    </>
  );
}
