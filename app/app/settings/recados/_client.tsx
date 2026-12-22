"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { abrirRecados, useAcoesDosRecados, useRecados } from "@/components/recados/dados";
import { avisarFalhaDeEscrita } from "@/components/recados/FaixaDeRecado";
import { ANCORA_DOS_AVISOS, GavetaDeRecados } from "@/components/recados/GavetaDeRecados";
import {
  buscaFalhou,
  chavesNaTela,
  chavesTravadas,
  estadoCurto,
  type EstadoCurto,
  type TipoDeChave,
} from "@/components/recados/regras";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { ApiError } from "@/lib/api/types";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import type { PainelDosRecados } from "@/lib/recados/painel";
import { Lock } from "@/lib/ui/icons";

export function BotaoAbrirRecados() {
  const t = useT();
  const { data: painel } = useRecados();
  if (!painel || estadoCurto(painel.preferencias, painel.marca_propria) === "travado") return null;
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => abrirRecados({ tipo: "lista" })}>
      {t("Abrir recados")}
    </Button>
  );
}

function Fato({ nome, children }: { nome: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 border-t border-border py-3 first:border-t-0 sm:grid-cols-[160px_1fr] sm:gap-4">
      <dt className="text-xs font-medium text-muted-foreground">{nome}</dt>
      <dd className="break-words text-sm">{children}</dd>
    </div>
  );
}

function useUltimaBusca(painel: PainelDosRecados): string {
  const t = useT();
  const tag = tagDeIdioma(useIdioma());
  const estado = estadoCurto(painel.preferencias, painel.marca_propria);
  const { situacao, ultima_confirmacao, ultima_tentativa } = painel.estado;

  if (estado === "travado") return t("Desligada na configuração do servidor.");
  if (estado === "desligado" || situacao === "canal_inativo") {
    return painel.estreia.ja_buscou
      ? t("Desligada. Seu sistema não busca mais nada.")
      : t("Desligada. Seu sistema não chegou a buscar nada.");
  }
  if (situacao === "nunca_buscou") {
    return painel.estreia.busca_liberada
      ? t("Ainda não buscou.")
      : t("Ainda não buscou. Começa amanhã, ou antes, se você pedir para ver.");
  }
  if (situacao === "ainda_nao_buscou_desde_que_religou") return t("Ainda não buscou desde que você religou.");
  if (situacao === "sem_confirmacao") {
    return t("A última que deu certo foi há 3 dias. Nada é mostrado até a próxima busca dar certo.");
  }

  const falhou = buscaFalhou(situacao);
  const frase =
    situacao === "recusado"
      ? t("O arquivo foi recusado porque não pôde ser confirmado.")
      : situacao === "atualize"
        ? t("Esta versão não conseguiu ler o arquivo.")
        : falhou
          ? t("Falhou. Seu sistema tenta de novo mais tarde, quando você abrir o sistema.")
          : t("Deu certo.");
  // A hora do último pedido que saiu. Sem ela (a falha veio antes de qualquer
  // pedido: o banco não respondeu), a frase vai sozinha.
  const instante = new Date((situacao === "ok" ? ultima_confirmacao : ultima_tentativa) ?? "");
  if (Number.isNaN(instante.getTime())) return frase;
  const hora = instante.toLocaleTimeString(tag, { hour: "2-digit", minute: "2-digit" });
  const hoje = instante.toDateString() === new Date().toDateString();
  if (falhou && hoje) {
    return t("Falhou hoje, às {hora}. Seu sistema tenta de novo mais tarde, quando você abrir o sistema.").replace(
      "{hora}",
      () => hora,
    );
  }
  const quando = hoje
    ? t("Hoje, às {hora}.")
    : t("Em {data}, às {hora}.").replace("{data}", () => instante.toLocaleDateString(tag));
  return `${quando.replace("{hora}", () => hora)} ${frase}`;
}

