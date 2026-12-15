/**
 * A Central de conversões — a visão numérica do livro-razão.
 *
 * Mora na aba Configuração de `settings/conversoes`, ANTES do formulário:
 * é a pergunta que um dono de tráfego abre primeiro ("quantas venderam
 * hoje? em qual canal? tem falha? a Meta está conectada?"), e era a
 * peça ausente que o `historico.ts` respondia só linha a linha.
 *
 * ⚠️ MESMA FONTE. O bloco lê o mesmo `lerResumoDaCentral` do módulo
 * (`lib/conversoes/resumo-da-central.ts`) que o `HistoricoDeEnvios` da
 * aba vizinha — nenhuma segunda fonte, nenhuma contagem própria.
 *
 * O "token health" é a saúde da linha de credencial, não uma chamada
 * ao Meta Graph em cada load: `conectado` = linha existe; `chave
 * mestra ausente` = linha existe mas a cifra não pode abrir (o
 * `update.sh` ainda não rodou). Uma verificação do expiração do token
 * pela Graph API em cada leitura da tela seria caro e limitaria a
 * cota; essa é a parte que ainda falta (gap G12, um endpoint à parte).
 */
import {
  type ResumoDaCentral,
  type SaudeDoCanal,
} from "@/lib/conversoes/resumo-da-central";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

/** O estilo da chip de saúde do canal — semáforo de 3 estados. */
const ESTILO_SAÚDE: Record<SaudeDoCanal, string> = {
  vivo: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  sem_conexao: "border-destructive/40 bg-destructive/10 text-destructive",
  cifra_indisponivel: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
};

/** O estilo da KPI de situação — as quatro situações do livro. */
const ESTILO_SITUACAO: Record<
  "entregue" | "falha" | "aguardando" | "naoEnviado",
  { cor: string; rotulo: string }
> = {
  entregue: {
    cor: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    rotulo: "Entregues",
  },
  falha: {
    cor: "border-destructive/40 bg-destructive/10 text-destructive",
    rotulo: "Falhas",
  },
  aguardando: {
    cor: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
    rotulo: "Aguardando plataforma",
  },
  naoEnviado: {
    cor: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
    rotulo: "Não enviadas",
  },
};

/** A ordem das quatro KPIs de situação — módulo, fora do JSX. */
const SITUACOES_EM_ORDEM = ["entregue", "falha", "aguardando", "naoEnviado"] as const;

function nomePlataforma(plataforma: string, t: (s: string) => string): string {
  switch (plataforma) {
    case "meta_ads":
      return t("Meta Ads");
    case "google_ads":
      return t("Google Ads");
    default:
      return plataforma;
  }
}

function saudeDoCanalEmTexto(s: SaudeDoCanal, t: (s: string) => string): string {
  switch (s) {
    case "vivo":
      return t("Conectado");
    case "sem_conexao":
      return t("Sem conexão");
    case "cifra_indisponivel":
      return t("Chave mestra ausente");
  }
}

function quandoUltimo(iso: string | null, idioma: Idioma, t: (s: string) => string): string {
  if (!iso) return t("Nenhuma atividade");
  return new Date(iso).toLocaleString(idioma);
}

