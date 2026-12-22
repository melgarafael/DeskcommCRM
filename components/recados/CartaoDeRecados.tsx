import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import { lerContextoDosRecados } from "@/lib/recados/painel";
import { Note } from "@/lib/ui/icons";

import { estadoCurto } from "./regras";

/**
 * O cartão "Recados" do hub de Configurações, com o selo do estado. Não vem do
 * catálogo de navegação de propósito: lá a régua é papel na organização, e um
 * cartão `minRole: "admin"` levaria o administrador de uma organização a um
 * 404. Quem monta este cartão já conferiu `podeVerRecados`.
 */
export async function CartaoDeRecados({ idioma }: { idioma: Idioma }) {
  const ctx = await lerContextoDosRecados();
  // Leitura que falhou conta como tudo desligado — é o que o servidor faz com ela.
  const selo =
    ctx === "erro"
      ? traduzir("Desligado", idioma)
      : estadoCurto(ctx.preferencias, ctx.marcaPropria) === "travado"
        ? traduzir("Desligado no servidor", idioma)
        : ctx.aviso && ctx.oportunidade
          ? traduzir("Ligado", idioma)
          : ctx.aviso
            ? traduzir("Só avisos", idioma)
            : ctx.oportunidade
              ? traduzir("Só oportunidades", idioma)
              : traduzir("Desligado", idioma);

  return (
    <Link href="/app/settings/recados" className="block">
      <Card className="flex h-full gap-3 p-4 transition-colors hover:border-border-strong">
        <Note size={20} weight="regular" aria-hidden className="mt-0.5 shrink-0 text-muted-foreground" />
        <div>
          <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            {traduzir("Recados", idioma)}
            <Badge variant="neutral">{selo}</Badge>
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {traduzir("O que a equipe que mantém este sistema pode avisar a você, e como desligar.", idioma)}
          </p>
        </div>
      </Card>
    </Link>
  );
}
