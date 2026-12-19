"use client";

import { Warning } from "@/lib/ui/icons";
import { useT } from "@/hooks/i18n/useT";
import { useRitmoDeConversasNovas } from "@/hooks/inbox/useRitmoDeConversasNovas";
import { cn } from "@/lib/utils";

/**
 * A FAIXA DE RITMO — o aviso que faltava quando o número foi restringido (#5893).
 *
 * Em 81 conversas novas num dia e 29 numa hora, o WhatsApp restringiu o número e
 * ninguém foi avisado: não havia nada na tela dizendo que o volume de contatos
 * NOVOS estava subindo. Esta faixa é isso — e só isso.
 *
 * ─── Ela não bloqueia, e isso é a decisão, não uma falta ───────────────────
 *
 * Quem digita é uma pessoa atendendo um cliente. Recusar o envio aqui seria o
 * CRM decidindo que o atendimento não vale o número, e é o pedido explícito da
 * issue que o envio NUNCA pare: o produto é o aviso. Por isso o texto diz, em
 * letras, que o envio continua liberado — um amarelo sem essa frase ensina o
 * atendente a procurar um botão de liberar que não existe.
 *
 * ─── Quando aparece ──────────────────────────────────────────────────────
 *
 * A partir de 80% do limite recomendado, em qualquer das duas janelas (hora ou
 * dia). Abaixo disso não renderiza nada: uma faixa permanente vira mobília e
 * deixa de ser lida no dia em que importa. Canal sem risco de ban também não
 * aparece (`ritmo: null` vem da rota).
 *
 * A contagem é do NÚMERO, não da conversa: quem lê a faixa pode estar abrindo a
 * primeira conversa do dia e o número já estar no teto por causa dos colegas —
 * e é exatamente esse o caso que precisa ser visto.
 */
export function AvisoDeRitmo({ conversationId }: { conversationId: string }) {
  const t = useT();
  const { data } = useRitmoDeConversasNovas(conversationId);
  if (!data || data.nivel !== "atencao") return null;

  const { contagem, limites, janela } = data;
  const usadas = janela === "hora" ? contagem.hora : contagem.dia;
  const limite = janela === "hora" ? limites.porHora : limites.porDia;

  return (
    <div
      data-testid="aviso-de-ritmo"
      data-janela={janela}
      role="status"
      className={cn(
        "flex items-start gap-2.5 border-t px-4 py-2.5 text-xs",
        "border-warning bg-warning-bg text-warning-fg",
      )}
    >
      <Warning size={16} weight="duotone" className="mt-0.5 shrink-0" aria-hidden />
      <div className="min-w-0">
        <p className="font-medium">{t("Muitas conversas novas por este número")}</p>
        <p className="mt-0.5 opacity-90">
          {janela === "hora"
            ? t("{{usadas}} de {{limite}} conversas novas na última hora.")
                .replace("{{usadas}}", String(usadas))
                .replace("{{limite}}", String(limite))
            : t("{{usadas}} de {{limite}} conversas novas nas últimas 24 horas.")
                .replace("{{usadas}}", String(usadas))
                .replace("{{limite}}", String(limite))}
        </p>
        <p className="mt-0.5 opacity-90">
          {t(
            "Contatos novos em excesso podem fazer o WhatsApp restringir o número. O envio continua liberado.",
          )}
        </p>
      </div>
    </div>
  );
}
