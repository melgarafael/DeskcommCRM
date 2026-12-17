"use client";
/**
 * O RÓTULO DO CANAL, COM A COR DO NÚMERO (issue #5469).
 *
 * Um componente só, porque o rótulo aparece em quatro lugares — linha da Inbox,
 * cabeçalho da conversa, seletor "Todos os números" e card do funil — e quatro
 * cópias da regra de cor divergem na primeira correção. A cor vem do id do canal
 * pelo `CoresDosCanaisProvider` (mesma cor em toda tela); o que muda entre os
 * lugares é o `className`.
 *
 * ─── A cor não substitui o nome ─────────────────────────────────────────────
 *
 * O texto do número continua no rótulo (e no `title`), sempre. A cor é reforço:
 * quem não distingue os tons — daltonismo, tela ruim, sol na rua — lê o mesmo
 * nome de antes. Cor nunca é o único portador de significado neste produto; é a
 * mesma regra dos chips de etiqueta.
 *
 * ─── Sem cor, o cinza de hoje ───────────────────────────────────────────────
 *
 * Enquanto a lista de canais não chegou (ou quando o id não está nela), o badge
 * é exatamente o `variant="outline" text-text-muted` que existia — nenhuma tela
 * regride, e a cor aparece quando há dado para ela.
 */
import { Badge } from "@/components/ui/badge";
import { estiloDoChip } from "@/lib/tags/cor-da-etiqueta";
import { cn } from "@/lib/utils";
import { useCoresDosCanais } from "@/hooks/channels/useCoresDosCanais";

/**
 * A cor de um canal, ou `null` quando ainda não dá para saber (sem lista, sem
 * provider, id desconhecido). Morar aqui, e não em cada tela, é o que impede a
 * linha da Inbox e o cabeçalho de responderem diferente para o mesmo número.
 */
export function useCorDoCanal(canalId: string | null | undefined): string | null {
  const dados = useCoresDosCanais();
  if (!canalId || !dados) return null;
  return dados.cores[canalId] ?? null;
}

interface Props {
  /** `channel_sessions.id` — a fonte da cor. Sem id, o rótulo fica como era. */
  canalId: string | null | undefined;
  /** O nome do número, já resolvido por `rotuloDoCanalDaConversa`/`channelLabel`. */
  nome: string;
  className?: string;
  title?: string;
  testid?: string;
}

export function RotuloDoCanal({ canalId, nome, className, title, testid }: Props) {
  const cor = useCorDoCanal(canalId);
  return (
    <Badge
      variant="outline"
      className={cn(
        "h-4 min-w-0 max-w-[9rem] gap-1 truncate px-1.5 text-[10px] font-normal",
        cor === null && "text-text-muted",
        className,
      )}
      style={estiloDoChip(cor)}
      title={title ?? nome}
      data-testid={testid}
      data-cor-do-canal={cor ?? undefined}
    >
      <span className="truncate">{nome}</span>
    </Badge>
  );
}

/**
 * O ponto de cor do seletor "Todos os números": num `SelectItem` não cabe badge,
 * e o ponto ao lado do nome já responde "qual é qual". `aria-hidden` porque o
 * nome escrito ao lado é a informação — o ponto é decoração.
 */
export function PontoDoCanal({ canalId }: { canalId: string }) {
  const cor = useCorDoCanal(canalId);
  if (cor === null) return null;
  return (
    <span
      aria-hidden
      data-cor-do-canal={cor}
      className="inline-block size-2 shrink-0 rounded-full"
      style={{ backgroundColor: cor }}
    />
  );
}