function FrasesDoEstado({ estado, umaChaveSo }: { estado: EstadoCurto; umaChaveSo: boolean }) {
  const t = useT();
  if (estado === "travado") {
    return (
      <>
        <p className="flex items-start gap-2">
          <Lock aria-hidden size={16} className="mt-0.5 shrink-0" />
          <strong>{t("Desligado na configuração do servidor.")}</strong>
        </p>
        <p>
          {umaChaveSo
            ? t(
                "A chave foi desligada no arquivo de configuração do servidor, que vale acima desta tela. Este sistema não busca o arquivo de recados.",
              )
            : t(
                "As duas chaves foram desligadas no arquivo de configuração do servidor, que vale acima desta tela. Este sistema não busca o arquivo de recados.",
              )}
        </p>
        <p>{t("Correções e falhas de segurança não serão avisadas aqui.")}</p>
      </>
    );
  }
  if (estado === "ligado") {
    // Sem número aqui: o ritmo da busca, com as exceções, está em "Como funciona", logo abaixo.
    return <p>{t("Só quando você abre o sistema, ele baixa o arquivo de recados.")}</p>;
  }
  if (estado === "so_avisos") {
    return (
      <>
        <p>{t("Oportunidades desligadas. Nenhuma oportunidade aparece mais, nem as que já tinham chegado.")}</p>
        <p>
          <strong>
            {t("A busca continua: o arquivo é um só, e este sistema mostra dele apenas os avisos sobre o sistema.")}
          </strong>
        </p>
      </>
    );
  }
  if (estado === "so_oportunidades") {
    return (
      <>
        <p>
          {t("Avisos sobre o sistema desligados. Correções e falhas de segurança não serão avisadas aqui.")}
        </p>
        <p>{t("A busca continua: o arquivo é um só, e este sistema mostra dele apenas as oportunidades.")}</p>
      </>
    );
  }
  return (
    <>
      <p>
        {t("Recados desligados.")} <strong>{t("Este sistema não busca mais o arquivo de recados.")}</strong>
      </p>
      <p>
        <strong>{t("Correções e falhas de segurança não serão avisadas aqui.")}</strong>
      </p>
      <p>
        {t(
          "Vale também para tipos de recado que surgirem depois. Para voltar a receber, ligue uma das chaves acima. Nada religa sozinho, nem depois de uma atualização.",
        )}
      </p>
    </>
  );
}

export function RecadosClient({
  origem,
  gavetaPropria,
}: {
  /** O endereço de onde o arquivo é baixado, lido no servidor. */
  origem: string;
  gavetaPropria: boolean;
}) {
  const { data: painel, isError } = useRecados();
  const t = useT();

  return (
    <>
      {painel ? (
        <Painel painel={painel} origem={origem} />
      ) : (
        <p className="text-sm text-muted-foreground" role="status">
          {isError ? t("Não foi possível carregar os recados agora.") : t("Carregando…")}
        </p>
      )}
      {gavetaPropria && <GavetaDeRecados />}
    </>
  );
}

