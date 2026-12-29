import { Card } from "@/components/ui/card";
import type { DadosDoPainel } from "@/lib/cobranca/painel";
import { formatadorDeData } from "@/lib/cobranca/fuso";
import { ROTULO_DO_ESTADO } from "@/lib/cobranca/rotulos";
import { traduzir } from "@/lib/i18n/dicionario";
import { formatCents } from "@/lib/money";
import type { Idioma } from "@/lib/i18n/idiomas";

/**
 * O resumo de assinatura da empresa (spec da cobrança §9).
 * Sem hooks: é desenhado pelo servidor, no idioma de quem abriu.
 */
export function PainelDaAssinatura({ dados, idioma }: { dados: DadosDoPainel; idioma: Idioma }) {
  const t = (texto: string) => traduzir(texto, idioma);
  const data = formatadorDeData(idioma, dados.fuso, { dateStyle: "short" });
  const usd = new Intl.NumberFormat(idioma, { style: "currency", currency: "USD" });
  // "2 de 3"; sem teto, "2 · sem limite" (e não "2 de sem limite").
  const deLimite = (usados: string, limite: string | null) =>
    limite === null
      ? `${usados} · ${t("sem limite")}`
      : t("{usados} de {limite}").replace("{usados}", usados).replace("{limite}", limite);
  const limite = (n: number | null) => (n === null ? null : String(n));

  if (!dados.assinatura || !dados.plano) {
    return (
      <Card className="max-w-xl p-6">
        <h2 className="text-sm font-semibold">{t("Seu plano")}</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {t("Sua empresa não tem plano de cobrança: não paga e não tem limites.")}
        </p>
      </Card>
    );
  }

  const { assinatura: a, plano: p, uso } = dados;
  const dia = (v: string | null) => (v ? data.format(new Date(v)) : "");
  const situacao = situacaoDaAssinatura(a, t, dia);
  // Plano vendido por CLIENTES ATENDIDOS. A linha principal é «x de N clientes», e
  // a IA aparece em porcentagem: o teto é CUSTO de IA, sem margem, e em dólares ele
  // expunha o custo e não a unidade que a empresa comprou.
  // «always»: o espanhol não agrupa 4 dígitos por padrão («3000»), e o plano se chama «3.000».
  const numero = new Intl.NumberFormat(idioma, { useGrouping: "always" });
  const cota = p.cota_clientes_mes ?? null;
  const clientes = dados.clientesAtendidosNoMes ?? null;
  const limiteDeClientes = dados.limiteDeClientes ?? null;
  const porClientes = cota !== null && clientes !== null;
  const pctIa =
    porClientes && p.teto_ia_usd_cents !== null && p.teto_ia_usd_cents > 0
      ? Math.round((dados.gastoIaUsdCents / p.teto_ia_usd_cents) * 100)
      : null;

  return (
    <Card className="max-w-xl space-y-4 p-6">
      <div className="space-y-0.5">
        <h2 className="text-sm font-semibold">
          {t("Seu plano")}: {p.nome}
        </h2>
        <p className="text-sm text-muted-foreground">
          {formatCents(p.preco_cents, p.moeda)} {p.intervalo === "mes" ? t("por mês") : t("por ano")}
        </p>
      </div>
      <p className="text-sm font-medium">{situacao}</p>
      {a.plano_agendado && (
        <p className="text-sm">
          {t("Novo plano a partir de")} {dia(a.proximo_vencimento)}: {a.plano_agendado.nome}
        </p>
      )}
      {a.modo === "teste" && <p className="text-xs text-warning-fg">{t("Modo de teste: nenhum pagamento aqui é real.")}</p>}
      {a.prazo_extra_ate && (
        <p className="text-sm">
          {t("Prazo extra até")} {data.format(new Date(a.prazo_extra_ate))}
        </p>
      )}
      {porClientes && (
        <div className="space-y-3">
          <div className="space-y-1">
            <div className="flex justify-between gap-4 text-sm">
              <span>{t("Clientes atendidos no mês")}</span>
              <span data-uso="clientes">{deLimite(numero.format(clientes), numero.format(cota))}</span>
            </div>
            <Barra pct={(clientes / cota) * 100} rotulo={t("Clientes atendidos no mês")} />
            {limiteDeClientes !== null && (
              <p
                className={clientes >= limiteDeClientes ? "text-sm text-destructive" : "text-xs text-muted-foreground"}
                data-testid="limite-de-clientes"
              >
                {(clientes >= limiteDeClientes
                  ? t("A IA parou de atender conversas novas: elas estão indo para a equipe. Ela volta quando o mês virar ou quando você mudar para um plano maior.")
                  : t("Ao passar de {limite}, as conversas novas vão para a equipe em vez da IA. Quem já estava conversando no dia segue com ela.")
                ).replace("{limite}", numero.format(limiteDeClientes))}
              </p>
            )}
          </div>
          {pctIa !== null && (
            <div className="space-y-1">
              <div className="flex justify-between gap-4 text-sm">
                <span>{t("IA do plano")}</span>
                <span data-uso="ia">{t("{pct}% usado").replace("{pct}", String(pctIa))}</span>
              </div>
              <Barra pct={pctIa} rotulo={t("IA do plano")} />
              <p className="text-xs text-muted-foreground">
                {t("Ao chegar a 100%, a IA para e as conversas passam para a equipe.")}
              </p>
            </div>
          )}
        </div>
      )}
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
        <dt>{t("Pessoas")}</dt>
        <dd data-uso="assentos">{deLimite(String(uso.assentos), limite(p.max_assentos))}</dd>
        <dt>{t("Números conectados")}</dt>
        <dd data-uso="canais">{deLimite(String(uso.canais), limite(p.max_canais))}</dd>
        {pctIa === null && (
          <>
            <dt>{t("Uso de IA no mês")}</dt>
            <dd data-uso="ia">
              {deLimite(
                usd.format(dados.gastoIaUsdCents / 100),
                p.teto_ia_usd_cents === null ? null : usd.format(p.teto_ia_usd_cents / 100),
              )}
            </dd>
          </>
        )}
      </dl>
    </Card>
  );
}