/** O cartão de KPI que compõe a Central. */
export function CentralDeConversoes({
  resumo,
  truncado,
  idioma,
}: {
  resumo: ResumoDaCentral;
  /** `true` quando o livro-razão tem mais linhas do que a leitura alcançou
   *  (o PostgREST corta em 1.000 por chamada): a contagem é honesta sobre
   *  o que leu, e a tela avisa — a mesma regra da rota de campanha (G6). */
  truncado: boolean;
  idioma: Idioma;
}) {
  const t = (texto: string) => traduzir(texto, idioma);

  const { porPlataforma, totais, canais } = resumo;

  return (
    <section className="flex flex-col gap-4" data-testid="central-conversoes">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">{t("Central de conversões")}</h2>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {t(
            "Quantas vendas foram reportadas, quantas falharam, em qual canal, e se a integração de cada canal está viva. Tudo a partir do mesmo livro-razão do histórico — sem contagem à parte.",
          )}
        </p>
      </div>

      {/* A grade de KPIs — as quatro situações + a saúde dos dois canais. */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {SITUACOES_EM_ORDEM.map((situacao) => {
          const cfg = ESTILO_SITUACAO[situacao];
          return (
            <div
              key={situacao}
              className={`rounded-md border p-3 ${cfg.cor}`}
              data-testid={`kpi-${situacao}`}
            >
              <p className="text-xs font-medium uppercase tracking-wide opacity-70">
                {t(cfg.rotulo)}
              </p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">
                {totais[situacao]}
              </p>
            </div>
          );
        })}
        <div className="rounded-md border border-muted/40 bg-muted/20 p-3">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {t("Negócios distintos")}
          </p>
          <p className="mt-1 text-2xl font-semibold tabular-nums">
            {totais.negociosDistintos}
          </p>
        </div>
      </div>

      {/* O rollup por canal — a tabela com o dedup por (lead, canal). */}
      {porPlataforma.length > 0 && (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left">
              <tr>
                <th className="p-3 font-medium">{t("Canal")}</th>
                <th className="p-3 font-medium text-right">{t("Entregues")}</th>
                <th className="p-3 font-medium text-right">{t("Falhas")}</th>
                <th className="p-3 font-medium text-right">{t("Aguardando plataforma")}</th>
                <th className="p-3 font-medium text-right">{t("Não enviadas")}</th>
                <th className="p-3 font-medium text-right">{t("Negócios distintos")}</th>
                <th className="p-3 font-medium text-right">{t("Último envio")}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {porPlataforma.map((linha) => (
                <tr key={linha.plataforma} data-plataforma={linha.plataforma}>
                  <td className="p-3 font-medium">
                    {nomePlataforma(linha.plataforma, t)}
                  </td>
                  <td className="p-3 text-right tabular-nums">{linha.entregue}</td>
                  <td className="p-3 text-right tabular-nums">{linha.falha}</td>
                  <td className="p-3 text-right tabular-nums">{linha.aguardando}</td>
                  <td className="p-3 text-right tabular-nums">{linha.naoEnviado}</td>
                  <td className="p-3 text-right tabular-nums">{linha.negociosDistintos}</td>
                  <td className="p-3 text-right text-muted-foreground">
                    {quandoUltimo(linha.ultimoTentadoEm, idioma, t)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* A saúde dos dois canais — o "token health probe" da Central. */}
      <div className="flex flex-wrap gap-2 text-xs">
        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium ${ESTILO_SAÚDE[canais.meta]}`}
          data-testid="saude-meta"
        >
          <span
            className={`size-2 rounded-full ${
              canais.meta === "vivo"
                ? "bg-emerald-500"
                : canais.meta === "cifra_indisponivel"
                  ? "bg-amber-500"
                  : "bg-destructive"
            }`}
          />
          {t("Meta Ads")}: {saudeDoCanalEmTexto(canais.meta, t)}
        </span>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium ${ESTILO_SAÚDE[canais.google]}`}
          data-testid="saude-google"
        >
          <span
            className={`size-2 rounded-full ${
              canais.google === "vivo"
                ? "bg-emerald-500"
                : "bg-destructive"
            }`}
          />
          {t("Google Ads")}: {saudeDoCanalEmTexto(canais.google, t)}
        </span>
      </div>

      {/* O total de tudo — a contagem deduped por (lead, canal). */}
      <p className="text-sm text-muted-foreground">
        {t("Total de conversões reportadas:")}{" "}
        <span className="font-medium text-foreground tabular-nums">{totais.total}</span>
        {totais.ultimoTentadoEm && (
          <>
            {" "}— {t("última atividade em")}{" "}
            <span className="font-medium text-foreground">
              {quandoUltimo(totais.ultimoTentadoEm, idioma, t)}
            </span>
          </>
        )}
      </p>

      {truncado && (
        <div role="alert" className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300">
          {t(
            "Esta organização tem mais conversões do que a leitura alcança de uma vez: os totais acima refletem as mais recentes 5.000 linhas do livro-razão. O histórico completo está na aba vizinha.",
          )}
        </div>
      )}
    </section>
  );
}
