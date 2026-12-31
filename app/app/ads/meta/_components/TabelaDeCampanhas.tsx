"use client";

import { format } from "date-fns";
import { useEffect, useMemo, useState } from "react";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useLocaleDeData, useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { Paginacao } from "@/components/ui/paginacao";
import { useT } from "@/hooks/i18n/useT";
import { casasDaMoeda, formatCents } from "@/lib/money";
import { CaretDown, CaretUp } from "@/lib/ui/icons";
import {
  armazenamentoLocal,
  gravarOrdemLembrada,
  lerOrdemLembrada,
} from "@/lib/plataformas-de-anuncio/meta/ordem-lembrada";
import {
  ORDEM_DA_COLUNA,
  ORDEM_PADRAO,
  type ColunaOrdenavel,
  type CriterioDeOrdenacao,
  direcaoDoCriterio,
  ordenarCampanhas,
  proximoCriterioDaColuna,
  rotuloDoIndicador,
} from "@/lib/plataformas-de-anuncio/meta/tabela-de-campanhas";
import type { LinhaDeCampanha } from "@/lib/plataformas-de-anuncio/types";

/**
 * As 16 colunas.
 *
 * ─── A regra que atravessa o arquivo inteiro: ausência vira "—" ─────────────
 *
 * Nenhum `?? 0` aqui. Campanha que não veiculou volta da plataforma sem `cpm`,
 * sem `ctr` e sem `cpc`, e campanha sem vídeo volta sem as métricas de vídeo —
 * quatro das sete campanhas da conta sondada estavam no primeiro caso. Escrever
 * "0,00%" onde não houve medição é uma afirmação falsa com aparência de dado, e
 * quem lê não tem como distinguir de um zero real. "—" é a verdade e não custa
 * nada.
 */

/**
 * `effective_status` → português.
 *
 * O vocabulário é da plataforma e vale a pena traduzir por inteiro: os valores
 * compostos (`CAMPAIGN_PAUSED`, `ADSET_PAUSED`) são justamente os que explicam
 * por que uma campanha "ativa" não está entregando, que é a pergunta que traz
 * alguém a esta tela.
 */
const ESTADO_LEGIVEL: Record<string, string> = {
  ACTIVE: "Ativa",
  PAUSED: "Pausada",
  DELETED: "Excluída",
  ARCHIVED: "Arquivada",
  IN_PROCESS: "Em processamento",
  WITH_ISSUES: "Com problemas",
  CAMPAIGN_PAUSED: "Campanha pausada",
  ADSET_PAUSED: "Conjunto pausado",
  DISAPPROVED: "Reprovada",
  PENDING_REVIEW: "Em análise",
  PREAPPROVED: "Pré-aprovada",
  PENDING_BILLING_INFO: "Aguardando dados de cobrança",
};

/** Verde só para quem está realmente entregando; âmbar para o que pede atenção. */
const TOM_DO_ESTADO: Record<string, string> = {
  ACTIVE: "text-emerald-600 dark:text-emerald-400",
  WITH_ISSUES: "text-amber-600 dark:text-amber-400",
  DISAPPROVED: "text-red-600 dark:text-red-400",
  PENDING_BILLING_INFO: "text-amber-600 dark:text-amber-400",
  PENDING_REVIEW: "text-amber-600 dark:text-amber-400",
};

const TRACO = "—";

function Numero({ valor, casas = 0 }: { valor: number | null; casas?: number }) {
  const tag = useTagDeIdioma();
  if (valor === null) return <span className="text-muted-foreground">{TRACO}</span>;
  return (
    <>
      {valor.toLocaleString(tag, {
        minimumFractionDigits: casas,
        maximumFractionDigits: casas,
      })}
    </>
  );
}

/**
 * Cabeçalho que ordena pelo clique (#3911, item 2).
 *
 * ─── Por que o `aria-sort` mora no `th`, e não no botão ─────────────────────
 *
 * `aria-sort` é atributo de CÉLULA de cabeçalho (`columnheader`): é ali que o
 * leitor de tela lê "ordenado do maior para o menor" ao percorrer a tabela. No
 * botão (que é o padrão de `ContactsTable`) ele é aceito pelo navegador e
 * ignorado pela tecnologia assistiva, então a seta nunca é anunciada.
 *
 * A seta desenhada é enfeite (`aria-hidden`): quem não vê a tela recebe a
 * mesma informação pelo `aria-sort`.
 */
