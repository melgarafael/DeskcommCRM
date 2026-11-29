"use client";

/**
 * Passo 0 do "Novo agente": por onde começar. Cada cartão é um link para a
 * mesma página com `?modelo=<id>`, que abre o formulário já preenchido —
 * `lib/ai/agents/modelos-de-agente.ts`. "Em branco" é o formulário de sempre.
 */
import Link from "next/link";

import { Card } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";
import { MODELOS_DE_AGENTE } from "@/lib/ai/agents/modelos-de-agente";

export function EscolherModelo() {
  const t = useT();
  const opcoes = [
    ...MODELOS_DE_AGENTE.map((m) => ({ id: m.id, rotulo: m.rotulo, descricao: m.descricao })),
    {
      id: "em-branco",
      rotulo: "Em branco",
      descricao: "Comece do zero e escreva tudo do seu jeito.",
    },
  ];
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h2 className="text-xl font-semibold tracking-tight">{t("Novo agente")}</h2>
        <p className="text-sm text-muted-foreground">
          {t("Escolha um ponto de partida. Você pode mudar tudo depois.")}
        </p>
      </div>
      <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3" data-testid="modelos-de-agente">
        {opcoes.map((o) => (
          <li key={o.id}>
            <Link
              href={`/app/ai/agents/new?modelo=${o.id}`}
              data-testid={`modelo-${o.id}`}
              className="block h-full rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500"
            >
              <Card className="h-full space-y-1 p-4 transition-colors hover:bg-muted/50">
                <span className="block text-sm font-medium">{t(o.rotulo)}</span>
                <span className="block text-xs text-muted-foreground">{t(o.descricao)}</span>
              </Card>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
