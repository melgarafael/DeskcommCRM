"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useT } from "@/hooks/i18n/useT";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import type { PainelDosRecados, RecadoNaTela } from "@/lib/recados/painel";
import { ArrowSquareOut, CaretLeft, Megaphone, Play, ShieldWarning } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

import {
  abrirRecados,
  CONSULTA_DOS_RECADOS,
  marcarRecusaVista,
  quemAbriuOsRecados,
  useAcoesDosRecados,
  useRecados,
  useVistaDosRecados,
  type AcoesDosRecados,
} from "./dados";
import { avisarFalhaDeEscrita, ID_DO_ICONE_DE_RECADOS } from "./FaixaDeRecado";
import {
  buscaFalhou,
  chavesNaTela,
  ehCritico,
  ehDestinoInterno,
  estadoCurto,
  ordenarRecados,
  URL_DO_VIDEO_DA_APRESENTACAO,
} from "./regras";

export const TELA_DOS_RECADOS = "/app/settings/recados";
/** Quem chega de um aviso cai com o foco na chave "Sobre o sistema". */
export const ANCORA_DOS_AVISOS = "avisos";
const TELA_DE_ATUALIZACAO = "/app/settings/atualizacao";

const fechar = () => abrirRecados(null);

function SeloDoTipo({ recado }: { recado: RecadoNaTela }) {
  const t = useT();
  if (recado.tipo === "oportunidade") {
    return (
      <Badge variant="neutral">
        <Megaphone aria-hidden size={12} />
        {t("Oportunidade")}
      </Badge>
    );
  }
  return ehCritico(recado) ? (
    <Badge variant="error">
      <ShieldWarning aria-hidden size={12} />
      {t("Segurança")}
    </Badge>
  ) : (
    <Badge variant="info">{t("Sistema")}</Badge>
  );
}

function Nota({ tom, children }: { tom: "neutro" | "seguranca"; children: ReactNode }) {
  return (
    <div
      className={cn(
        "rounded-md border p-3 text-sm",
        tom === "neutro" && "border-border bg-surface-elevated text-muted-foreground",
        tom === "seguranca" && "border-error bg-error-bg",
      )}
    >
      {children}
    </div>
  );
}

