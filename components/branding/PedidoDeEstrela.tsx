"use client";

import { useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";

/**
 * O pedido de estrela no GitHub — uma vez, e dispensável.
 *
 * Quem decide SE aparece é o servidor (`enderecoDaEstrelaPara`): este
 * componente só existe quando recebeu o endereço. Aqui se decide apenas se
 * esta pessoa já respondeu.
 *
 * ─── Por que `localStorage`, e o limite disso ────────────────────────────────
 *
 * É a menor persistência que cumpre "dispensado ou clicado, não volta", sem
 * coluna nova nem escrita no banco. O limite é ser POR NAVEGADOR: o dono que
 * abrir a instalação noutro navegador, ou limpar os dados dele, vê o pedido de
 * novo, uma vez. `AvisoFechavel` usa `sessionStorage` e por isso não serve:
 * fechado ali, volta na próxima sessão.
 *
 * ─── Na dúvida, não aparece ──────────────────────────────────────────────────
 *
 * Sem storage (modo privado, bloqueado) não há como guardar a resposta, e um
 * pedido que volta a cada visita é incômodo — então ele não aparece. No
 * servidor também não: o snapshot de lá é "dispensado", e o cliente mostra o
 * pedido depois de ler o storage, sem divergência de hidratação.
 */
const CHAVE = "pedido-de-estrela:dispensado";

function jaDispensado(): boolean {
  try {
    return window.localStorage.getItem(CHAVE) !== null;
  } catch {
    return true;
  }
}

const ouvintes = new Set<() => void>();

function assinar(ouvinte: () => void): () => void {
  ouvintes.add(ouvinte);
  window.addEventListener("storage", ouvinte);
  return () => {
    ouvintes.delete(ouvinte);
    window.removeEventListener("storage", ouvinte);
  };
}

function dispensar(): void {
  try {
    window.localStorage.setItem(CHAVE, new Date().toISOString());
  } catch {
    // Sem storage `jaDispensado` já responde "sim": o pedido some igual.
  }
  for (const ouvinte of ouvintes) ouvinte();
}

export function PedidoDeEstrela({ endereco }: { endereco: string }) {
  const t = useT();
  const dispensado = useSyncExternalStore(assinar, jaDispensado, () => true);
  if (dispensado) return null;

  return (
    <section
      data-testid="pedido-de-estrela"
      aria-labelledby="pedido-de-estrela-titulo"
      className="rounded-md border border-border bg-surface p-4 text-sm"
    >
      <h3 id="pedido-de-estrela-titulo" className="font-medium">
        <span aria-hidden>⭐ </span>
        {t("Uma estrela no GitHub ajuda este projeto")}
      </h3>
      <p className="mt-1 text-muted-foreground">
        {t(
          "Este sistema é gratuito e de código aberto, mantido por uma comunidade. A estrela é um marcador público no GitHub: mostra que o projeto é útil e faz ele aparecer para mais gente. Para dar a sua, entre na sua conta do GitHub e clique em ☆ Star, no topo da página. Não muda nada na sua instalação.",
        )}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" asChild>
          {/* Clicar também conta como resposta: quem foi até lá não precisa ver de novo. */}
          <a href={endereco} target="_blank" rel="noopener noreferrer" onClick={dispensar}>
            {t("Abrir o projeto no GitHub")}
          </a>
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={dispensar}>
          {t("Já dei / não mostrar de novo")}
        </Button>
      </div>
    </section>
  );
}