/** A barra do uso — verde, amarela a partir de 80%, vermelha em 100%. */
function Barra({ pct, rotulo }: { pct: number; rotulo: string }) {
  const largura = Math.max(0, Math.min(100, pct));
  const cor = pct >= 100 ? "bg-destructive" : pct >= 80 ? "bg-warning" : "bg-primary";
  return (
    <div
      className="h-2 w-full overflow-hidden rounded-full bg-muted"
      role="progressbar"
      aria-label={rotulo}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(largura)}
    >
      <div className={`h-full rounded-full ${cor}`} style={{ width: `${largura}%` }} />
    </div>
  );
}

/** A situação em linguagem simples (spec §9). Uma função, para a tela e o hub dizerem a mesma coisa. */
function situacaoDaAssinatura(
  a: NonNullable<DadosDoPainel["assinatura"]>,
  t: (texto: string) => string,
  dia: (v: string | null) => string,
): string {
  if (a.pagamento_inicial_pendente) return t("Aguardando o primeiro pagamento. O acesso será liberado após a confirmação.");
  switch (a.estado) {
    case "trial":
      if (!a.trial_ate) return t(ROTULO_DO_ESTADO.trial);
      return `${t("Teste grátis até")} ${dia(a.trial_ate)}${a.assinaturas_vivas > 0 ? ` · ${t("1ª cobrança agendada")}` : ""}`;
    case "ativa":
      return a.cancela_no_fim && a.proximo_vencimento ? `${t("Cancelada, acesso até")} ${dia(a.proximo_vencimento)}` : t(ROTULO_DO_ESTADO.ativa);
    case "em_atraso":
      return a.vencida_desde ? `${t("Em atraso desde")} ${dia(a.vencida_desde)}` : t(ROTULO_DO_ESTADO.em_atraso);
    case "cancelada":
      return a.proximo_vencimento && Date.parse(a.proximo_vencimento) > Date.now()
        ? `${t("Cancelada, acesso até")} ${dia(a.proximo_vencimento)}`
        : t(ROTULO_DO_ESTADO.cancelada);
  }
}
