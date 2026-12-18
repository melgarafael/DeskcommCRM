import { notFound } from "next/navigation";

import { QuadroDoModulo } from "@/components/modulo/QuadroDoModulo";
import { requireRole } from "@/lib/auth/require-role";
import { modulosNaTela } from "@/lib/extensions/modulos-na-tela";

export const dynamic = "force-dynamic";

/**
 * A TELA DE UM MÓDULO CONECTADO: `/app/m/<slug>` (Spec 33, F4, tarefa 3).
 *
 * Componente de servidor. A sessão e a organização vêm de `requireRole("viewer")` (nunca da URL nem
 * do corpo); o módulo é procurado pelo slug DENTRE os que esta organização pode abrir agora
 * (`modulosNaTela`). Módulo desligado, removido, fora da faixa de compatibilidade ou sem endereço de
 * serviço não está na lista, e a rota responde 404 (lado seguro: na dúvida o módulo não aparece e o
 * resto do CRM segue inteiro).
 */
export default async function ModuloPage({ params }: { params: Promise<{ modulo: string }> }) {
  const { modulo: slug } = await params;

  const authz = await requireRole("viewer", { resource: "organization_extensions" });
  if (!authz.ok) notFound();

  const modulos = await modulosNaTela(authz.org.orgId, {
    ...(authz.user.idioma ? { locale: authz.user.idioma } : {}),
  });
  const modulo = modulos.find((m) => m.slug === slug);
  if (!modulo) notFound();

  return (
    <>
      <title>{modulo.titulo}</title>
      {/*
        A rota de página inteira não soma padding ao `<main>` (que já aplica
        `p-4 sm:p-6` e desconta `--faixas-de-cima` + o rodapé reservado) e
        fecha a altura na viewport: o `h-full` anterior não esticava até o
        rodapé da janela e deixava faixa morta embaixo do quadro (#6509).
      */}
      <div
        data-pagina-do-modulo=""
        className="flex h-[calc(100dvh-var(--faixas-de-cima,0px)-3.5rem-1rem-max(var(--space-6),env(safe-area-inset-bottom,0px),var(--rodape-ocupado,0px)))] min-h-0 flex-col sm:h-[calc(100dvh-var(--faixas-de-cima,0px)-3.5rem-var(--space-6)-max(var(--space-6),env(safe-area-inset-bottom,0px),var(--rodape-ocupado,0px)))]"
      >
        <QuadroDoModulo modulo={modulo} emPaginaInteira />
      </div>
    </>
  );
}
