"use client";
import { cn } from "@/lib/utils";
import {
  useChannelSessions,
  deriveOverallHealth,
  type ConnectionHealth,
} from "@/hooks/channels/useChannelSessions";
import { useT } from "@/hooks/i18n/useT";
import { useDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";

const DOT_COLOR: Record<ConnectionHealth, string> = {
  connected: "bg-success",
  connecting: "bg-warning",
  down: "bg-error",
  none: "bg-muted-foreground/40",
  unknown: "bg-muted-foreground/40",
};

const DOT_LABEL: Record<ConnectionHealth, string> = {
  connected: "Todas as conexões ativas",
  connecting: "Conectando…",
  down: "Uma conexão caiu",
  none: "Nenhuma conexão",
  unknown: "Não foi possível verificar as conexões",
};

/**
 * Bolinha de saúde exibida ao lado do item "Conexões" na sidebar. Poll leve
 * (30s) para o usuário ver de relance quando um número cai — sem precisar abrir nada.
 */
export function ConnectionHealthDot({ className }: { className?: string }) {
  const t = useT();
  // #5996 — a bolinha não entra no HTML do servidor nem no primeiro render da
  // hidratação: a saúde vem de react-query e, no servidor, `data` é `undefined`
  // e a bolinha sairia "nenhuma conexão" mesmo com número ligado — justamente o
  // engano que o comentário abaixo existe para evitar. Quando a resposta chegava
  // durante a hidratação, o cliente renderizava outra cor e o React refazia a
  // árvore (React #418). `depoisDeMontar` é `false` no servidor E no primeiro
  // render do cliente, então os dois lados batem por construção.
  const depoisDeMontar = useDepoisDeMontar();
  const { data, isError } = useChannelSessions({ refetchInterval: 30_000 });
  // Listagem que falhou não vira "Nenhuma conexão": a bolinha é o único sinal
  // ambiente de canal caído, e dizer "nenhuma" a quem tem número ligado é o
  // mesmo engano da Central de Conexões — o operador conclui que perdeu tudo.
  const health = isError ? "unknown" : deriveOverallHealth(data);
  // Enquanto não montou, nada de bolinha: ausência não é "nenhuma conexão".
  if (!depoisDeMontar) return null;
  return (
    <span
      className={cn(
        "inline-block h-2 w-2 shrink-0 rounded-full",
        DOT_COLOR[health],
        health === "down" && "animate-pulse",
        className,
      )}
      title={t(DOT_LABEL[health])}
      aria-label={t(DOT_LABEL[health])}
    />
  );
}
