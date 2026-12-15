"use client";
/**
 * A COR ESCOLHIDA DO NÚMERO, NA TELA DE CONEXÕES (#5469, item 1).
 *
 * ─── Por que a paleta das etiquetas, e não uma roda de cores ────────────────
 *
 * `PALETA_DE_ETIQUETAS` não é decoração: são oito tons escolhidos POR BUSCA, com
 * separação mínima medida (OKLab e sob dicromacia) e texto com contraste ≥ 4,5.
 * Um seletor livre deixaria cada instalação escolher dois verdes vizinhos — o
 * defeito que a issue veio consertar — e um tom claro com texto claro. Aqui o
 * operador escolhe entre tons que já passaram pela régua, e o nome do tom
 * ("Âmbar", "Índigo") é o rótulo acessível: quem não distingue cor escolhe
 * pelo nome.
 *
 * ─── A prévia não é adivinhação ────────────────────────────────────────────
 *
 * O mesmo `estiloDoChip` que pinta o rótulo real pinta a prévia ao lado da
 * fileira. Escolher sem ver o resultado é como era o seletor de etiqueta antes
 * da #2718 — e é o que faz alguém descobrir na Inbox que o texto ficou ilegível.
 *
 * ─── "Sem cor" é uma escolha, não a ausência de controle ───────────────────
 *
 * `null` devolve o número à cor derivada do id (#5500), que é o comportamento
 * de antes desta fatia. O botão existe para o operador poder VOLTAR atrás.
 */
import { Badge } from "@/components/ui/badge";
import { useT } from "@/hooks/i18n/useT";
import { NOME_DO_TOM, PALETA_DE_ETIQUETAS, estiloDoChip } from "@/lib/tags/cor-da-etiqueta";
import { cn } from "@/lib/utils";

export function SeletorDeCorDoCanal({
  cor,
  nome,
  onChange,
}: {
  /** `#rrggbb` da paleta, ou `null` = sem escolha (cor derivada do id). */
  cor: string | null;
  /** Nome do número, só para a prévia mostrar o rótulo como ele fica. */
  nome: string;
  onChange: (cor: string | null) => void;
}) {
  const t = useT();
  const rotuloDoGrupo = t("Cor do número no rótulo do canal");

  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium">{rotuloDoGrupo}</span>
      <div
        role="radiogroup"
        aria-label={rotuloDoGrupo}
        className="flex flex-wrap items-center gap-2"
      >
        {PALETA_DE_ETIQUETAS.map((tom) => {
          const escolhido = cor === tom;
          return (
            <button
              key={tom}
              type="button"
              role="radio"
              aria-checked={escolhido}
              // O NOME do tom é a informação; o círculo é reforço. Mesma
              // redundância não-cromática do seletor de etiqueta (#2718).
              aria-label={t(NOME_DO_TOM[tom] ?? tom)}
              title={tom}
              onClick={() => onChange(tom)}
              className={cn(
                "size-7 rounded-full border-2 transition-transform",
                escolhido
                  ? "border-foreground ring-2 ring-ring ring-offset-1 ring-offset-background"
                  : "border-transparent hover:scale-110",
              )}
              style={{ backgroundColor: tom }}
            />
          );
        })}
        <button
          type="button"
          role="radio"
          aria-checked={cor === null}
          onClick={() => onChange(null)}
          className={cn(
            "h-7 rounded-md border px-2 text-xs",
            cor === null
              ? "border-foreground bg-surface-elevated font-medium"
              : "border-border text-muted-foreground hover:bg-muted",
          )}
        >
          {t("Sem cor")}
        </button>
      </div>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>{t("Prévia:")}</span>
        <Badge
          variant="outline"
          className="h-4 min-w-0 max-w-[9rem] gap-1 truncate px-1.5 text-[10px] font-normal"
          style={estiloDoChip(cor)}
          data-cor-de-previa={cor ?? undefined}
        >
          <span className="truncate">{nome}</span>
        </Badge>
      </div>
    </div>
  );
}
