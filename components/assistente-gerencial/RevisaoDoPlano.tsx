"use client";
import { useLayoutEffect, useRef, useState } from "react";
import { ResumoDoCatalogo, destinoDoCatalogo } from "./ResumoDoCatalogo";
import { validarArquivo } from "@/lib/assistente-gerencial/catalogo/arquivo-da-inbox";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { ResumoImplantacao, DependenciasDaEmpresa, caminhoRecurso } from "./ResumoImplantacao";
import { ApiError } from "@/lib/api/types";
import { apiClient } from "@/lib/api/client";
import type { Plano, Passo, SaldoDoPedido } from "@/lib/assistente-gerencial/plano";

import { temProxima } from "@/lib/assistente-gerencial/jornada";

type Resultado = { data: Plano; meta?: { saldo?: SaldoDoPedido } };
export type Revisao = {
  saldo?: SaldoDoPedido;
  automatico?: boolean;
  plano: Plano;
  incerto?: boolean;
  alterados?: number[];
  encerrado?: boolean;
  erro?: string;
};

function Resumo({ p, fuso, conferido }: { p: Passo; conferido: boolean; fuso: string }) {
  const t = useT();
  const tagIdioma = useTagDeIdioma();
  if (p.tipo === "catalogo")
    return <ResumoDoCatalogo p={p.acao} fuso={fuso} conferido={conferido} />;
  if (p.tipo === "corrigir_vendedor")
    return (
      <>
        <strong>
          {t("Atribuir negócio sem vendedor")} · {p.prova.titulo}
        </strong>
        <p>
          {p.contato.nome} → {p.responsavel.nome}
        </p>
        <p>
          {t("Regra e execução conferidas")} · {p.prova.nomeRegra} ·{" "}
          {new Date(p.prova.em).toLocaleString(tagIdioma, { timeZone: fuso })}
        </p>
        <p>{t("Muda o vendedor deste negócio. A tarefa anterior continua pendente de revisão.")}</p>
      </>
    );
  if (p.tipo === "implantacao") return <ResumoImplantacao p={p} />;
  if (p.tipo === "nota_interna")
    return (
      <>
        <strong>
          {t("Nota interna na conversa")} · {p.contato.nome}
        </strong>
        <p className="break-words whitespace-pre-wrap">{p.texto}</p>
      </>
    );
  if (p.tipo === "setor_da_conversa")
    return (
      <>
        <strong>
          {t("Encaminhar ao setor")} · {p.contato.nome}
        </strong>
        <p>
          {p.setorAnterior ?? t("Sem setor")} → {p.nomeSetor}
        </p>
        <p>{t("O setor pode redistribuir o atendimento.")}</p>
      </>
    );
  if (p.tipo === "reservar")
    return (
      <>
        <strong>
          {t("Reservar horário")} · {p.contato.nome}
        </strong>
        <p>
          {p.titulo} · {p.responsavel}
        </p>
        <p>
          {new Date(p.inicio).toLocaleString(tagIdioma, {
            timeZone: p.fuso,
            timeZoneName: "short",
          })}{" "}
          →{" "}
          {new Date(p.fim).toLocaleTimeString(tagIdioma, {
            timeZone: p.fuso,
            hour: "2-digit",
            minute: "2-digit",
          })}
        </p>
        <p>
          {p.situacao === "pending"
            ? t("Aguardará confirmação")
            : t("Reserva confirmada ao salvar")}
        </p>
      </>
    );
  if (p.tipo === "regra")
    return (
      <>
        <strong>
          {p.ativa
            ? p.tarefa_da_etapa || p.tarefa_da_entrada
              ? t("Ativar regra")
              : t("Reativar regra")
            : t("Pausar regra")}{" "}
          · {p.nome}
        </strong>
        {p.tarefa_da_entrada ? (
          <>
            <p>
              {t("Somente negócios novos da entrada")} · {p.tarefa_da_entrada.entrada.nome} →{" "}
              {p.tarefa_da_entrada.funil.name}
            </p>
            {p.entrada && (
              <p>
                {t("Etiqueta exigida no contato")} · {p.entrada}
              </p>
            )}
            <p>
              {t("Tarefa")} · {p.tarefa_da_entrada.titulo} · {t("Prazo em dias")}{" "}
              {p.tarefa_da_entrada.vence_em_dias}
            </p>
            <p>
              {p.tarefa_da_entrada.responsavel
                ? t("Responsável") + " · " + p.tarefa_da_entrada.responsavel.nome
                : t("Para o vendedor do negócio. Sem vendedor, a tarefa não é criada.")}
            </p>
            {!p.tarefa_da_entrada.entrada.ativa && (
              <p>{t("A entrada está pausada. Ativar a regra não ativa a entrada.")}</p>
            )}
          </>
        ) : p.tarefa_da_etapa ? (
          <>
            <p>
              {t("Mudança de etapa")} · {p.tarefa_da_etapa.funil.name} →{" "}
              {p.tarefa_da_etapa.etapa.name}
            </p>
            {p.entrada && (
              <p>
                {t("Etiqueta exigida no contato")} · {p.entrada}
              </p>
            )}
            <p>
              {t("Tarefa para o responsável do negócio")} · {p.tarefa_da_etapa.titulo} ·{" "}
              {t("Prazo em dias")} {p.tarefa_da_etapa.vence_em_dias}
            </p>
            <p>{t("Sem vendedor responsável, a regra não cria a tarefa.")}</p>
          </>
        ) : (
          <p>
            {t("Negócio novo")} → {t("Etiqueta exigida no contato")} · {p.entrada} →{" "}
            {t("Adicionar etiqueta")} · {p.saida}
          </p>
        )}
        <p>
          {p.ativa
            ? t("A regra volta a valer para a empresa. Confira eventos pendentes antes de ativar.")
            : t("A pausa impede novos disparos para toda a empresa.")}
        </p>
      </>
    );
  if (p.tipo === "negocio")
    return (
      <>
        <strong>
          {p.existente ? t("Usar negócio aberto") : t("Criar negócio para mim")} · {p.contato.nome}
        </strong>
        <p>
          {p.titulo} · {p.funil.nome} → {p.etapa.nome}
        </p>
      </>
    );
  return (
    <>
      <strong>
        {p.responsavel
          ? t("Tarefa para a equipe") + " · " + p.responsavel.nome
          : t("Criar ou conferir tarefa para mim")}{" "}
        · {p.contato.nome}
      </strong>
      <p>
        {p.reposicao && (
          <span className="block">
            {t("Repor apenas a tarefa perdida")} · {p.reposicao.titulo} · {p.reposicao.nomeRegra} ·{" "}
            {new Date(p.reposicao.em).toLocaleString(tagIdioma, { timeZone: fuso })}
          </span>
        )}
        {p.titulo} ·{" "}
        {new Date(p.prazo).toLocaleString(tagIdioma, { timeZone: fuso, timeZoneName: "short" })}
        {p.negocio !== null && (
          <>
            {" "}
            · {t("Negócio do passo")} {p.negocio + 1}
          </>
        )}
      </p>
    </>
  );
}