function Painel({ painel, origem }: { painel: PainelDosRecados; origem: string }) {
  const t = useT();
  const router = useRouter();
  const acoes = useAcoesDosRecados();
  const chaveDosAvisos = useRef<HTMLButtonElement | null>(null);
  const [gravando, setGravando] = useState(false);

  const chaves = chavesNaTela(painel.preferencias);
  const travadas = chavesTravadas(painel.preferencias);
  // Marca própria: oportunidade nenhuma aparece, então a chave dela não existe.
  const semOportunidades = painel.marca_propria;
  const estado = estadoCurto(painel.preferencias, semOportunidades);
  const travado = estado === "travado";
  // Sem a chave de oportunidades na tela, "só avisos" é o canal inteiro ligado:
  // a frase de "Oportunidades desligadas" falaria de algo que esta tela não tem.
  const estadoNaTela: EstadoCurto = semOportunidades && estado === "so_avisos" ? "ligado" : estado;
  const ultimaBusca = useUltimaBusca(painel);

  useEffect(() => {
    if (window.location.hash === `#${ANCORA_DOS_AVISOS}`) chaveDosAvisos.current?.focus();
  }, []);

  async function mudar(novas: Record<TipoDeChave, boolean>) {
    setGravando(true);
    try {
      await acoes.chaves(novas, "configuracoes");
      // O ícone e a faixa são decididos no servidor, no layout: sem isto o
      // cabeçalho seguiria mostrando o que valia antes da escolha.
      router.refresh();
    } catch (erro) {
      if (erro instanceof ApiError && erro.code === "recados_travado_pelo_servidor") {
        toast.warning(
          t("Esta chave está desligada na configuração do servidor, que vale acima desta tela."),
        );
      } else {
        avisarFalhaDeEscrita(erro);
      }
    } finally {
      setGravando(false);
    }
  }

  const linhas: { tipo: TipoDeChave; nome: string; descricao: string }[] = [
    { tipo: "avisos", nome: t("Sobre o sistema"), descricao: t("Correções, falhas de segurança e versões novas.") },
  ];
  if (!semOportunidades) {
    linhas.push({
      tipo: "oportunidades",
      nome: t("Oportunidades"),
      descricao: t("Ofertas de parceiros, cursos e eventos. É aqui que entra conteúdo comercial."),
    });
  }

  return (
    <>
      <Card className="p-6">
        <h2 className="text-sm font-semibold">{t("O que este sistema recebe")}</h2>
        {!semOportunidades && (
          <p className="mt-1 text-xs text-muted-foreground">
            {travado
              ? t("São dois tipos. Neste servidor, os dois estão desligados.")
              : t("São dois tipos, e você liga ou desliga cada um.")}
          </p>
        )}

        <div className="mt-4 divide-y divide-border border-y border-border">
          {linhas.map(({ tipo, nome, descricao }) => (
            <div key={tipo} className="flex items-center justify-between gap-4 py-3">
              <div className="min-w-0">
                <p id={`recados-${tipo}-nome`} className="text-sm font-medium">
                  {nome}
                </p>
                <p id={`recados-${tipo}-descricao`} className="text-xs text-muted-foreground">
                  {descricao}
                </p>
                {travadas[tipo] && !travado && (
                  <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                    <Lock aria-hidden size={12} />
                    {t("Desligado na configuração do servidor.")}
                  </p>
                )}
              </div>
              <Switch
                ref={tipo === "avisos" ? chaveDosAvisos : undefined}
                checked={chaves[tipo]}
                disabled={travadas[tipo] || gravando}
                onCheckedChange={(ligar) => void mudar({ ...chaves, [tipo]: ligar })}
                aria-labelledby={`recados-${tipo}-nome`}
                aria-describedby={`recados-${tipo}-descricao`}
              />
            </div>
          ))}
        </div>

        <div aria-live="polite" className="mt-4 space-y-2 text-xs text-muted-foreground">
          <FrasesDoEstado estado={estadoNaTela} umaChaveSo={semOportunidades} />
        </div>

        {!travado && estado !== "desligado" && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-4"
            disabled={gravando}
            onClick={() => void mudar({ avisos: false, oportunidades: false })}
          >
            {t("Desligar tudo")}
          </Button>
        )}
      </Card>

      <Card className="p-6">
        <h2 className="text-sm font-semibold">{t("Como funciona")}</h2>
        <dl className="mt-2">
          <Fato nome={t("O que este sistema faz")}>
            {t("Só quando você abre o sistema, ele baixa um arquivo de recados. É o mesmo arquivo para todo mundo.")}{" "}
            {/* A mesma frase da apresentação, na gaveta. */}
            {t(
              "O normal é no máximo uma busca a cada 6 horas. Ele busca antes disso 1 hora depois de uma busca que falhou, quando o servidor reinicia e quando você desliga e religa os recados.",
            )}
          </Fato>
          <Fato nome={t("Quando começa")}>
            {t(
              "A primeira busca só acontece 24 horas depois de o aviso de estreia aparecer, ou antes, se você pedir para ver os recados ou ligar uma chave nesta tela. Até lá, nada é buscado.",
            )}
          </Fato>
          <Fato nome={t("O que sai do seu servidor")}>
            {t(
              "Para baixar o arquivo, seu sistema se conecta ao GitHub, onde o arquivo fica. O GitHub vê o endereço do seu servidor e a hora do pedido — que é a hora em que você abriu o sistema. A equipe que publica os recados não recebe nem isso. O pedido não leva nome, conversa, cliente nem a versão do seu sistema.",
            )}
          </Fato>
          <Fato nome={t("Quem vê")}>
            {t("Só quem administra este sistema. Quem atende não vê os recados nem esta tela.")}
          </Fato>
          <Fato nome={t("De onde vem")}>
            {/* Texto, não link: é a prova para quem quer conferir, não um convite a sair da tela. */}
            <code className="break-all text-xs">{origem}</code>
            <span className="mt-1 block text-xs text-muted-foreground">
              {t("O arquivo é público: qualquer pessoa pode abrir e ler o mesmo arquivo.")}
            </span>
          </Fato>
          <Fato nome={t("Limites")}>
            {semOportunidades
              ? t(
                  "Este sistema mostra no máximo 10 avisos. No topo aparece uma faixa de recado por vez. A que não é de segurança sai sozinha 24 horas depois de aparecer. Todo recado tem data para sair, no máximo 90 dias depois de publicado.",
                )
              : t(
                  "Este sistema mostra no máximo 3 oportunidades e 10 avisos. No topo aparece uma faixa de recado por vez. A que não é de segurança sai sozinha 24 horas depois de aparecer, e oportunidade só ganha faixa 1 vez a cada 7 dias. Todo recado tem data para sair, no máximo 90 dias depois de publicado.",
                )}
          </Fato>
          <Fato nome={t("Se a busca parar")}>
            {t("Depois de 72 horas sem uma busca que deu certo, a lista se esvazia sozinha.")}
          </Fato>
          <Fato nome={t("Última busca")}>{ultimaBusca}</Fato>
          <Fato nome={t("Backup")}>
            {t("Se você restaurar um backup antigo, volta a valer o que estava escolhido naquele dia.")}
          </Fato>
          <Fato nome={t("O que não depende disto")}>
            {t("O aviso de versão nova, no rodapé do menu, é outra peça e continua como sempre foi.")}
          </Fato>
        </dl>
        <button
          type="button"
          onClick={() => abrirRecados({ tipo: "apresentacao" })}
          className="mt-2 inline-flex min-h-11 items-center text-xs text-accent underline underline-offset-4 lg:min-h-0"
        >
          {t("Rever a apresentação")}
        </button>
      </Card>
    </>
  );
}
