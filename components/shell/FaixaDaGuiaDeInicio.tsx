"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";

import { dispensarGuiaDeInicio } from "@/app/actions/onboarding/dispensarGuiaDeInicio";
import { useT } from "@/hooks/i18n/useT";
import type { FaixaDaGuia } from "@/lib/onboarding/guia-de-inicio";

/**
 * Quanto falta para a empresa nova atender, em qualquer tela. O estado mora em
 * `lib/onboarding/guia-de-inicio.ts`.
 *
 * São DUAS formas do mesmo aviso. No computador ele mora no `TopBar`, que tem
 * folga: uma faixa por cima da casca, por 30 dias, tirava 47px de toda tela e
 * fazia o menu rolar em 900px (`navegacao.spec.ts`). No celular o topo não tem
 * um pixel sobrando (`TopBar.celular.test.tsx`), então ali é uma faixa.
 */
const ROTA = "/app/primeiros-passos";

function useTextoDoProgresso(guia: NonNullable<FaixaDaGuia>) {
  const t = useT();
  return {
    curto: t("Primeiros passos: {feitos} de {total}")
      .replace("{feitos}", String(guia.feitos))
      .replace("{total}", String(guia.total)),
    proximo: t("Próximo: {passo}").replace("{passo}", t(guia.proximo)),
  };
}

export function AvisoDaGuiaNoTopo({ guia }: { guia: NonNullable<FaixaDaGuia> }) {
  const { curto, proximo } = useTextoDoProgresso(guia);
  if (usePathname() === ROTA) return null;
  return (
    <Link
      href={ROTA}
      title={proximo}
      data-testid="guia-de-inicio-no-topo"
      className="hidden items-center gap-2 rounded-full border border-primary/40 bg-primary/5 px-3 py-1 text-xs font-medium whitespace-nowrap hover:bg-primary/10 lg:inline-flex"
    >
      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-primary" />
      {curto}
    </Link>
  );
}

export function FaixaDaGuiaDeInicio({ guia }: { guia: NonNullable<FaixaDaGuia> }) {
  const { curto } = useTextoDoProgresso(guia);
  if (usePathname() === ROTA) return null;
  return (
    // `div`, e não `aside`: `aside` nesta casca é o menu lateral, e a faixa vem antes dele.
    <div
      data-testid="faixa-da-guia-de-inicio"
      className="flex items-center justify-between gap-2 border-b bg-muted/95 px-4 text-sm backdrop-blur lg:hidden"
    >
      <Link
        href={ROTA}
        className="flex min-h-11 min-w-0 flex-1 items-center font-medium underline-offset-2 hover:underline"
      >
        {curto}
        <span aria-hidden className="ml-1.5">→</span>
      </Link>
      <OcultarGuiaDeInicio />
    </div>
  );
}

/** Some com o aviso nas duas formas; a action revalida a casca inteira. */
export function OcultarGuiaDeInicio({ porExtenso = false }: { porExtenso?: boolean }) {
  const t = useT();
  const [pendente, startTransition] = useTransition();
  return (
    <button
      type="button"
      disabled={pendente}
      onClick={() =>
        startTransition(async () => {
          // A action também LANÇA (resposta 500, rede caída, `mfaEmDivida()` com o rpc
          // fora): sem o catch, a rejeição sai da transição e a página inteira cai na
          // error boundary (prova pela tela do #7191, passo 7). Aqui só resta avisar.
          const falha = t("Não foi possível ocultar agora. Tente de novo.");
          try {
            const r = await dispensarGuiaDeInicio();
            if (!r.ok) toast.error(falha);
          } catch {
            toast.error(falha);
          }
        })
      }
      className="min-h-11 shrink-0 px-2 text-sm text-muted-foreground underline-offset-2 hover:underline disabled:opacity-60"
    >
      {porExtenso ? t("Não mostrar mais este aviso no topo") : t("Ocultar")}
    </button>
  );
}
