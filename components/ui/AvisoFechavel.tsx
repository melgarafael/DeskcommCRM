"use client";

import { useSyncExternalStore, type ReactNode } from "react";

import { useT } from "@/hooks/i18n/useT";
import { X } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

/**
 * A faixa fechável (#6157).
 *
 * ─── Por que `sessionStorage` e não um estado só de React ───────────────────
 *
 * "Fechar" vale para a SESSÃO do navegador, não para o componente: navegar
 * entre telas do admin remonta a faixa, e um `useState` sozinho a faria voltar
 * a cada troca de página. `localStorage` seria o oposto do pedido — o aviso
 * sumiria para sempre, inclusive depois de fechar e reabrir o navegador.
 *
 * ─── Por que a versão, e não um booleano "fechou" ───────────────────────────
 *
 * O pedido é "só até o aviso mudar de versão". Guardar `true` esconderia
 * também o aviso NOVO (outro provedor sem saldo, outra faixa da cobrança,
 * outro motivo de risco LGPD). Guardando a versão corrente, `fechado` vale
 * apenas para aquele conteúdo; quando a versão muda, a faixa volta.
 *
 * ─── Por que `useSyncExternalStore` ─────────────────────────────────────────
 *
 * O storage é uma fonte externa: ler no primeiro render do cliente (e não num
 * efeito) evita tanto o pisca-pisca do aviso já fechado quanto o `setState`
 * dentro de efeito que a regra `react-hooks/set-state-in-effect` aponta. O
 * snapshot do servidor é `null` — servidor não conhece a sessão do navegador —
 * e a hidratação acontece sem mismatch: o cliente reconcilia com a leitura
 * real logo depois, pelo caminho normal do hook.
 *
 * ─── Storage bloqueado não pode quebrar a tela ──────────────────────────────
 *
 * Em modo privado, com storage desabilitado ou no SSR, `sessionStorage` pode
 * lançar. Aqui toda leitura/escrita é protegida: sem storage a faixa aparece
 * (o aviso é mais importante que a preferência) e nada quebra.
 */
const PREFIXO_DA_CHAVE = "aviso-fechado:";

function versaoFechada(chave: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(PREFIXO_DA_CHAVE + chave);
  } catch {
    return null;
  }
}

const ouvintes = new Set<() => void>();

function assinar(ouvinte: () => void): () => void {
  ouvintes.add(ouvinte);
  // `storage` cobre as OUTRAS abas; o aviso local é avisado por `avisarMudanca`.
  window.addEventListener("storage", ouvinte);
  return () => {
    ouvintes.delete(ouvinte);
    window.removeEventListener("storage", ouvinte);
  };
}

function avisarMudanca() {
  for (const ouvinte of ouvintes) ouvinte();
}

function fecharNaSessao(chave: string, versao: string) {
  try {
    window.sessionStorage.setItem(PREFIXO_DA_CHAVE + chave, versao);
  } catch {
    // Sem sessionStorage não há o que gravar; a faixa continua visível, que é
    // o lado seguro: nunca esconder o aviso em cima de uma preferência que
    // não foi registrada.
  }
  avisarMudanca();
}

/**
 * O "já fechei este aviso nesta sessão" para quem não é faixa (o aviso aberto do
 * fim do teste). `pronto` é false no servidor e na hidratação: um diálogo que
 * abrisse antes de ler a sessão piscaria para quem já o fechou.
 */
export function useAvisoDaSessao(chave: string, versao: string): { pronto: boolean; fechado: boolean; fechar: () => void } {
  const naSessao = useSyncExternalStore<string | null | undefined>(
    assinar,
    () => versaoFechada(chave),
    () => undefined,
  );
  return { pronto: naSessao !== undefined, fechado: naSessao === versao, fechar: () => fecharNaSessao(chave, versao) };
}

export interface AvisoFechavelProps {
  /** Identidade estável da faixa (uma por aviso, nunca por ocorrência). */
  chave: string;
  /** Versão curta do estado real; quando muda, a faixa volta a aparecer. */
  versao: string;
  role?: "status" | "alert";
  rotulo?: string;
  /** Classes do elemento externo (largura, cor de fundo da página etc.). */
  className?: string;
  /** Classes da faixa em si (borda, fundo, padding, tipografia). */
  faixaClassName?: string;
  /** Classes do bloco que agrupa o conteúdo (flex, wrap, alinhamento). */
  conteudoClassName?: string;
  /** Depois de fechar: anunciar ao leitor de tela, devolver o foco. */
  aoFechar?: () => void;
  children: ReactNode;
}

export function AvisoFechavel({
  chave,
  versao,
  role = "status",
  rotulo,
  className,
  faixaClassName,
  conteudoClassName,
  aoFechar,
  children,
}: AvisoFechavelProps) {
  const t = useT();
  const versaoNaSessao = useSyncExternalStore(
    assinar,
    () => versaoFechada(chave),
    () => null,
  );

  if (versaoNaSessao === versao) return null;

  return (
    <div role={role} aria-label={rotulo} className={className}>
      <div className={cn("flex w-full items-center gap-x-2", faixaClassName)}>
        <div className={cn("flex min-w-0 flex-1 items-center", conteudoClassName)}>{children}</div>
        <button
          type="button"
          onClick={() => {
            fecharNaSessao(chave, versao);
            aoFechar?.();
          }}
          aria-label={t("Fechar aviso")}
          title={t("Fechar aviso")}
          className="ds-alvo-44 -mr-1 shrink-0 rounded-md p-1 opacity-75 transition-opacity hover:bg-black/10 hover:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 dark:hover:bg-white/10"
        >
          <X size={16} aria-hidden />
        </button>
      </div>
    </div>
  );
}