function CabecalhoOrdenavel({
  rotulo,
  coluna,
  criterio,
  aoOrdenar,
  className,
}: {
  rotulo: string;
  coluna: ColunaOrdenavel;
  criterio: CriterioDeOrdenacao;
  aoOrdenar: (coluna: ColunaOrdenavel) => void;
  className?: string;
}) {
  const { primeiro, segundo } = ORDEM_DA_COLUNA[coluna];
  const ativa = criterio === primeiro || criterio === segundo;
  const direcao = ativa ? direcaoDoCriterio(criterio) : null;
  const apagado = "text-muted-foreground";
  const aceso = "text-foreground";

  return (
    <TableHead
      className={className}
      aria-sort={direcao === "asc" ? "ascending" : direcao === "desc" ? "descending" : "none"}
    >
      <button
        type="button"
        onClick={() => aoOrdenar(coluna)}
        className="inline-flex items-center gap-1 font-medium hover:text-foreground"
      >
        {rotulo}
        <span className="inline-flex flex-col -space-y-1" aria-hidden>
          <CaretUp size={12} weight="bold" className={direcao === "asc" ? aceso : apagado} />
          <CaretDown size={12} weight="bold" className={direcao === "desc" ? aceso : apagado} />
        </span>
      </button>
    </TableHead>
  );
}

function Percentual({
  valor,
  casas = 2,
  titulo,
}: {
  valor: number | null;
  casas?: number;
  /**
   * Por que a célula está vazia, quando ela está vazia por FALTA e não por zero.
   *
   * Vem da ressalva da leitura (`avisos` da resposta): "—" sozinho não separa
   * "a plataforma não devolveu esta métrica" de "esta campanha não mediu", e é
   * essa diferença que muda a ação de quem opera.
   */
  titulo?: string;
}) {
  const tag = useTagDeIdioma();
  if (valor === null)
    return (
      <span className="text-muted-foreground" title={titulo}>
        {TRACO}
      </span>
    );
  return (
    <>
      {valor.toLocaleString(tag, {
        minimumFractionDigits: casas,
        maximumFractionDigits: casas,
      })}
      %
    </>
  );
}

interface Props {
  linhas: LinhaDeCampanha[];
  /**
   * A moeda da CONTA, não a da instalação.
   *
   * Um token pode alcançar conta em USD e conta em BRL ao mesmo tempo. Formatar
   * tudo em real mostraria "R$ 364,63" para um gasto que foi em dólar — número
   * errado com aparência de certo, que é o pior erro possível numa tela de
   * custo. Vem de `/me/adaccounts`, por conta.
   */
  moeda: string;
  /**
   * Ressalvas da leitura, como a rota as devolve (`avisos`).
   *
   * Hoje só a coluna do Connect rate usa isto: quando a plataforma recusa os
   * campos da métrica, o número é AUSENTE (não zero) e a célula precisa dizer
   * isso no hover, em vez de mostrar um "—" mudo que parece medição faltando.
   */
  avisos?: string[];
}

