"use client";
import { useState, useSyncExternalStore } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { MagnifyingGlass } from "@/lib/ui/icons";
import { useT } from "@/hooks/i18n/useT";
import { AdminCommandPalette } from "./AdminCommandPalette";
import type { RecursoNaBusca } from "@/lib/admin/navegacao";
import type { ModuloOpcional } from "@/lib/instalacao/modulos";

/** O nome da tecla no teclado de quem lê. No servidor sai o do Windows/Linux. */
function useTeclaDeAtalho(): string {
  return useSyncExternalStore(
    () => () => {},
    () => (/Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘ K" : "Ctrl K"),
    () => "Ctrl K",
  );
}

/**
 * O gatilho da busca no painel do administrador — botão + ⌘K/Ctrl+K.
 *
 * Espelha `components/shell/SearchTrigger.tsx` (do tenant) de propósito: a
 * MESMA pessoa usa os dois modos, e atalho diferente em cada um é atrito sem
 * motivo.
 *
 * Tem cara e largura de CAMPO, no começo da barra: um botão pequeno no canto
 * parecia ação secundária, e é por aqui que se chega a mais de vinte telas.
 *
 * `enableOnFormTags`: o atalho tem de funcionar com o cursor dentro de um campo
 * — as telas de configuração do painel são quase todas formulário (SMTP,
 * credenciais, marca), e é exatamente ali que a pessoa quer pular para outra
 * tela sem largar o teclado.
 */
export function BuscaDoAdmin({
  modulosLigados = [],
  recursos,
}: {
  modulosLigados?: readonly ModuloOpcional[];
  recursos?: readonly RecursoNaBusca[];
}) {
  const t = useT();
  const tecla = useTeclaDeAtalho();
  const [open, setOpen] = useState(false);

  useHotkeys("mod+k", () => setOpen(true), { preventDefault: true, enableOnFormTags: true });

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        // O rótulo visível some no celular (só o ícone cabe na barra), então o
        // nome acessível precisa existir fora do texto escondido.
        aria-label={t("Buscar telas da instalação")}
        className="flex h-10 w-10 items-center justify-center gap-2 rounded-md border border-border bg-surface text-sm text-text-muted transition-colors hover:border-border-strong focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden lg:w-full lg:max-w-md lg:justify-start lg:px-3 pointer-coarse:h-11 pointer-coarse:w-11"
      >
        <MagnifyingGlass size={16} className="shrink-0" aria-hidden />
        <span className="max-lg:sr-only">{t("Buscar tela, recurso ou empresa")}</span>
        <kbd className="ml-auto hidden rounded-md border bg-muted px-1.5 py-0.5 font-sans text-xs lg:inline">
          {tecla}
        </kbd>
      </button>
      <AdminCommandPalette
        open={open}
        onOpenChange={setOpen}
        modulosLigados={modulosLigados}
        recursos={recursos}
      />
    </>
  );
}
