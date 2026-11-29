"use client";
import { orgDaAba } from "@/lib/auth/org-da-aba";
import { RevisarCadastro } from "./RevisarCadastro";
import type { PropostaComercial } from "@/lib/assistente-gerencial/propostas-comerciais";
import { useT } from "@/hooks/i18n/useT";
import { useActiveOrg, useUser } from "@/hooks/auth/AuthProvider";
import { destinosDaInterface } from "@/lib/navigation/interface";
import { useTasks } from "@/hooks/tasks/useTasks";
import { FormularioDeTarefa } from "@/app/app/tasks/_components/FormularioDeTarefa";
import type { Tarefa } from "@/lib/tarefas/tipos";
import type { TarefaProposta } from "@/lib/assistente-gerencial/tarefa-proposta";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent,
} from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  projetarMapa,
  mapaParaIaSchema,
  type MapaParaIa,
} from "@/lib/assistente-gerencial/mapa/projecao";
import { useMapaSessaoOpcional } from "./mapa/MapaContexto";
import { CaretDown, CaretUp, Robot } from "@/lib/ui/icons";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { AssistenteComposer, useEscolhaDoAssistente } from "./AssistenteComposer";
import { AssistenteEstado } from "./AssistenteEstado";
import { useAssistenteHistorico, type MensagemGerencial } from "./AssistenteHistorico";
import { DefinirResponsavelDaAgenda } from "./DefinirResponsavelDaAgenda";
import { AssistenteMensagem } from "./AssistenteMensagem";
import {
  AssistenteCanvasOverlay,
  classeHistoricoCanvas,
  larguraConversaAssistente,
} from "./AssistenteCanvasOverlay";
import { AssistenteJanelaCabecalho } from "./AssistenteJanelaVisual";

function LinksSeguros({ acoes }: { acoes: MensagemGerencial["acoes"] }) {
  const { setMensagens } = useAssistenteHistorico();
  const seguras = (acoes ?? []).filter((acao) => acao.href.startsWith("/app/"));
  if (seguras.length === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {seguras.map((acao) =>
        acao.organizacao_da_proposta &&
        acao.href.startsWith("/app/settings/tenant/agenda#tipo-") ? (
          <DefinirResponsavelDaAgenda
            key={acao.href}
            tipoId={acao.href.split("#tipo-")[1]!}
            nome={acao.rotulo}
            orgId={acao.organizacao_da_proposta}
            aoConcluir={(relato) => setMensagens((historico) => [
              ...historico.map((m) => m.acoes?.some((a) => a.href === acao.href)
                ? { ...m, acoes: m.acoes.filter((a) => a.href !== acao.href) }
                : m),
              { role: "assistant", content: relato },
            ])}
          />
        ) : (
          <Link
            key={`${acao.href}:${acao.rotulo}`}
            href={acao.href}
            className="rounded-md border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-text hover:bg-surface-elevated"
          >
            {acao.rotulo}
          </Link>
        ),
      )}
    </div>
  );
}