export function TabelaDeCampanhas({ linhas, moeda, avisos }: Props) {
  const t = useT();
  const localeDaData = useLocaleDeData();

  /**
   * A ordenação é ESCOLHA DE LEITURA, não dado: mora no componente e não
   * atravessa a requisição. Quem lembra dela é o NAVEGADOR (#4480), pelo mesmo
   * `localStorage` do grupo fechado do menu — coluna de preferência no servidor
   * ficou fora do escopo da issue.
   *
   * A leitura é num `useEffect`, nunca no inicializador do estado: no servidor
   * não há `localStorage`, e ler na inicialização faria o HTML servido divergir
   * do primeiro render do cliente (erro de hidratação). Antes do efeito vale
   * `ORDEM_PADRAO`, que é também a ordem em que `linhas` já chega.
   */
  const [criterio, setCriterio] = useState<CriterioDeOrdenacao>(ORDEM_PADRAO);
  useEffect(() => {
    const lembrada = lerOrdemLembrada(armazenamentoLocal());
    if (lembrada !== ORDEM_PADRAO) setCriterio(lembrada);
  }, []);
  const linhasOrdenadas = useMemo(() => ordenarCampanhas(linhas, criterio), [linhas, criterio]);

  /**
   * "Só ativas" (#4412) recorta a lista JÁ ORDENADA: o filtro não mexe na
   * ordem, então marcar a caixa mantém o que o seletor escolheu. Desmarcada por
   * padrão, e sem memória entre visitas — guardar a escolha é outra fatia.
   */
  const [soAtivas, setSoAtivas] = useState(false);
  const linhasVisiveis = useMemo(
    () =>
      soAtivas ? linhasOrdenadas.filter((linha) => linha.status === "ACTIVE") : linhasOrdenadas,
    [linhasOrdenadas, soAtivas],
  );
  const [pagina, setPagina] = useState(1);
  const [tamanho, setTamanho] = useState(20);
  const totalDePaginas = Math.max(1, Math.ceil(linhasVisiveis.length / tamanho));
  const paginaAtual = Math.min(pagina, totalDePaginas);
  const linhasDaPagina = linhasVisiveis.slice((paginaAtual - 1) * tamanho, paginaAtual * tamanho);

  /** Troca e grava no mesmo gesto: a escolha vale já e sobrevive ao próximo F5. */
  function trocarCriterio(novo: CriterioDeOrdenacao) {
    setCriterio(novo);
    setPagina(1);
    gravarOrdemLembrada(armazenamentoLocal(), novo);
  }

  /**
   * O clique no cabeçalho cai na MESMA troca do seletor.
   *
   * Dois controles, um estado: se o cabeçalho tivesse um `useState` próprio, o
   * seletor passaria a mentir sobre a ordem desenhada e o `localStorage`
   * guardaria só a metade que ninguém está vendo.
   */
  function ordenarPorColuna(coluna: ColunaOrdenavel) {
    trocarCriterio(proximoCriterioDaColuna(coluna, criterio));
  }

  /**
   * A ressalva da leitura, quando existe: é o `title` do "—" da coluna do
   * Connect rate. Sem ela, "não veio da plataforma" e "mediu zero" ficam
   * idênticos na tela — e o erro invisível é pior que o visível.
   */
  const ressalvaDoConnectRate = avisos?.length ? avisos.join(" ") : undefined;

  const dinheiro = (valor: number | null) => {
    if (valor === null) return <span className="text-muted-foreground">{TRACO}</span>;
    // A plataforma manda o valor inteiro (4321.5). formatCents lê as unidades
    // menores da moeda, então a conta devolve a mesma escala — e guarani e
    // iene, sem centavos, não saem cem vezes maiores. O formato é o da moeda,
    // não o do idioma do painel.
    return <>{formatCents(Math.round(valor * 10 ** casasDaMoeda(moeda)), moeda)}</>;
  };

  const estado = (valor: string | null) => {
    if (!valor) return <span className="text-muted-foreground">{TRACO}</span>;
    return <span className={TOM_DO_ESTADO[valor] ?? ""}>{t(ESTADO_LEGIVEL[valor] ?? valor)}</span>;
  };

  /**
   * O `start_time` da plataforma (`2026-08-14T00:00:00-0300`) → "dd/MM/yyyy", no
   * idioma de quem lê.
   *
   * O DIA vem do próprio texto, não do instante: a plataforma escreve a hora no
   * fuso da CONTA de anúncios, e é nesse fuso que o Gerenciador mostra a data.
   * Converter para o fuso do navegador faria a campanha que começou à meia-noite
   * de São Paulo aparecer na véspera para quem abre a tela de outro fuso.
   *
   * Texto que não começa por uma data de calendário válida vira "—", como nas
   * outras colunas — e nunca chega ao `format`, que LANÇA com data inválida e
   * derrubaria a tabela inteira por causa de uma célula.
   */
  const inicio = (valor: string | null) => {
    const traco = <span className="text-muted-foreground">{TRACO}</span>;
    const pedacos = valor ? /^(\d{4})-(\d{2})-(\d{2})/.exec(valor) : null;
    const [ano, mes, diaDoMes] = (pedacos ?? []).slice(1).map(Number);
    if (ano === undefined || mes === undefined || diaDoMes === undefined) return traco;
    const dia = new Date(ano, mes - 1, diaDoMes);
    // 2026-02-31 vira 03/03 no `Date`: data que não existe no calendário é "—".
    if (dia.getFullYear() !== ano || dia.getMonth() !== mes - 1 || dia.getDate() !== diaDoMes) {
      return traco;
    }
    return <>{format(dia, "dd/MM/yyyy", { locale: localeDaData })}</>;
  };

  if (linhas.length === 0) {
    return (
      <p className="rounded-md border p-4 text-sm text-muted-foreground">
        {/*
          Vazio tem duas causas opostas e dizer só "nenhuma campanha" esconderia
          a segunda: ou a conta não tem campanha nenhuma, ou tem e nenhuma delas
          existia no período escolhido. A segunda se resolve mudando o período,
          e quem não souber disso vai concluir que a integração está quebrada.
        */}
        {t(
          "Nenhuma campanha neste período. Ou a conta ainda não tem campanhas, ou elas foram criadas depois da data escolhida.",
        )}
      </p>
    );
  }

  return (
    <div className="space-y-2">
      {/*
        O controle mora ACIMA da tabela, e fora do contêiner de scroll: são 16
        colunas, e dentro do `overflow-x-auto` ele rolaria junto, ficando fora da
        tela justamente em tela estreita, que é onde ele mais importa.
      */}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <label className="mr-2 flex shrink-0 items-center gap-2 text-sm text-muted-foreground">
          <input
            type="checkbox"
            checked={soAtivas}
            onChange={(evento) => {
              setSoAtivas(evento.target.checked);
              setPagina(1);
            }}
            className="size-4 accent-[var(--color-accent)]"
          />
          {t("Só ativas")}
        </label>
        {/* Rótulo e seletor quebram juntos: no celular "Ordenar por" não fica na linha do "Só ativas". */}
        <div className="flex shrink-0 items-center gap-2">
          <label htmlFor="ordem-das-campanhas" className="text-sm text-muted-foreground">
            {t("Ordenar por")}
          </label>
          <select
            id="ordem-das-campanhas"
            value={criterio}
            onChange={(evento) => trocarCriterio(evento.target.value as CriterioDeOrdenacao)}
            className="h-9 rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm"
          >
            {/*
              O rótulo diz o que a ordem SIGNIFICA para quem opera, não o nome do
              campo: "mais recentes" é `created_time` desc, e ninguém abre a aba
              pensando em `created_time`.

              As ordens estão em grupos porque o cabeçalho também ordena (#3911,
              item 2): o seletor virou o lugar de ver TODAS as ordens disponíveis,
              e onze opções soltas não se leem. As duas primeiras continuam sendo
              as que a tela já oferecia desde o #3921.
            */}
            <optgroup label={t("Data de criação")}>
              <option value="mais_recentes">{t("Mais recentes")}</option>
              <option value="mais_antigas">{t("Mais antigas")}</option>
            </optgroup>
            <optgroup label={t("Data de início")}>
              <option value="inicio_recente">{t("Início mais recente")}</option>
              <option value="inicio_antiga">{t("Início mais antigo")}</option>
            </optgroup>
            <optgroup label={t("Métricas")}>
              <option value="gasto_maior">{t("Maior gasto")}</option>
              <option value="gasto_menor">{t("Menor gasto")}</option>
              <option value="resultado_maior">{t("Mais resultados")}</option>
              <option value="resultado_menor">{t("Menos resultados")}</option>
              <option value="custo_menor">{t("Menor custo por resultado")}</option>
              <option value="custo_maior">{t("Maior custo por resultado")}</option>
            </optgroup>
            <optgroup label={t("Status")}>
              <option value="status">{t("Ativas primeiro")}</option>
            </optgroup>
          </select>
        </div>
      </div>
      {/*
        O scroll horizontal mora AQUI, num contêiner próprio — nunca no `<body>`.
        São 16 colunas; em telas estreitas a tabela rola dentro do próprio quadro e
        a página segue parada, que é o combinado do produto para conteúdo largo.
      */}
      {linhasVisiveis.length === 0 ? (
        /*
          O filtro esvaziou a tabela, mas a conta TEM campanhas no período: a
          frase diz isso, para ninguém confundir com conta vazia — e os controles
          seguem acima, para desmarcar a caixa ali mesmo.
        */
        <p className="rounded-md border p-4 text-sm text-muted-foreground">
          {t("Nenhuma campanha ativa neste período.")}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="sticky left-0 z-10 bg-bg">{t("Campanha")}</TableHead>
                <TableHead>{t("Status")}</TableHead>
                <TableHead>{t("Veiculação")}</TableHead>
                <CabecalhoOrdenavel
                  rotulo={t("Início")}
                  coluna="inicio"
                  criterio={criterio}
                  aoOrdenar={ordenarPorColuna}
                />
                <CabecalhoOrdenavel
                  rotulo={t("Resultado")}
                  coluna="resultado"
                  criterio={criterio}
                  aoOrdenar={ordenarPorColuna}
                  className="text-right"
                />
                <CabecalhoOrdenavel
                  rotulo={t("Custo por Resultado")}
                  coluna="custo"
                  criterio={criterio}
                  aoOrdenar={ordenarPorColuna}
                  className="text-right"
                />
                <CabecalhoOrdenavel
                  rotulo={t("Valor Gasto")}
                  coluna="gasto"
                  criterio={criterio}
                  aoOrdenar={ordenarPorColuna}
                  className="text-right"
                />
                <TableHead className="text-right">{t("Impressões")}</TableHead>
                <TableHead className="text-right">{t("Alcance")}</TableHead>
                <TableHead className="text-right">{t("CPM")}</TableHead>
                <TableHead className="text-right">{t("CTR")}</TableHead>
                {/*
                Coluna nova, logo depois do CTR — e a ÚNICA das duas derivadas que
                fica sem o numerador escrito no rótulo. Não é inconsistência: o
                Hook Rate precisa avisar que o numerador dele diverge do de
                mercado (3s → total de reproduções); aqui numerador e denominador
                são exatamente os do Gerenciador de Anúncios, então a fórmula só
                precisa estar a um hover de distância e o rótulo curto mantém a
                coluna da largura das vizinhas.

                Fica visível mesmo quando nenhuma linha tem valor (conta só com
                campanha de mensagem): coluna que aparece e some conforme o
                período faz a tabela pular, e "—" já diz o que precisa dizer.
              */}
                <TableHead
                  className="text-right"
                  title={t("Visualizações da página ÷ cliques no link")}
                >
                  {t("Connect rate")}
                </TableHead>
                <TableHead className="text-right">{t("Frequência")}</TableHead>
                <TableHead className="text-right">{t("CPC")}</TableHead>
                {/*
                O rótulo diz o numerador de propósito. O Hook Rate de mercado usa
                reproduções de 3 segundos, e esse campo FOI REMOVIDO da v22.0 —
                sobrou o total de reproduções, que dá um número maior. Uma coluna
                "Hook Rate" pelada não bateria com o Gerenciador e não explicaria
                por quê; com o numerador escrito, bate a conta na hora.
              */}
                <TableHead className="text-right" title={t("Reproduções de vídeo ÷ impressões")}>
                  {t("Hook Rate")}
                  <span className="ml-1 font-normal text-muted-foreground">
                    {t("(reproduções)")}
                  </span>
                </TableHead>
                <TableHead className="text-right">{t("ThruPlays")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {linhasDaPagina.map((linha) => {
                const rotulo = rotuloDoIndicador(linha.resultado.indicador);
                return (
                  <TableRow key={linha.campanhaId}>
                    <TableCell className="sticky left-0 z-10 max-w-[9rem] bg-bg font-medium md:max-w-[22rem]">
                      <span
                        className="block max-w-[9rem] truncate md:max-w-[22rem]"
                        title={linha.nome}
                      >
                        {linha.nome}
                      </span>
                    </TableCell>
                    <TableCell>{estado(linha.status)}</TableCell>
                    <TableCell>{estado(linha.veiculacao)}</TableCell>
                    <TableCell className="whitespace-nowrap">{inicio(linha.iniciadaEm)}</TableCell>
                    <TableCell className="text-right">
                      <Numero valor={linha.resultado.valor} />
                      {/*
                      O rótulo do indicador viaja com o número. "15" sozinho não
                      diz se são conversas, cadastros ou compras — e a tabela
                      mistura objetivos, então a mesma coluna significa coisas
                      diferentes em linhas vizinhas.
                    */}
                      {rotulo && (
                        <span className="block text-xs font-normal text-muted-foreground">
                          {t(rotulo)}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {dinheiro(linha.resultado.custoPorResultado)}
                    </TableCell>
                    <TableCell className="text-right">{dinheiro(linha.gasto)}</TableCell>
                    <TableCell className="text-right">
                      <Numero valor={linha.impressoes} />
                    </TableCell>
                    <TableCell className="text-right">
                      <Numero valor={linha.alcance} />
                    </TableCell>
                    <TableCell className="text-right">{dinheiro(linha.cpm)}</TableCell>
                    <TableCell className="text-right">
                      <Percentual valor={linha.ctr} />
                    </TableCell>
                    <TableCell className="text-right">
                      <Percentual valor={linha.connectRate} titulo={ressalvaDoConnectRate} />
                    </TableCell>
                    <TableCell className="text-right">
                      <Numero valor={linha.frequencia} casas={2} />
                    </TableCell>
                    <TableCell className="text-right">{dinheiro(linha.cpc)}</TableCell>
                    <TableCell className="text-right">
                      <Percentual valor={linha.hookRate} />
                    </TableCell>
                    <TableCell className="text-right">
                      <Numero valor={linha.thruPlays} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {linhasVisiveis.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs text-text-muted">
            {t("A paginação considera as campanhas carregadas.")}
          </p>
          <Paginacao
            pagina={paginaAtual}
            totalDePaginas={totalDePaginas}
            total={linhasVisiveis.length}
            tamanho={tamanho}
            onPagina={setPagina}
            onTamanho={(n) => {
              setTamanho(n);
              setPagina(1);
            }}
          />
        </div>
      )}
    </div>
  );
}
