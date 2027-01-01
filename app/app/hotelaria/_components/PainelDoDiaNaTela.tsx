"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";
import { diaEMes } from "@/lib/hotelaria/datas-na-tela";
import type { LinhaDoPainel, PainelDoDia } from "@/lib/hotelaria/painel";
import { ArrowRight } from "@/lib/ui/icons";

/**
 * O painel do dia na tela: sete cartões, cada linha com o atalho para a
 * conversa do hóspede (ou para o contato, quando ainda não há conversa).
 * Componente burro: recebe o painel pronto do servidor.
 */
export function PainelDoDiaNaTela({ painel, podeConfigurar }: { painel: PainelDoDia | null; podeConfigurar: boolean }) {
  const t = useT();

  const cabecalho = (
    <div className="flex items-center justify-between gap-4">
      <div>
        <h1 className="text-xl font-semibold">{t("Hotelaria")}</h1>
        <p className="text-sm text-text-muted">{t("O dia de cada hotel, no fuso de cada um.")}</p>
      </div>
      {podeConfigurar && (
        <Button asChild variant="outline">
          <Link href="/app/hotelaria/hoteis">{t("Hotéis")}</Link>
        </Button>
      )}
    </div>
  );

  if (painel === null) {
    return (
      <div className="mx-auto max-w-6xl space-y-6 p-6">
        {cabecalho}
        <Card className="p-6 text-sm text-warning-fg">
          {t("Não consegui carregar o painel agora. Recarregue a página.")}
        </Card>
      </div>
    );
  }

  if (painel.conexoes.length === 0) {
    return (
      <div className="mx-auto max-w-6xl space-y-6 p-6">
        {cabecalho}
        <Card className="space-y-3 p-6" data-testid="hotelaria-painel-vazio">
          <p>{t("Nenhum hotel cadastrado ainda.")}</p>
          {podeConfigurar ? (
            <Button asChild>
              <Link href="/app/hotelaria/hoteis/novo">{t("Cadastrar hotel")}</Link>
            </Button>
          ) : (
            <p className="text-sm text-text-muted">{t("Peça a um gerente para cadastrar o primeiro hotel.")}</p>
          )}
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      {cabecalho}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <CartaoDeReservas titulo={t("Chegam hoje")} linhas={painel.chegadasHoje} testid="chegadas-hoje" />
        <CartaoDeReservas titulo={t("Hospedados agora")} linhas={painel.hospedados} testid="hospedados" />
        <CartaoDeReservas titulo={t("Saem hoje")} linhas={painel.saidasHoje} testid="saidas-hoje" />
        <CartaoDeReservas titulo={t("Próximos 7 dias")} linhas={painel.proximos7Dias} testid="proximos-7-dias" />
        <CartaoDeReservas
          titulo={t("Sem telefone nem e-mail")}
          linhas={painel.semContatoAlcancavel}
          testid="sem-contato"
          explicacao={t("Estas reservas não recebem as mensagens automáticas. Peça o contato ao hotel.")}
        />
        <Cartao titulo={t("Satisfação (30 dias)")} testid="satisfacao">
          <ul className="space-y-1.5 text-sm">
            {painel.satisfacaoPorHotel.map((s) => (
              <li key={s.propriedade_id} className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate">{s.nome}</span>
                <span className="shrink-0 tabular-nums text-text-muted">
                  {s.media === null
                    ? t("sem respostas")
                    : s.respostas === 1
                      ? t("{media} de 5 · 1 resposta").replace("{media}", s.media.toFixed(1).replace(".", ","))
                      : t("{media} de 5 · {n} respostas")
                          .replace("{media}", s.media.toFixed(1).replace(".", ","))
                          .replace("{n}", String(s.respostas))}
                </span>
              </li>
            ))}
          </ul>
        </Cartao>
        <Cartao titulo={t("Conexões")} testid="conexoes">
          <ul className="space-y-1.5 text-sm">
            {painel.conexoes.map((c) => (
              <li key={c.propriedade_id} className="flex items-center justify-between gap-2">
                {podeConfigurar ? (
                  <Link
                    className="min-w-0 truncate underline-offset-2 hover:underline"
                    href={`/app/hotelaria/hoteis/${c.propriedade_id}`}
                  >
                    {c.nome}
                  </Link>
                ) : (
                  <span className="min-w-0 truncate">{c.nome}</span>
                )}
                <span className="shrink-0">
                  {c.estado === "recebendo" ? (
                    <span className="text-success-fg">{t("Recebendo")}</span>
                  ) : c.estado === "com_falha" ? (
                    <span className="text-warning-fg">
                      {c.falhas_seguidas === 1
                        ? t("Com falha há 1 tentativa")
                        : t("Com falha há {n} tentativas").replace("{n}", String(c.falhas_seguidas))}
                    </span>
                  ) : (
                    <span className="text-text-muted">{t("Nunca recebeu")}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </Cartao>
      </div>
    </div>
  );
}

function Cartao({ titulo, testid, children }: { titulo: string; testid: string; children: ReactNode }) {
  return (
    <Card className="space-y-3 p-4" data-testid={`hotelaria-painel-${testid}`}>
      <h2 className="text-sm font-semibold">{titulo}</h2>
      {children}
    </Card>
  );
}

function CartaoDeReservas({
  titulo,
  linhas,
  testid,
  explicacao,
}: {
  titulo: string;
  linhas: LinhaDoPainel[];
  testid: string;
  explicacao?: string;
}) {
  const t = useT();
  return (
    <Cartao titulo={`${titulo} (${linhas.length})`} testid={testid}>
      {explicacao && linhas.length > 0 && <p className="text-xs text-text-muted">{explicacao}</p>}
      {linhas.length === 0 ? (
        <p className="text-sm text-text-muted">{t("Nenhuma reserva.")}</p>
      ) : (
        <ul className="space-y-2">
          {linhas.map((l) => (
            <LinhaDaReserva key={l.reserva_id} linha={l} />
          ))}
        </ul>
      )}
    </Cartao>
  );
}

function LinhaDaReserva({ linha }: { linha: LinhaDoPainel }) {
  const t = useT();
  const detalhes = [linha.propriedade];
  if (linha.quarto) detalhes.push(t("quarto {quarto}").replace("{quarto}", linha.quarto));
  detalhes.push(
    t("{chegada} a {saida}").replace("{chegada}", diaEMes(linha.chegada)).replace("{saida}", diaEMes(linha.saida)),
  );
  const destino = linha.conversa_id
    ? { href: `/app/inbox?id=${linha.conversa_id}`, rotulo: t("Abrir conversa") }
    : linha.contact_id
      ? { href: `/app/contacts/${linha.contact_id}`, rotulo: t("Abrir contato") }
      : null;

  return (
    <li className="rounded-md border border-border p-2 text-sm" data-testid={`hotelaria-reserva-${linha.reserva_id}`}>
      <div className="font-medium">{linha.hospede || t("Reserva {codigo}").replace("{codigo}", linha.external_id)}</div>
      <div className="text-xs text-text-muted">{detalhes.join(" · ")}</div>
      {destino && (
        <Button asChild size="sm" variant="ghost" className="mt-1 h-7 px-2 text-xs">
          <Link href={destino.href}>
            {destino.rotulo}
            <ArrowRight size={12} className="ml-1" weight="regular" aria-hidden />
          </Link>
        </Button>
      )}
    </li>
  );
}