export function GavetaDeRecados() {
  const t = useT();
  const vista = useVistaDosRecados();
  // `lidoEm` muda a cada leitura do painel que deu certo.
  const { data: painel, isError, dataUpdatedAt: lidoEm } = useRecados();
  const acoes = useAcoesDosRecados();
  const consultas = useQueryClient();
  const titulo = useRef<HTMLHeadingElement | null>(null);
  const pedidas = useRef(new Set<string>());
  const [anuncio, setAnuncio] = useState("");

  // "Novo" é de quando a gaveta abriu: abrir a lista marca tudo como visto, e
  // sem esta foto o selo sumiria no instante em que a pessoa começa a ler.
  const [vistaAnterior, setVistaAnterior] = useState(vista);
  const [novos, setNovos] = useState<ReadonlySet<string>>(new Set());
  if (vista !== vistaAnterior) {
    setVistaAnterior(vista);
    if (vistaAnterior === null) setNovos(new Set(painel?.recados.filter((r) => !r.visto).map((r) => r.id)));
  }

  // O recado aberto fica na tela mesmo depois de sair do painel (dispensado, ou
  // oportunidades desligadas ali mesmo): é o que mantém o "Desfazer" à mão.
  const idAberto = vista?.tipo === "recado" ? vista.id : null;
  const noPainel = painel?.recados.find((r) => r.id === idAberto);
  const [foto, setFoto] = useState<RecadoNaTela | null>(null);
  if (noPainel && noPainel !== foto) setFoto(noPainel);
  const aberto = noPainel ?? (foto?.id === idAberto ? foto : null);

  const tipoDaVista = vista?.tipo ?? null;
  useEffect(() => {
    titulo.current?.focus();
  }, [tipoDaVista, idAberto]);

  // Marcas de leitura: abrir a lista marca os comuns; o crítico só ao ser
  // aberto. Ninguém pediu nada, então a falha não vira aviso — e a tela segue
  // honesta sozinha: sem a marca gravada, o recado continua "Novo" e o ponto do
  // ícone continua aceso. A marca que não chegou é tentada de novo a cada
  // leitura do painel (`lidoEm`) com a gaveta aberta, e na próxima abertura.
  useEffect(() => {
    if (!painel || tipoDaVista === null) return;
    const pedir = (chave: string, pedido: () => Promise<void>) => {
      if (pedidas.current.has(chave)) return;
      pedidas.current.add(chave);
      pedido().catch(() => pedidas.current.delete(chave));
    };
    if (tipoDaVista === "apresentacao" && !painel.estreia.apresentacao_vista) {
      pedir("apresentacao", () => acoes.estreia("apresentacao_aberta"));
    }
    if (tipoDaVista === "lista") {
      if (painel.estado.situacao === "recusado") marcarRecusaVista();
      const ids = painel.recados.filter((r) => !r.visto && !ehCritico(r)).map((r) => r.id);
      if (ids.length > 0) {
        pedir(ids.join(","), () => acoes.marcas(Object.fromEntries(ids.map((id) => [id, "visto" as const]))));
      }
    }
    if (noPainel && !noPainel.visto) pedir(noPainel.id, () => acoes.marcas({ [noPainel.id]: "visto" }));
  }, [painel, tipoDaVista, noPainel, acoes, lidoEm]);

  async function verOsRecados() {
    try {
      await acoes.estreia("pediu_para_ver");
    } catch (erro) {
      avisarFalhaDeEscrita(erro);
      return;
    }
    // O pedido foi gravado e o painel, relido — e é a releitura que busca. O
    // anúncio diz o que ela trouxe, não o que se esperava dela.
    const situacao = consultas.getQueryData<PainelDosRecados>(CONSULTA_DOS_RECADOS)?.estado.situacao;
    setAnuncio(
      situacao === "ok"
        ? t("Recados buscados.")
        : situacao === "recusado"
          ? t("Um arquivo de recados foi recusado porque não pôde ser confirmado.")
          : situacao === "atualize"
            ? t("Atualize o sistema para voltar a receber recados.")
            : situacao !== undefined && buscaFalhou(situacao)
              ? t("A busca falhou. Seu sistema tenta de novo mais tarde, quando você abrir o sistema.")
              : t("Pedido registrado. A busca ainda não aconteceu."),
    );
    abrirRecados({ tipo: "lista" });
  }

  return (
    <Sheet open={vista !== null} onOpenChange={(abrir) => !abrir && fechar()}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 overflow-y-auto p-0 sm:max-w-md"
        // O botão que abriu pode não existir mais (a faixa fecha ao abrir a
        // gaveta): aí o foco volta ao ícone, que é onde os recados moram.
        onCloseAutoFocus={(evento) => {
          evento.preventDefault();
          (quemAbriuOsRecados() ?? document.getElementById(ID_DO_ICONE_DE_RECADOS))?.focus();
        }}
      >
        <div className="border-b border-border px-6 py-4 pr-12">
          {tipoDaVista !== "lista" && tipoDaVista !== null && (
            <button
              type="button"
              onClick={() => abrirRecados({ tipo: "lista" })}
              className="mb-2 inline-flex min-h-11 items-center gap-1 text-xs text-muted-foreground hover:text-foreground lg:min-h-0"
            >
              <CaretLeft aria-hidden size={14} />
              {t("Recados")}
            </button>
          )}
          <SheetTitle ref={titulo} tabIndex={-1} className="break-words text-base outline-hidden">
            {tipoDaVista === "apresentacao"
              ? t("O que são os recados")
              : tipoDaVista === "recado" && aberto
                ? aberto.titulo
                : t("Recados")}
          </SheetTitle>
          <SheetDescription className={cn("mt-1 text-xs", tipoDaVista !== "lista" && "sr-only")}>
            {t("Da equipe que mantém este sistema, para quem o administra. Quem atende não vê.")}
          </SheetDescription>
        </div>

        <div className="flex flex-1 flex-col gap-4 px-6 py-4">
          {!painel ? (
            <p className="text-sm text-muted-foreground" role="status">
              {isError ? t("Não foi possível carregar os recados agora.") : t("Carregando…")}
            </p>
          ) : tipoDaVista === "apresentacao" ? (
            <Apresentacao painel={painel} aoVerOsRecados={verOsRecados} />
          ) : tipoDaVista === "recado" ? (
            aberto ? (
              <RecadoAberto key={aberto.id} recado={aberto} painel={painel} acoes={acoes} anunciar={setAnuncio} />
            ) : (
              <p className="text-sm text-muted-foreground">{t("Este recado não está mais na lista.")}</p>
            )
          ) : (
            <Lista painel={painel} novos={novos} aoVerOsRecados={verOsRecados} />
          )}
        </div>

        {painel && tipoDaVista === "lista" && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-6 py-3 text-xs text-muted-foreground">
            <span>
              <FraseDoQueRecebe painel={painel} />
            </span>
            <Link
              href={TELA_DOS_RECADOS}
              onClick={fechar}
              className="inline-flex min-h-11 items-center text-accent underline underline-offset-4 lg:min-h-0"
            >
              {t("Escolher o que receber")}
            </Link>
          </div>
        )}
        <span aria-live="polite" className="sr-only">
          {anuncio}
        </span>
      </SheetContent>
    </Sheet>
  );
}