export function RevisaoDoPlano({
  revisao,
  relacionadas = [],
  ativa,
  contexto,
  atualizar,
}: {
  revisao: Revisao;
  relacionadas?: Revisao[];
  ativa: boolean;
  contexto: string;
  atualizar: (r: Revisao) => void;
}) {
  const t = useT();
  const tagIdioma = useTagDeIdioma();
  const { plano, incerto, encerrado, erro } = revisao;
  const { passos, conferidos, publico, vence, fuso } = plano.dados;
  const [ocupado, ocupar] = useState(false);
  const [automatico, permitir] = useState(true);
  const jornada = plano.dados.jornada;
  const [parando, pausar] = useState(false);
  const continuidade = useRef(false);
  const envio = useRef(false);
  // Fechar a janela, navegar ou trocar de modo retira a confirmação dos passos seguintes.
  useLayoutEffect(
    () => () => {
      continuidade.current = false;
    },
    [ativa, contexto, encerrado],
  );
  const proximo = passos[conferidos.length];
  const seletor = useRef<HTMLInputElement>(null);
  const anexando =
    !incerto &&
    proximo?.tipo === "catalogo" &&
    proximo.acao.tipo === "apoio_inbox" &&
    proximo.acao.efeito.acao === "arquivo_inbox";
  const ids = plano.dados.revisoes_do_pedido;
  const conjunto =
    ids &&
    !encerrado &&
    !incerto &&
    !conferidos.length &&
    plano.dados.catalogo &&
    !jornada &&
    relacionadas.length + 1 === ids.length &&
    relacionadas.every(
      (r) =>
        !r.encerrado &&
        !r.incerto &&
        !r.plano.dados.conferidos.length &&
        r.plano.dados.catalogo &&
        !r.plano.dados.jornada,
    )
      ? relacionadas.map((r) => r.plano)
      : undefined;
  const cabe =
    conjunto &&
    new TextEncoder().encode(JSON.stringify({ plano, acao: "confirmar", outras: conjunto }))
      .length <= 60000;
  const corpoDaConfirmacao = (atual: Plano) => ({
    plano: atual,
    acao: "confirmar",
    ...(cabe && !atual.dados.conferidos.length && { outras: conjunto }),
  });
  async function anexar(plano: Plano, arquivo: File) {
    const corpo = new FormData();
    corpo.append("pedido", JSON.stringify(corpoDaConfirmacao(plano)));
    corpo.append("arquivo", arquivo);
    const res = await fetch("/api/v1/assistente-gerencial/plano", {
      method: "POST",
      body: corpo,
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok)
      throw Error(t("Não consegui confirmar o resultado. Confira os registros antes de repetir."));
    return (await res.json()) as Resultado;
  }
  async function confirmar(todos: boolean) {
    if (!ativa || encerrado || envio.current || !proximo) return;
    envio.current = true;
    const arquivo = anexando ? seletor.current?.files?.[0] : undefined;
    if (anexando && (!arquivo || !(await validarArquivo(arquivo).catch(() => false)))) {
      envio.current = false;
      atualizar({ plano, erro: t("Escolha um PDF, PNG ou JPEG de até 10 MB.") });
      return;
    }
    continuidade.current = todos;
    ocupar(true);
    pausar(false);
    const aviso = t(
      "Este passo pode ter sido gravado. Confira os registros antes de fazer outro pedido.",
    );
    let atual = plano;
    try {
      do {
        atualizar({ plano: atual, incerto: true });
        const { data, meta } = arquivo
          ? await anexar(atual, arquivo)
          : await apiClient.post<Resultado>(
              "/api/v1/assistente-gerencial/plano",
              incerto ? { plano: atual, acao: "conferir" } : corpoDaConfirmacao(atual),
              { timeoutMs: 60000 },
            );
        if (
          data.dados.id !== atual.dados.id ||
          data.dados.conferidos.length !== atual.dados.conferidos.length + 1
        )
          throw Error(aviso);
        atual = data;
        if (
          atual.dados.conferidos.at(-1)?.avisos?.length ||
          atual.dados.conferidos.at(-1)?.previa?.bloqueada
        )
          continuidade.current = false;
        atualizar({
          plano: atual,
          saldo: meta?.saldo,
          ...(jornada ? { automatico: automatico && (!todos || continuidade.current) } : {}),
        });
      } while (continuidade.current && atual.dados.conferidos.length < passos.length);
    } catch (e) {
      const resposta = e instanceof ApiError && !e.semEnvelope ? e : null;
      const encerrado = !!resposta && [401, 403, 404, 409, 422].includes(resposta.status);
      atualizar({
        plano: atual,
        encerrado,
        incerto: !encerrado,
        erro:
          incerto && encerrado && resposta.status !== 409
            ? [resposta.message, aviso].join(" ")
            : (resposta?.message ?? aviso),
      });
    } finally {
      envio.current = false;
      continuidade.current = false;
      ocupar(false);
    }
  }
  async function encerrar() {
    if (!ativa || envio.current || encerrado) return;
    if (!jornada && passos.length === 1 && !plano.dados.catalogo) {
      atualizar({ ...revisao, encerrado: true });
      return;
    }
    envio.current = true;
    ocupar(true);
    continuidade.current = false;
    try {
      if (conferidos.length || incerto) {
        await apiClient.post(
          "/api/v1/assistente-gerencial/revisoes",
          { id: plano.dados.id, acao: "encerrar" },
          {
            headers: {
              "X-Assistente-Empresa": plano.dados.org,
              "X-Assistente-Pessoa": plano.dados.usuario,
            },
          },
        );
      } else {
        await apiClient.post("/api/v1/assistente-gerencial/plano", { plano, acao: "encerrar" });
      }
      atualizar({ ...revisao, encerrado: true, erro: undefined });
    } catch (e) {
      atualizar({
        ...revisao,
        erro: e instanceof Error ? e.message : t("Não foi possível consultar as revisões salvas."),
      });
    } finally {
      envio.current = false;
      ocupar(false);
    }
  }
  const classe = "h-auto min-h-11 max-w-full py-2 whitespace-normal";
  return (
    <section
      data-revisao={plano.dados.id}
      aria-label={t("Plano do assistente")}
      className="mt-2 min-w-0 rounded-xl border border-border p-2 text-sm break-words"
    >
      {plano.dados.revisoes_do_pedido && (
        <p className="font-medium">
          {t("Revisão deste pedido")} · {plano.dados.revisoes_do_pedido.indexOf(plano.dados.id) + 1}
          /{plano.dados.revisoes_do_pedido.length}
        </p>
      )}
      {jornada && (
        <div className="mb-2 space-y-2 border-b border-border pb-2">
          <p className="font-medium">{jornada.objetivo}</p>
          {jornada.ajuste && (
            <p role="status">
              <strong>{t("Pré-requisito incluído")}</strong> · {jornada.ajuste}
            </p>
          )}
          <ol className="space-y-1">
            {jornada.partes.map((parte, i) => {
              const atual = i === jornada.indice;
              const feita = i < jornada.indice || (atual && !proximo);
              return (
                <li
                  key={i}
                  aria-current={atual && proximo ? "step" : undefined}
                  className={atual ? "font-medium" : "text-text-muted"}
                >
                  {i + 1}. {parte.resultado} ·{" "}
                  {feita
                    ? t("Revisão conferida")
                    : atual && !encerrado
                      ? t("Em revisão")
                      : t("Pendente")}
                  {parte.filtro && !atual && (
                    <div className="break-words">
                      {t("Etiqueta do contato")} · {parte.filtro.etiqueta}
                      {parte.filtro.dia_do_cadastro && (
                        <>
                          {" "}
                          · {t("Dia do cadastro")} · {parte.filtro.dia_do_cadastro}
                        </>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
          {proximo && !encerrado && temProxima(jornada) && (
            <label className="flex min-h-11 items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={automatico}
                disabled={!ativa || ocupado}
                onChange={(e) => permitir(e.target.checked)}
              />
              {t("Após conferir, pedir à IA a próxima parte. Cada parte exige nova confirmação.")}
            </label>
          )}
        </div>
      )}
      <p className="font-medium">
        {jornada ? t("Passos desta parte") : t("Passos conferidos")} · {conferidos.length}/
        {passos.length}
      </p>
      {conjunto && (
        <p className="mt-1 text-xs text-text-muted">
          {cabe
            ? t(
                "Ao confirmar, as outras revisões ficam salvas por sete dias. Cada revisão exige sua confirmação.",
              )
            : t("O pedido é grande. Cada revisão será salva separadamente quando você a iniciar.")}
        </p>
      )}
      {!conjunto && (jornada || passos.length > 1) && !encerrado && proximo && (
        <p className="mt-1 text-xs text-text-muted">
          {t(
            "Ao confirmar o primeiro passo, você pode continuar em Revisões salvas por sete dias.",
          )}
        </p>
      )}
      {!!revisao.alterados?.length && (
        <p role="status">
          {t("Confira os passos atualizados antes de continuar.")} {revisao.alterados.join(", ")}
        </p>
      )}
      {publico?.por === "etiqueta" && (
        <p>
          {t("Etiqueta do contato")} · {publico.etiqueta}
          {publico.dia_do_cadastro && (
            <>
              {" "}
              · {t("Dia do cadastro")} · {publico.dia_do_cadastro} ({fuso})
            </>
          )}
        </p>
      )}
      {proximo?.tipo === "regra" && proximo.ativa && (
        <p>{t("A pausa impede novos disparos. Ela, por si só, não explica falhas anteriores.")}</p>
      )}
      {plano.dados.dependencias &&
        passos.some((p) => p.tipo === "implantacao" && p.conteudo.recurso !== "funil") && (
          <DependenciasDaEmpresa estado={plano.dados.dependencias} />
        )}
      <ol className="divide-y divide-border">
        {passos.map((p, i) => (
          <li className="py-2" key={i}>
            {i + 1}. <Resumo p={p} fuso={fuso} conferido={!!conferidos[i]} />
            {conferidos[i]?.avisos?.map((aviso, j) => (
              <p key={j}>{aviso}</p>
            ))}
            {conferidos[i]?.retomada && (
              <p>
                {conferidos[i].retomada.avancou ? (
                  t("Retomada conferida. O acompanhamento já mudou. Consulte o histórico.")
                ) : (
                  <>
                    {t("Retomada conferida. Próxima avaliação")} ·{" "}
                    {new Date(conferidos[i].retomada.proxima).toLocaleString(tagIdioma)}
                  </>
                )}
              </p>
            )}
            {conferidos[i]?.previa && (
              <div>
                <strong>
                  {conferidos[i].previa.bloqueada
                    ? t("Prévia bloqueada")
                    : t("Resposta do agente no teste")}
                </strong>
                <p className="whitespace-pre-wrap">
                  {conferidos[i].previa.texto ?? t("O agente não produziu texto.")}
                </p>
              </div>
            )}
            {conferidos[i]?.arquivo && (
              <p className="break-all">
                {t("Referência privada")} · {conferidos[i].arquivo}
              </p>
            )}
            {conferidos[i] && (
              <Link
                className="underline"
                prefetch={false}
                href={
                  p.tipo === "catalogo"
                    ? destinoDoCatalogo(p.acao, conferidos[i].id)
                    : p.tipo === "corrigir_vendedor"
                      ? "/app/pipelines/" + p.prova.funil
                      : p.tipo === "reservar"
                        ? "/app/agenda"
                        : p.tipo === "nota_interna" || p.tipo === "setor_da_conversa"
                          ? "/app/inbox?id=" + p.id
                          : p.tipo === "tarefa" && p.responsavel
                            ? "/app/tasks?assigned_to=" + p.responsavel.id
                            : p.tipo === "implantacao"
                              ? caminhoRecurso(p)
                              : p.tipo === "regra"
                                ? "/app/webhooks/automacoes/" + p.id
                                : p.tipo === "negocio"
                                  ? "/app/pipelines/" + p.funil.id
                                  : "/app/tasks?assigned_to=me"
                }
              >
                {p.tipo === "catalogo"
                  ? t("Abrir registro")
                  : p.tipo === "corrigir_vendedor"
                    ? t("Abrir funil")
                    : p.tipo === "reservar"
                      ? t("Abrir Agenda")
                      : p.tipo === "nota_interna" || p.tipo === "setor_da_conversa"
                        ? t("Abrir conversa")
                        : p.tipo === "tarefa" && p.responsavel
                          ? t("Abrir tarefas")
                          : p.tipo === "implantacao"
                            ? t("Abrir configuração")
                            : p.tipo === "regra"
                              ? p.ativa
                                ? t("Regra ativa")
                                : t("Regra pausada")
                              : p.tipo === "negocio"
                                ? t("Abrir funil")
                                : t("Ver minhas tarefas")}{" "}
                · {conferidos[i].id.slice(0, 8)}
              </Link>
            )}
          </li>
        ))}
      </ol>
      {revisao.saldo === "rever" && (
        <p role="alert">
          {t(
            "Há um resultado que precisa de atenção. Confira os registros antes de prosseguir. Não repita os passos já gravados.",
          )}
        </p>
      )}
      {revisao.saldo === "conferido" && (
        <p role="status">{t("Conferi os resultados de todos os passos propostos.")}</p>
      )}
      {revisao.saldo === "pendente" && (
        <p role="status">
          {t("Ainda há outra revisão deste pedido. Confira o que falta antes de confirmar.")}
        </p>
      )}
      {erro && <p role="alert">{erro}</p>}
      {!proximo ? (
        passos[0]?.tipo === "corrigir_vendedor" ? (
          <p>
            {t(
              "Confira a regra após uma nova entrada na etapa. A troca de vendedor não repete o evento anterior.",
            )}
          </p>
        ) : passos[0]?.tipo === "regra" && passos[0].ativa ? (
          <p>{t("Confira o resultado do próximo evento no histórico da regra.")}</p>
        ) : null
      ) : encerrado ? (
        <p>{t("Revisão encerrada. Os efeitos anteriores permanecem.")}</p>
      ) : ocupado ? (
        <Button
          size="sm"
          className={classe}
          disabled={parando}
          onClick={() => {
            continuidade.current = false;
            pausar(true);
          }}
        >
          {parando ? t("Aguardando o passo atual") : t("Parar após este passo")}
        </Button>
      ) : (
        <>
          <p>
            {t("Revisão válida até")} {new Date(vence).toLocaleTimeString(tagIdioma)}.
          </p>
          {anexando && ativa && (
            <label>
              {t("Escolha um PDF, PNG ou JPEG de até 10 MB.")}
              <input
                className="block max-w-full"
                ref={seletor}
                type="file"
                accept="application/pdf,image/png,image/jpeg"
              />
            </label>
          )}
          {incerto && <p>{t("Resultado pendente. A consulta não repete a operação.")}</p>}
          {ativa ? (
            <div className="mt-1 flex flex-wrap gap-1">
              <Button
                size="sm"
                className={classe}
                onClick={() => void confirmar(!incerto && !plano.dados.catalogo)}
              >
                {incerto
                  ? t("Conferir sem repetir")
                  : proximo.tipo === "catalogo"
                    ? anexando
                      ? t("Guardar arquivo sem enviar")
                      : proximo.acao.tipo === "versao_do_agente"
                        ? proximo.acao.pedido.acao === "publicar_agente"
                          ? t("Confirmar publicação")
                          : t("Restaurar e publicar")
                        : proximo.acao.tipo === "publicacao"
                          ? t("Confirmar publicação")
                          : proximo.acao.tipo === "vinculo_da_regra"
                            ? t("Confirmar vínculo")
                            : proximo.acao.tipo === "etiqueta_da_regra"
                              ? t("Confirmar troca de etiqueta")
                              : proximo.acao.tipo === "retomada"
                                ? t("Confirmar retomada")
                                : proximo.acao.tipo === "agente"
                                  ? proximo.acao.operacao.tipo === "teste"
                                    ? t("Testar rascunho")
                                    : t("Salvar instrução no rascunho")
                                  : proximo.acao.tipo === "regra"
                                    ? t("Confirmar ativação")
                                    : t("Confirmar este passo")
                    : proximo.tipo === "corrigir_vendedor"
                      ? t("Confirmar vendedor")
                      : proximo.tipo === "tarefa" && proximo.reposicao
                        ? t("Confirmar reposição")
                        : proximo.tipo === "regra"
                          ? proximo.ativa
                            ? proximo.tarefa_da_etapa || proximo.tarefa_da_entrada
                              ? t("Confirmar ativação")
                              : t("Confirmar reativação")
                            : t("Confirmar pausa")
                          : conferidos.length
                            ? t("Confirmar restantes")
                            : jornada
                              ? t("Confirmar esta parte")
                              : t("Confirmar plano")}
              </Button>
              {!incerto && !plano.dados.catalogo && passos.length - conferidos.length > 1 && (
                <Button
                  className={classe}
                  variant="secondary"
                  size="sm"
                  onClick={() => void confirmar(false)}
                >
                  {t("Confirmar só este passo")}
                </Button>
              )}
              <Button size="sm" className={classe} variant="ghost" onClick={() => void encerrar()}>
                {t("Encerrar revisão")}
              </Button>
            </div>
          ) : (
            <p>{t("A revisão está temporariamente indisponível.")}</p>
          )}
        </>
      )}
    </section>
  );
}
