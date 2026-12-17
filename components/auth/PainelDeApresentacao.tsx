import { Brain, ChatsCircle, Kanban } from "@/lib/ui/icons";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

/**
 * O painel da direita das telas de acesso (só de `lg` para cima): três linhas
 * sobre o que o produto faz. Server Component — o idioma chega por prop (o
 * layout já o resolveu para o visitante) e cada frase passa por `traduzir`.
 *
 * Sem nome de marca no texto: a instalação pode ser revendida (white-label) e a
 * marca dela aparece no logo, não aqui. Sem ilustração, gradiente ou animação
 * (`docs/design-system/09-anti-patterns.md`). Região com nome acessível (o `h2`):
 * o texto é visível e informa, então não se esconde de leitor de tela. Vem depois do
 * formulário no DOM, para não passar à frente dele na leitura, e some abaixo de `lg`
 * com `hidden` (`display: none` também o tira da árvore de acessibilidade).
 */
const itens = (t: (texto: string) => string) =>
  [
    {
      Icone: ChatsCircle,
      titulo: t("Todas as conversas num só lugar"),
      apoio: t("Equipe e agentes de IA atendem pelo mesmo número."),
    },
    {
      Icone: Kanban,
      titulo: t("Um funil que acompanha a conversa"),
      apoio: t("Cada cliente vira um cartão que avança com o atendimento."),
    },
    {
      Icone: Brain,
      titulo: t("Agentes de IA que atendem por você"),
      apoio: t("Respondem, qualificam e chamam uma pessoa quando precisa."),
    },
  ] as const;

export function PainelDeApresentacao({ idioma }: { idioma: Idioma }) {
  const t = (texto: string) => traduzir(texto, idioma);

  return (
    <aside
      data-testid="painel-da-fachada"
      aria-labelledby="painel-da-fachada-titulo"
      className="hidden border-l border-border bg-surface-elevated lg:flex lg:items-center lg:justify-center lg:p-10"
    >
      <div className="w-full max-w-[27.5rem] space-y-8">
        <h2 id="painel-da-fachada-titulo" className="text-2xl font-bold tracking-tight text-foreground">
          {t("Atendimento pelo WhatsApp, organizado")}
        </h2>
        <ul className="space-y-6">
          {itens(t).map(({ Icone, titulo, apoio }) => (
            <li key={titulo} className="flex items-start gap-4">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
                <Icone size={24} weight="duotone" aria-hidden />
              </span>
              <div className="space-y-1">
                <p className="text-base font-bold text-foreground">{titulo}</p>
                <p className="text-sm text-muted-foreground">{apoio}</p>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}