function FraseDoQueRecebe({ painel }: { painel: PainelDosRecados }) {
  const t = useT();
  const estado = estadoCurto(painel.preferencias, painel.marca_propria);
  if (estado === "ligado") return t("Você recebe: avisos sobre o sistema e oportunidades.");
  if (estado === "so_avisos") return t("Você recebe: só avisos sobre o sistema.");
  if (estado === "so_oportunidades") return t("Você recebe: só oportunidades.");
  return t("Você não recebe recados.");
}

function Vazio({ titulo, texto, children }: { titulo: string; texto: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2 py-6">
      <p className="text-sm font-medium">{titulo}</p>
      <p className="text-sm text-muted-foreground">{texto}</p>
      {children}
    </div>
  );
}

function Lista({
  painel,
  novos,
  aoVerOsRecados,
}: {
  painel: PainelDosRecados;
  novos: ReadonlySet<string>;
  aoVerOsRecados: () => void;
}) {
  const t = useT();
  const { situacao } = painel.estado;
  const estado = estadoCurto(painel.preferencias, painel.marca_propria);
  const desligado = estado === "desligado" || estado === "travado";
  const recados = ordenarRecados(painel.recados);

  return (
    <>
      {situacao === "sem_confirmacao" && (
        <Nota tom="neutro">
          <strong className="text-foreground">
            {t("Não foi possível confirmar os recados nos últimos 3 dias.")}
          </strong>{" "}
          {t("Nada é mostrado até a próxima busca dar certo.")}
        </Nota>
      )}
      {buscaFalhou(situacao) && (
        <Nota tom="neutro">
          {/* Sem nenhuma busca confirmada não há "o que está abaixo": a frase longa mentiria. */}
          {painel.estado.ultima_confirmacao === null
            ? t("A última busca falhou. Seu sistema tenta de novo mais tarde, quando você abrir o sistema.")
            : t(
                "A última busca falhou. Seu sistema tenta de novo mais tarde, quando você abrir o sistema. O que está abaixo veio da última busca que deu certo.",
              )}
        </Nota>
      )}
      {situacao === "recusado" && (
        <Nota tom="seguranca">
          <span className="flex items-start gap-2">
            <ShieldWarning aria-hidden size={16} className="mt-0.5 shrink-0 text-error-fg" />
            <span>
              <strong>{t("Um arquivo de recados foi recusado porque não pôde ser confirmado.")}</strong>{" "}
              {t(
                "Nada dele foi mostrado. O que está abaixo veio da última busca confirmada. Você não precisa fazer nada.",
              )}
            </span>
          </span>
        </Nota>
      )}
      {situacao === "atualize" && (
        <Nota tom="neutro">
          <strong className="text-foreground">{t("Atualize o sistema para voltar a receber recados.")}</strong>{" "}
          {t(
            "Esta versão não consegue ler o arquivo mais novo. O que está abaixo veio da última busca que deu certo.",
          )}
          <Button asChild variant="outline" size="sm" className="mt-2 flex w-fit">
            <Link href={TELA_DE_ATUALIZACAO} onClick={fechar}>
              {t("Abrir a atualização")}
            </Link>
          </Button>
        </Nota>
      )}

      {desligado ? (
        <Vazio titulo={t("Recados desligados.")} texto={t("Este sistema não busca mais o arquivo de recados.")} />
      ) : situacao === "nunca_buscou" && !painel.estreia.busca_liberada ? (
        <Vazio
          titulo={t("Nada foi buscado ainda.")}
          texto={t("Seu sistema só começa a buscar recados amanhã, ou antes, se você pedir para ver.")}
        >
          <Button type="button" variant="outline" size="sm" onClick={aoVerOsRecados}>
            {t("Ver os recados")}
          </Button>
        </Vazio>
      ) : recados.length === 0 && situacao !== "sem_confirmacao" ? (
        <Vazio
          titulo={t("Nenhum recado por enquanto.")}
          texto={
            situacao === "ainda_nao_buscou_desde_que_religou"
              ? t("Seu sistema ainda não buscou desde que você religou.")
              : t("Quando a equipe que mantém este sistema publicar um, ele aparece aqui.")
          }
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {recados.map((recado) => (
            <li key={recado.id}>
              <button
                type="button"
                onClick={() => abrirRecados({ tipo: "recado", id: recado.id })}
                className={cn(
                  "flex w-full flex-col items-start gap-1 rounded-md border p-3 text-left transition-colors hover:border-accent",
                  ehCritico(recado) ? "border-error bg-error-bg" : "border-border",
                )}
              >
                <span className="flex flex-wrap items-center gap-2">
                  <SeloDoTipo recado={recado} />
                  {(!recado.visto || novos.has(recado.id)) && <Badge>{t("Novo")}</Badge>}
                </span>
                <span className="break-words text-sm font-medium">{recado.titulo}</span>
                <span className="break-words text-xs text-muted-foreground">{recado.resumo}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <button
        type="button"
        onClick={() => abrirRecados({ tipo: "apresentacao" })}
        className="mt-auto inline-flex min-h-11 w-fit items-center text-xs text-accent underline underline-offset-4 lg:min-h-0"
      >
        {t("Rever a apresentação")}
      </button>
    </>
  );
}

function RecadoAberto({
  recado,
  painel,
  acoes,
  anunciar,
}: {
  recado: RecadoNaTela;
  painel: PainelDosRecados;
  acoes: AcoesDosRecados;
  anunciar: (texto: string) => void;
}) {
  const t = useT();
  const tag = tagDeIdioma(useIdioma());
  const critico = ehCritico(recado);
  // No crítico só a ação de correção tem peso de botão; o resto vira link de texto.
  const controle = critico ? "link" : "outline";
  const [semOportunidades, setSemOportunidades] = useState<null | { avisosLigados: boolean }>(null);
  const [dispensado, setDispensado] = useState(false);
  const chaves = chavesNaTela(painel.preferencias);

  async function escrever(pedido: () => Promise<void>, depois: () => void) {
    try {
      await pedido();
    } catch (erro) {
      avisarFalhaDeEscrita(erro);
      return;
    }
    depois();
  }

  const expira = new Date(recado.expira_em);
  const acao = recado.acao;

  return (
    <article className="flex flex-col gap-4">
      <div>
        <SeloDoTipo recado={recado} />
      </div>
      {/* Texto puro, sempre: o conteúdo vem de um arquivo de fora. Nada de HTML, nada de virar link. */}
      <p className="whitespace-pre-line break-words text-sm">{recado.corpo}</p>

      {critico && (
        <Nota tom="seguranca">
          <strong>{t("Aviso de segurança.")}</strong>{" "}
          {t(
            "Ele só leva a telas deste sistema. Desconfie de qualquer recado que peça senha ou mande colar um comando: o caminho de correção está sempre em Configurações › Atualização do sistema.",
          )}
        </Nota>
      )}

      {acao && (
        <div className="flex flex-col items-start gap-1">
          {ehDestinoInterno(acao.destino) ? (
            <>
              <Button asChild variant={critico ? "primary" : "outline"}>
                <Link href={acao.url} onClick={fechar}>
                  {acao.rotulo}
                </Link>
              </Button>
              <span className="text-xs text-muted-foreground">
                {t("Abre {tela}, aqui mesmo.").replace("{tela}", () => t("Configurações › Atualização do sistema"))}
              </span>
            </>
          ) : (
            <>
              <Button asChild variant="outline">
                <a href={acao.url} target="_blank" rel="noopener noreferrer">
                  {acao.rotulo}
                  <ArrowSquareOut aria-hidden size={14} />
                </a>
              </Button>
              <span className="text-xs text-muted-foreground">
                {t("Abre {dominio} em outra aba.").replace("{dominio}", () => acao.destino)}
              </span>
            </>
          )}
        </div>
      )}

      {!Number.isNaN(expira.getTime()) && (
        <p className="text-xs text-muted-foreground">
          {t("Fica nesta lista até {data}.").replace("{data}", () => expira.toLocaleDateString(tag))}
        </p>
      )}

      <div className="flex flex-col items-start gap-2 border-t border-border pt-4 text-xs text-muted-foreground">
        {recado.tipo === "oportunidade" ? (
          semOportunidades ? (
            <>
              <p>
                <strong className="text-foreground">{t("Oportunidades desligadas.")}</strong>{" "}
                {t("Nenhuma oportunidade aparece mais. Este recado sai da lista quando você fechar.")}{" "}
                {semOportunidades.avisosLigados
                  ? t("Os avisos sobre o sistema continuam ligados.")
                  : t(
                      "Como os avisos sobre o sistema já estavam desligados, este sistema não busca mais o arquivo de recados.",
                    )}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  escrever(
                    () => acoes.chaves({ avisos: semOportunidades.avisosLigados, oportunidades: true }, "recado"),
                    () => {
                      setSemOportunidades(null);
                      anunciar(t("Desfeito. Oportunidades ligadas."));
                    },
                  )
                }
              >
                {t("Desfazer")}
              </Button>
            </>
          ) : (
            <>
              <p>{t("Este recado é uma oportunidade: conteúdo comercial de parceiro.")}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  escrever(
                    () => acoes.chaves({ avisos: chaves.avisos, oportunidades: false }, "recado"),
                    () => {
                      setSemOportunidades({ avisosLigados: chaves.avisos });
                      anunciar(t("Oportunidades desligadas."));
                    },
                  )
                }
              >
                {t("Não receber mais oportunidades")}
              </Button>
            </>
          )
        ) : (
          <>
            <p>{t("Este recado é sobre o sistema.")}</p>
            <Button asChild variant={controle} size="sm">
              <Link href={`${TELA_DOS_RECADOS}#${ANCORA_DOS_AVISOS}`} onClick={fechar}>
                {t("Escolher o que receber")}
              </Link>
            </Button>
          </>
        )}

        {dispensado ? (
          <p className="flex flex-wrap items-center gap-2">
            {t("Recado dispensado.")}
            <Button
              type="button"
              variant={controle}
              size="sm"
              onClick={() => escrever(() => acoes.marcas({ [recado.id]: "visto" }), () => setDispensado(false))}
            >
              {t("Desfazer")}
            </Button>
          </p>
        ) : (
          <>
            <p>{t("Dispensar tira este recado da lista. Não muda o que você recebe.")}</p>
            <Button
              type="button"
              variant={controle}
              size="sm"
              onClick={() =>
                escrever(
                  () => acoes.marcas({ [recado.id]: "dispensado" }),
                  () => {
                    setDispensado(true);
                    anunciar(t("Recado dispensado."));
                  },
                )
              }
            >
              {t("Dispensar")}
            </Button>
          </>
        )}
      </div>

      <Button type="button" variant="ghost" size="sm" className="self-end" onClick={fechar}>
        {t("Fechar")}
      </Button>
    </article>
  );
}

function Apresentacao({ painel, aoVerOsRecados }: { painel: PainelDosRecados; aoVerOsRecados: () => void }) {
  const t = useT();
  const chaves = chavesNaTela(painel.preferencias);
  const estado = estadoCurto(painel.preferencias, painel.marca_propria);
  const desligado = estado === "desligado" || estado === "travado";
  // Com marca própria só existem os avisos: a apresentação não fala de parceiro nem de segunda chave.
  const soAvisos = painel.marca_propria;
  const primeiro = chaves.oportunidades ? painel.recados.find((r) => r.tipo === "oportunidade") : undefined;
  const escolher = (
    <Button asChild variant="outline" size="sm">
      <Link href={TELA_DOS_RECADOS} onClick={fechar}>
        {t("Escolher o que receber")}
      </Link>
    </Button>
  );

  return (
    <>
      {URL_DO_VIDEO_DA_APRESENTACAO !== "" && (
        <>
          <a
            href={URL_DO_VIDEO_DA_APRESENTACAO}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t("Assistir no YouTube, em outra aba. Cerca de 1 minuto.")}
            className="flex aspect-video flex-col items-center justify-center gap-2 rounded-md border border-border bg-surface-elevated text-center hover:border-accent"
          >
            <Play aria-hidden size={32} className="text-accent" />
            <span className="text-sm font-medium">{t("Como funcionam os recados")}</span>
            <span className="text-xs text-muted-foreground">
              {t("≈ 1 min")} · {t("Abre no YouTube")}
            </span>
          </a>
          <p className="text-xs text-muted-foreground">
            {t(
              "Abre no YouTube, em outra aba. Nada toca sozinho: seu navegador só fala com o YouTube se você clicar.",
            )}
          </p>
          <p className="text-sm font-medium">{t("Prefere ler? É isto que o vídeo diz:")}</p>
        </>
      )}

      <ol className="flex flex-col gap-3 text-sm">
        <li>
          <strong>{t("Seu sistema busca. Ninguém envia.")}</strong>{" "}
          {t("Só quando você abre o sistema, ele baixa um arquivo de recados, igual para todo mundo.")}{" "}
          {t(
            "O normal é no máximo uma busca a cada 6 horas. Ele busca antes disso 1 hora depois de uma busca que falhou, quando o servidor reinicia e quando você desliga e religa os recados.",
          )}{" "}
          {t("Nada entra no seu servidor por iniciativa de outra pessoa.")}
        </li>
        <li>
          {soAvisos ? (
            <>
              <strong>{t("São avisos sobre o sistema.")}</strong>{" "}
              {t("Correções, falhas de segurança e versões novas.")}
            </>
          ) : (
            <>
              <strong>{t("São dois tipos, e um deles é comercial.")}</strong>{" "}
              {t(
                "Avisos sobre o sistema: correções, falhas de segurança e versões novas. Oportunidades: ofertas de parceiros, cursos e eventos. Se você deixar ligado, é lá que o conteúdo comercial aparece.",
              )}
            </>
          )}
        </li>
        <li>
          <strong>{t("Por este canal, nenhuma conversa, cliente ou cadastro seu é enviado.")}</strong>{" "}
          {t(
            "Seu sistema só baixa um arquivo de recados. O que o lugar onde o arquivo fica consegue ver está em Configurações › Recados, em Como funciona.",
          )}
        </li>
        <li>
          <strong>{t("Quem atende não vê, e você desliga.")}</strong>{" "}
          {soAvisos
            ? t("Só quem administra este sistema vê os recados. A chave fica em Configurações › Recados.")
            : t("Só quem administra este sistema vê os recados. São duas chaves, uma para cada tipo.")}
        </li>
      </ol>

      {desligado ? (
        <Nota tom="neutro">
          <strong className="text-foreground">{t("Recados desligados.")}</strong>{" "}
          {t("Este sistema não busca mais o arquivo de recados.")}
          <span className="mt-2 flex">{escolher}</span>
        </Nota>
      ) : !painel.estreia.busca_liberada ? (
        <Nota tom="neutro">
          <strong className="text-foreground">{t("Nada foi buscado ainda.")}</strong>{" "}
          {t(
            "Seu sistema só começa a buscar recados amanhã, ou antes, se você pedir para ver. Até lá, nada é buscado.",
          )}
          <span className="mt-2 flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={aoVerOsRecados}>
              {t("Ver os recados")}
            </Button>
            {escolher}
          </span>
        </Nota>
      ) : (
        <div className="flex flex-col items-start gap-2">
          {primeiro && (
            <p className="text-sm">
              <strong>{t("Já tem um primeiro recado.")}</strong>{" "}
              {t("É uma oportunidade: conteúdo comercial de parceiro.")}
            </p>
          )}
          <span className="flex flex-wrap gap-2">
            {primeiro ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => abrirRecados({ tipo: "recado", id: primeiro.id })}
              >
                {t("Ler o primeiro recado")}
              </Button>
            ) : (
              <Button type="button" variant="outline" size="sm" onClick={() => abrirRecados({ tipo: "lista" })}>
                {t("Ver os recados")}
              </Button>
            )}
            {escolher}
          </span>
        </div>
      )}
    </>
  );
}
