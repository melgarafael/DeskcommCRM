import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { rotuloDoProvedor } from "@/lib/ai/pontos/provedores";
import { ASSINATURA_DO_CONSUMIDOR } from "@/lib/ai/pontos/assinatura-do-consumidor";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

/**
 * AS TRÊS ASSINATURAS QUE A PESSOA JÁ PAGA, E O QUE CADA UMA VALE AQUI.
 *
 * A tela de Credenciais lista "Google (Gemini)" e "Anthropic (Claude)" ao lado
 * da conta do ChatGPT. Sem esta caixa, a leitura natural — "já assino o Gemini,
 * conecto pela conta" — termina em assinatura comprada sem uso, porque a cota
 * de API é outra coisa. O quadro diz isso ANTES do clique, e diz com o motivo
 * de cada fabricante, porque os três motivos são diferentes.
 *
 * Por que um componente, e não texto solto na página: a frase é a MESMA do
 * diálogo de credencial (ele importa a tabela, não esta caixa), e a tabela é
 * uma só (`lib/ai/pontos/assinatura-do-consumidor`). Regra escrita duas vezes
 * diverge na primeira mudança.
 *
 * Server component de propósito: o texto vem pronto do dicionário e nada aqui
 * precisa de estado — a tela de Credenciais já é renderizada no servidor.
 */
export function QuadroDeAssinaturaDoConsumidor({ idioma }: { idioma: Idioma }) {
  return (
    <Card data-testid="quadro-assinatura-do-consumidor">
      <CardHeader>
        <CardTitle>
          {traduzir("Assinatura do consumidor não é acesso de API", idioma)}
        </CardTitle>
        <CardDescription>
          {traduzir(
            "Só o plano que o fabricante autoriza a usar em outro produto conecta pelo login. Nos outros, o provedor pede chave de API: a assinatura do aplicativo continua valendo para conversar no site dele, não para o agente do CRM.",
            idioma,
          )}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="space-y-3 text-sm">
          {ASSINATURA_DO_CONSUMIDOR.map((linha) => (
            <li key={linha.provider} data-testid={`assinatura-${linha.provider}`}>
              <p className="font-medium">
                {`${rotuloDoProvedor(linha.provider) ?? linha.provider} — ${traduzir(
                  linha.planos,
                  idioma,
                )}`}
              </p>
              <p className="text-muted-foreground">{traduzir(linha.texto, idioma)}</p>
              <a
                className="text-xs underline underline-offset-4"
                href={linha.fonte}
                target="_blank"
                rel="noreferrer"
              >
                {traduzir("Documentação do fabricante", idioma)}
              </a>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
