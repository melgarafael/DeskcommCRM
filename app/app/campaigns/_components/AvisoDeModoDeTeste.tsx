"use client";
/**
 * O AVISO ANTES DE "INICIAR ENVIO" (#5386, saída 2).
 *
 * Com o número em modo de teste, a campanha não é recusada: cada mensagem nasce
 * `failed` com a frase da trava. A tela só contava isso DEPOIS, destinatário por
 * destinatário — 800 linhas vermelhas para descobrir que o número estava fechado.
 * Aqui o número vem da consulta que o servidor já faz com o MESMO sinal da trava
 * (`lib/campanhas/modo-de-teste-do-canal.ts`), e o caminho para liberar é o mesmo
 * da frase por destinatário: Conexões › esse número › "Configurar acesso da IA".
 *
 * Não é diálogo nem bloqueio: o envio continua sendo decisão do operador, e o
 * texto diz quantos vão falhar em vez de impedir.
 */
import { LinkPorPapel } from "@/components/auth/LinkPorPapel";
import { useT } from "@/hooks/i18n/useT";

export function AvisoDeModoDeTeste({
  numero,
  vaoFalhar,
}: {
  /** O número pelo nome que a pessoa reconhece na Central de Conexões. */
  numero: string;
  vaoFalhar: number;
}) {
  const t = useT();
  if (vaoFalhar <= 0) return null;

  const frase = t(
    vaoFalhar === 1
      ? "O número {numero} está em modo de teste: 1 destinatário desta campanha vai falhar. Libere em Conexões › esse número › “Configurar acesso da IA”."
      : "O número {numero} está em modo de teste: {n} destinatários desta campanha vão falhar. Libere em Conexões › esse número › “Configurar acesso da IA”.",
  )
    .replace("{numero}", numero)
    .replace("{n}", String(vaoFalhar));

  return (
    <p
      role="status"
      data-testid="aviso-modo-de-teste"
      className="rounded-md border border-warning-fg p-3 text-sm text-warning-fg"
    >
      {frase}{" "}
      <LinkPorPapel
        href="/app/connections"
        className="underline"
        semAcesso={t("Peça a quem administra para revisar a situação do número nas conexões.")}
      >
        {t("Abrir Conexões")}
      </LinkPorPapel>
    </p>
  );
}