export function AssistenteChat({
  compacto = false,
  sobreMapa = false,
  ocultarMensagens = false,
  onIniciarArraste,
  onExpandir,
  onFechar,
}: {
  compacto?: boolean;
  sobreMapa?: boolean;
  ocultarMensagens?: boolean;
  onIniciarArraste?: (event: PointerEvent<HTMLDivElement>) => void;
  onExpandir?: () => void;
  onFechar?: () => void;
}) {
  const t = useT();
  const org = useActiveOrg();
  const usuario = useUser();
  const { recarregar: atualizarTarefas } = useTasks({}, { enabled: false });
  const [cadastro, setCadastro] = useState<{ orgId: string; proposta: PropostaComercial } | null>(null);
  const [proposta, setProposta] = useState<{ orgId: string; tarefa: TarefaProposta } | null>(null);
  const {
    historicoPronto,
    mensagens,
    setMensagens,
    rascunho,
    setRascunho,
    enviando,
    setEnviando,
    erro,
    setErro,
  } = useAssistenteHistorico();
  const rolagemMensagens = useRef<HTMLDivElement>(null);
  const envioEmCurso = useRef(false);
  const escolha = useEscolhaDoAssistente({ compartilhada: true });
  const pathname = usePathname();
  const noStudio = pathname.startsWith("/app/assistente/");
  const paginaAtual = useRef(pathname);
  useLayoutEffect(() => {
    paginaAtual.current = pathname;
  }, [pathname]);
  const mapa = useMapaSessaoOpcional();
  const [historicoAberto, setHistoricoAberto] = useState(true);
  const [edicoesAplicadas, setEdicoesAplicadas] = useState(0);

  async function perguntar() {
    const conversaSelecionada = () => pathname === "/app/inbox"
      ? new URLSearchParams(window.location.search).get("id") || undefined
      : undefined;
    const casoSelecionado = () => pathname === "/app/ai/cases"
      ? document.querySelector<HTMLElement>("[data-caso-selecionado]")?.dataset.casoSelecionado
      : undefined;
    const casoId = casoSelecionado();
    const conversaId = conversaSelecionada();
    const pergunta = rascunho.trim();
    if (!historicoPronto || !pergunta || envioEmCurso.current || enviando || !escolha.escolha)
      return;
    // Preparar o mapa antes de marcar a conversa como ocupada: um grafo local
    // ilegível não pode deixar o composer bloqueado sem requisição em andamento.
    const revisaoBase = mapa?.revisaoGrafo.current ?? 0;
    let candidato: ReturnType<typeof projetarMapa> | undefined;
    try {
      candidato =
        mapa && pathname.startsWith("/app/assistente/")
          ? projetarMapa({ nodes: mapa.nodes, edges: mapa.edges })
          : undefined;
    } catch {
      setErro(
        t("Não foi possível ler o mapa atual. Revise os tópicos antes de pedir uma edição à IA."),
      );
      return;
    }
    const base = candidato && mapaParaIaSchema.safeParse(candidato).success ? candidato : undefined;
    envioEmCurso.current = true;
    const proximas = [...mensagens, { role: "user" as const, content: pergunta }];
    setMensagens(proximas);
    setRascunho("");
    setErro(null);
    setEnviando(true);
    // Somente a página do Assistente compartilha o mapa; popup em outras rotas é chat normal.
    if (candidato && !base) {
      setErro(
        t(
          "Mapa fora dos limites de edição pela IA (60 tópicos, 120 conexões). A conversa continua funcionando sem alterar o mapa.",
        ),
      );
    }
    try {
      const json = await apiClient.post<{
        data: {
          resposta: string;
          tarefa?: TarefaProposta;
          cadastro?: PropostaComercial;
          organizacao_da_proposta?: string;
          edicao?: { grafo: MapaParaIa; descricao: string } | null;
          acoes?: MensagemGerencial["acoes"];
        };
      }>(
        "/api/v1/assistente-gerencial/conversa",
        {
          mensagens: proximas.slice(-12).map(({ role, content }) => ({ role, content })),
          escolha: escolha.escolha,
          contexto: {
            pathname,
            conversa_id: conversaId,
            caso_id: casoId,
            destinos: destinosDaInterface(
              org?.interface_settings,
              false,
              org?.role ?? null,
              org?.modulos_ligados ?? [],
              org?.capacidades_ligadas ?? [],
            ).map((d) => d.href),
          },
          ...(base ? { mapa: base } : {}),
        },
        { timeoutMs: 120_000 },
      );
      if (orgDaAba()?.orgId !== org?.orgId || paginaAtual.current !== pathname || conversaSelecionada() !== conversaId || casoSelecionado() !== casoId) return;
      if (json.data.cadastro && org && json.data.organizacao_da_proposta === org.orgId)
        setCadastro({ orgId: org.orgId, proposta: json.data.cadastro });
      if (json.data.tarefa && org && json.data.organizacao_da_proposta === org.orgId)
        setProposta({ orgId: org.orgId, tarefa: json.data.tarefa });
      if (json.data.edicao) {
        if (!base || !mapa?.aplicarEdicaoIa(base, json.data.edicao.grafo, revisaoBase)) {
          setErro(
            t(
              "O mapa mudou enquanto a IA respondia. A proposta não foi aplicada. Envie novamente para usar o mapa atualizado.",
            ),
          );
          return;
        }
        setEdicoesAplicadas((atual) => atual + 1);
        setHistoricoAberto(false);
      }
      setMensagens((atual) => [
        ...atual,
        {
          role: "assistant",
          content: json.data.resposta,
          ...(json.data.acoes?.length ? { acoes: json.data.acoes } : {}),
        },
      ]);
    } catch (e) {
      const mensagem = e instanceof Error ? e.message : t("A consulta falhou.");
      setErro(
        e instanceof ApiError && e.requestId
          ? t("{mensagem} (referência: {referencia})")
              .replace("{mensagem}", mensagem)
              .replace("{referencia}", e.requestId.slice(0, 8))
          : mensagem,
      );
    } finally {
      envioEmCurso.current = false;
      setEnviando(false);
    }
  }

  // Rolar somente a lista: scrollIntoView deslocava também a página/canvas.
  useEffect(() => {
    const lista = rolagemMensagens.current;
    if (lista) lista.scrollTop = lista.scrollHeight;
  }, [mensagens.length, enviando, erro, ocultarMensagens]);

  function enviar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void perguntar();
  }

  const mostrarHistorico = mensagens.length > 0 || enviando || Boolean(erro);
  return (
    <section
      className={`${sobreMapa ? "pointer-events-none absolute inset-0 z-20" : "relative flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden"} ${compacto ? "bg-surface-elevated" : sobreMapa ? "bg-transparent" : "bg-background"}`}
      style={
        compacto || sobreMapa
          ? undefined
          : {
              backgroundImage:
                "radial-gradient(circle, var(--color-border) 0.75px, transparent 0.85px)",
              backgroundSize: "20px 20px",
            }
      }
      aria-label={t(
        compacto && !noStudio ? "Conversa com o Assistente do CRM" : "Conversa com o Studio visual",
      )}
    >
      {cadastro && cadastro.orgId === org?.orgId && (
        <RevisarCadastro proposta={cadastro.proposta} orgId={cadastro.orgId} fechar={() => setCadastro(null)}
          relatar={(content, href) => {
            if (orgDaAba()?.orgId === cadastro.orgId) setMensagens(atuais => [...atuais, { role: "assistant", content,
              acoes: [{ rotulo: t("Abrir"), href }] }]);
          }} />
      )}
      {proposta && proposta.orgId === org?.orgId && (
        <FormularioDeTarefa
          aberto
          sugestao={proposta.tarefa}
          leadId={proposta.tarefa.vinculo?.lead_id}
          contactId={proposta.tarefa.vinculo?.contact_id}
          demandaId={proposta.tarefa.vinculo?.demanda_id}
          responsavelPadrao={proposta.tarefa.para_mim ? usuario.id : undefined}
          aoMudarAbertura={(aberto) => {
            if (!aberto) setProposta(null);
          }}
          aoSalvar={async (entrada) => {
            const criada = await apiClient.post<{ data: { task: Tarefa } }>("/api/v1/tasks", entrada);
            const id = criada.data.task.id;
            const releitura = await apiClient.get<{ data: { tasks: Tarefa[] } }>(
              `/api/v1/tasks?id=${encodeURIComponent(id)}`,
            ).catch(() => null);
            const salva = releitura?.data.tasks.find(tarefa => tarefa.id === id && tarefa.organization_id === proposta.orgId);
            const conferida = salva && salva.title === entrada.title &&
              salva.lead_id === (entrada.lead_id ?? null) && salva.contact_id === (entrada.contact_id ?? null) &&
              salva.demanda_id === (entrada.demanda_id ?? null) && salva.assigned_to === (entrada.assigned_to ?? null) &&
              (salva.due_date ? Date.parse(salva.due_date) : null) === (entrada.due_date ? Date.parse(entrada.due_date) : null);
            if (orgDaAba()?.orgId !== proposta.orgId) return;
            void atualizarTarefas();
            setMensagens((atuais) => [
              ...atuais,
              {
                role: "assistant",
                content: conferida ? t("Tarefa conferida após salvar.") + " " + salva.title : t("Tarefa gravada. Confira os dados na lista de tarefas."),
                acoes: [{ rotulo: t("Tarefas"), href: "/app/tasks" }],
              },
            ]);
          }}
        />
      )}
      {compacto && (
        <AssistenteJanelaCabecalho
          titulo={noStudio ? "Studio visual" : "Assistente do CRM"}
          onIniciarArraste={onIniciarArraste}
          onNovaConversa={() => {
            setMensagens([]);
            setRascunho("");
            setErro(null);
          }}
          novaConversaDesabilitada={enviando}
          onExpandir={onExpandir}
          onFechar={onFechar}
        />
      )}
      {/* Histórico e composer compartilham a mesma posição sobre os dois canvas. */}
      {sobreMapa ? (
        <AssistenteCanvasOverlay
          historico={
            !ocultarMensagens &&
            mostrarHistorico && (
              <section
                className={classeHistoricoCanvas}
                aria-label={t("Histórico do Studio visual")}
              >
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <Robot size={18} className="text-text-muted" aria-hidden />
                    <span className="font-medium text-text">{t("Studio visual")}</span>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setHistoricoAberto((aberto) => !aberto)}
                    aria-expanded={historicoAberto}
                    aria-controls="historico-gerencial"
                    className="text-text-muted"
                    aria-label={
                      historicoAberto
                        ? t("Recolher histórico do assistente")
                        : t("Expandir histórico do assistente")
                    }
                  >
                    {historicoAberto ? (
                      <CaretDown size={16} aria-hidden />
                    ) : (
                      <CaretUp size={16} aria-hidden />
                    )}
                    <span className="hidden sm:inline">
                      {historicoAberto ? t("Recolher") : t("Expandir")}
                    </span>
                  </Button>
                </div>
                <div
                  id="historico-gerencial"
                  ref={rolagemMensagens}
                  className={
                    historicoAberto ? "min-h-0 overflow-y-auto overscroll-contain" : "hidden"
                  }
                  role="log"
                  aria-live="polite"
                  aria-label={t("Mensagens da conversa")}
                >
                  <div className="mx-auto flex w-full flex-col gap-4 px-3 py-3 sm:px-4">
                    {mensagens.map((m, idx) => (
                      <AssistenteMensagem
                        key={idx}
                        role={m.role}
                        content={m.content}
                        rodape={<LinksSeguros acoes={m.acoes} />}
                      />
                    ))}
                    {enviando && (
                      <AssistenteEstado tipo="ocupado">{t("Consultando a IA...")}</AssistenteEstado>
                    )}
                    {erro && (
                      <AssistenteEstado tipo="erro">
                        {erro}
                        {erro.includes("Conecte") && (
                          <>
                            {" "}
                            <Link className="underline" href="/app/ai/credentials">
                              {t("Abrir credenciais")}
                            </Link>
                          </>
                        )}
                      </AssistenteEstado>
                    )}
                  </div>
                </div>
              </section>
            )
          }
          composer={
            <AssistenteComposer
              id="assistente-completo"
              value={rascunho}
              onChange={setRascunho}
              onSubmit={enviar}
              onEnter={() => void perguntar()}
              disabled={enviando || !historicoPronto}
              escolha={escolha}
              recolhivel
              recolherSinal={edicoesAplicadas}
            />
          }
        />
      ) : (
        <>
          {!ocultarMensagens && (
            <div
              ref={rolagemMensagens}
              className={`min-h-0 flex-1 overflow-y-auto ${compacto ? "px-3 py-4" : "px-4 py-8"}`}
              role="log"
              aria-live="polite"
              aria-label={t("Mensagens da conversa")}
            >
              <div
                className={`mx-auto flex flex-col gap-4 px-3 py-3 sm:px-4 ${compacto ? "w-full" : `w-full ${larguraConversaAssistente}`}`}
              >
                {mensagens.map((m, idx) => (
                  <AssistenteMensagem
                    key={idx}
                    role={m.role}
                    content={m.content}
                    emJanela={compacto}
                    rodape={<LinksSeguros acoes={m.acoes} />}
                  />
                ))}
                {enviando && (
                  <AssistenteEstado tipo="ocupado">{t("Consultando a IA...")}</AssistenteEstado>
                )}
                {erro && (
                  <AssistenteEstado tipo="erro">
                    {erro}
                    {erro.includes(t("Conecte")) && (
                      <>
                        {" "}
                        <Link className="underline" href="/app/ai/credentials">
                          {t("Abrir credenciais")}
                        </Link>
                      </>
                    )}
                  </AssistenteEstado>
                )}
              </div>
            </div>
          )}
          {/* No modo Só campo, o histórico fica oculto; erros operacionais não podem sumir. */}
          <div
            className={`${sobreMapa ? "pointer-events-auto absolute inset-x-0 bottom-0 z-20" : "z-10 w-full shrink-0"} ${compacto ? "px-2 pt-2 pb-3" : "px-4 pt-3 pb-5 sm:pb-7"}`}
          >
            <div className={`mx-auto w-full ${compacto ? "" : larguraConversaAssistente}`}>
              <AssistenteComposer
                id={compacto ? "assistente-compacto" : "assistente-completo"}
                value={rascunho}
                onChange={setRascunho}
                onSubmit={enviar}
                onEnter={() => void perguntar()}
                disabled={enviando}
                escolha={escolha}
                compacto={compacto}
              />
            </div>
          </div>
        </>
      )}
      {sobreMapa && ocultarMensagens && erro && (
        <div
          role="alert"
          className={`pointer-events-auto absolute right-4 bottom-24 left-4 z-20 mx-auto rounded-lg border border-border bg-surface px-3 py-2 text-sm text-error-fg shadow-xs sm:bottom-28 ${larguraConversaAssistente}`}
        >
          {erro}
          {erro.includes(t("Conecte")) && (
            <>
              {" "}
              <Link className="underline" href="/app/ai/credentials">
                {t("Abrir credenciais")}
              </Link>
            </>
          )}
        </div>
      )}
    </section>
  );
}
