"use client";

import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";

import { definirFiltroDasTarefas } from "@/app/actions/settings/definirFiltroDasTarefas";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useUser } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { ArrowsClockwise, CalendarBlank, Kanban, ListChecks, Plus, Stack } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";
import { useTasks } from "@/hooks/tasks/useTasks";
import { useAssignableMembers } from "@/hooks/inbox/useAssignableMembers";
import { useSectors, type Sector } from "@/hooks/team/useSectors";
import type { EscopoDaTelaDeTarefas } from "@/lib/tarefas/escopo-do-atendente";
import { responsavelDoFiltro, type FiltroDeResponsavel } from "@/lib/tarefas/filtro-de-responsavel";
import { TIPOS_DA_TAREFA } from "@/lib/tarefas/tipos";
import type { SituacaoDaTarefa, Tarefa } from "@/lib/tarefas/tipos";

import { rotulosDoTipo } from "./rotulos-do-tipo";
import { CalendarioDeTarefas } from "./CalendarioDeTarefas";
import { FormularioDeTarefa } from "./FormularioDeTarefa";
import { ChecklistsPorCard } from "./ChecklistsPorCard";
import { ListaDeTarefas } from "./ListaDeTarefas";
import { QuadroDeTarefas } from "./QuadroDeTarefas";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";

/** "aberto" não é uma situação do banco: é o filtro que a tela abre por padrão. */
type FiltroDeSituacao = "aberto" | SituacaoDaTarefa;

/** Um funil do seletor. A lista vem da página (servidor): `GET /api/v1/pipelines` exige manager. */
export interface FunilDoFiltro {
  id: string;
  name: string;
}

export function TarefasClient({
  podeEditar,
  filtroInicial = "todos",
  escopoProprio = null,
  funis = [],
  setoresLigados = false,
  verMissoes = false,
}: {
  podeEditar: boolean;
  /**
   * O filtro com que a tela ABRE (#4737), decidido no servidor: o
   * `?assigned_to=me` do endereço, ou o último que a pessoa escolheu, ou
   * "Minhas" quando o papel é de atendente. Nunca recalculado aqui — o
   * componente só parte dele.
   */
  filtroInicial?: FiltroDeResponsavel;
  /**
   * O recorte que a RLS aplica a esta pessoa (`escopoDaTelaDeTarefas`), ou
   * `null` quando ela vê a equipe. Com recorte, a tela diz o que a lista traz
   * e não oferece os colegas: o banco entregaria só as tarefas deles que esta
   * pessoa criou, e o filtro pareceria a lista inteira do colega. "Todos" fica,
   * porque é exatamente o que a policy entrega — inclusive a tarefa que ela
   * criou e entregou a alguém.
   */
  escopoProprio?: EscopoDaTelaDeTarefas;
  funis?: FunilDoFiltro[];
  /** Módulo opcional de setores (doc 213), lido no servidor pela página. Ausente = desligado. */
  setoresLigados?: boolean;
  /** A pessoa pode abrir as missões dos Trabalhadores de IA, e a empresa usa o módulo. */
  verMissoes?: boolean;
}) {
  const t = useT();
  const usuario = useUser();
  /**
   * Os quatro modos da aba. "cards" é a visão POR CARD (#4717, item 3): as
   * etapas de cada cadência agrupadas pelo negócio, com o ✔ por item — a mesma
   * lista do painel do Inbox, sem abrir card.
   */
  const [modo, setModo] = useState<"lista" | "calendario" | "quadro" | "cards">("lista");
  const [situacao, setSituacao] = useState<FiltroDeSituacao>("aberto");
  const [responsavel, setResponsavel] = useState<FiltroDeResponsavel>(filtroInicial);
  // A gravação da preferência vai numa transição: trocar o filtro não pode
  // bloquear a lista, e a action é o que faz a escolha sobreviver à recarga.
  const [, iniciarGravacao] = useTransition();
  // Setor de atendimento (Fiscal, Contábil, DP, TI, etc.). "todos" = sem filtro.
  const [setor, setSetor] = useState<string>("todos");
  // "todos" = sem filtro por tipo de tarefa.
  const [tipo, setTipo] = useState<string>("todos");
  // Setores é módulo opcional (doc 213): desligado, as rotas respondem 404 e o
  // pedido nem sai — sem setores, o seletor não aparece. O roster de setores por
  // atendente não é mais pedido aqui (#4883): o mapa "responsável → setor" saiu
  // junto com o selo que ele alimentava.
  const { data: setoresResp } = useSectors(setoresLigados);
  const setores = useMemo(() => setoresResp?.data ?? [], [setoresResp]);
  // O SETOR DO SELO NÃO SAI DAQUI (#4883): quem decide é o servidor — setor da
  // conversa, senão o do negócio, senão (fallback, declarado) o do responsável,
  // em `lib/tarefas/setor-da-tarefa.ts`. A tela só dá NOME ao id que veio em
  // `tarefa.setor`; o filtro usa a mesma decisão, na rota. Montado uma vez para
  // a lista e o quadro — eles não pedem setores por conta própria.
  const setoresPorId = useMemo(
    () => new Map<string, Sector>(setores.map((s) => [s.id, s])),
    [setores],
  );

  // `/team/assignable` exige agent: o viewer tomaria 403 (e um authz.denied no
  // audit) a cada visita. Ele fica com Todos, Minhas e Sem responsável.
  const { data: membros } = useAssignableMembers(podeEditar);

  /*
   * O filtro de setor NÃO estreita mais a lista de responsáveis (#4883). Ele
   * dizia "tarefas de quem é do setor", e aí limitar o seletor aos membros
   * fazia sentido. Agora o setor vem da conversa (ou do negócio): a tarefa que
   * EXIBE "Internacionais" pode estar com alguém de "Nacionais" — que é
   * justamente o caso que este conserto existe para mostrar. Estreitar por
   * vínculo esconderia essa combinação, repetindo o defeito no seletor.
   */

  // "todos" = sem filtro (a tela abre assim). Qualquer outro valor é o id de um funil.
  const [funil, setFunil] = useState<string>("todos");
  const [emEdicao, setEmEdicao] = useState<Tarefa | null>(null);
  const [formAberto, setFormAberto] = useState(false);
  const [prazoSugerido, setPrazoSugerido] = useState<string | undefined>();
  // A CHAVE DE REMONTAGEM do formulário. Ele lê o estado inicial das props
  // (nada de `useEffect` sincronizando), então abrir duas vezes seguidas o
  // "Nova tarefa" precisa de uma chave NOVA — senão a segunda abertura traz o
  // que ficou digitado na primeira.
  const [aberturas, setAberturas] = useState(0);

  const {
    tarefas,
    carregando,
    falhou,
    recarregar,
    criarTarefa,
    editarTarefa,
    apagarTarefa,
    alternarConcluida,
  } = useTasks(
    {
      ...(situacao === "aberto" ? { aberto: true } : { status: situacao }),
      assigned_to: responsavelDoFiltro(responsavel),
      pipeline_id: funil === "todos" ? undefined : funil,
      sector_id: setor === "todos" ? undefined : setor,
      task_type: tipo === "todos" ? undefined : tipo,
      // O selo vem do servidor: conversa → negócio → responsável. Só a tela de
      // Tarefas pede o campo derivado (as outras listas não têm setor a mostrar).
      com_setor: setoresLigados,
      com_missao: verMissoes,
    },
    /*
     * No QUADRO esta busca fica parada. A visão em quadro faz a SUA própria
     * consulta, com teto menor (`LIMITE_DO_QUADRO`), e as colunas são as
     * situações — trazer também a lista de 500 linhas seria somar duas cargas
     * para desenhar uma tela só. Voltar para Lista ou Calendário reativa e
     * busca de novo; o cache continua lá, então a volta é instantânea.
     */
    { enabled: modo !== "quadro" },
  );

  function abrirNova(dia?: string) {
    setEmEdicao(null);
    setPrazoSugerido(dia);
    setAberturas((n) => n + 1);
    setFormAberto(true);
  }

  function abrirEdicao(tarefa: Tarefa) {
    setEmEdicao(tarefa);
    setPrazoSugerido(undefined);
    setAberturas((n) => n + 1);
    setFormAberto(true);
  }

  /**
   * Trocar o filtro de responsável (#4737): a lista muda na hora e a escolha é
   * gravada em segundo plano, na preferência da pessoa — o MESMO mecanismo da
   * camada de datas da Agenda.
   *
   * Falha ao gravar NÃO desfaz o filtro: a lista já está recortada, e voltar
   * para o filtro anterior seria mentir sobre o que está na tela. O aviso
   * existe para ninguém achar que a escolha sobreviveu à recarga quando não.
   */
  function mudarResponsavel(novo: FiltroDeResponsavel) {
    setResponsavel(novo);
    iniciarGravacao(async () => {
      const aviso = () =>
        toast.error(t("A lista mudou, mas não consegui lembrar esta escolha para a próxima visita."));
      try {
        const resposta = await definirFiltroDasTarefas(novo);
        if (!resposta.ok) aviso();
      } catch {
        aviso();
      }
    });
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 sm:p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t("Tarefas")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t(
              "O que ficou combinado, com prazo. Tarefa presa a um negócio aparece na linha do tempo dele.",
            )}
          </p>
          {escopoProprio && (
            <p className="mt-1 text-xs text-muted-foreground" data-testid="tarefas-escopo-proprio">
              {escopoProprio === "own"
                ? t("Sua empresa mostra aqui as suas tarefas e as que você criou.")
                : t("Sua empresa mostra aqui as suas tarefas, as que você criou e as que ainda não têm responsável.")}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* No QUADRO o filtro de situação não aparece: as colunas SÃO as
              situações, e filtrar por uma delas deixaria três colunas vazias
              ao lado da única escolhida. Os outros filtros continuam valendo. */}
          {modo !== "quadro" && (
            <Select
              value={situacao}
              onValueChange={(v) => setSituacao(v as FiltroDeSituacao)}
            >
              <SelectTrigger
                aria-label={t("Situação")}
                className="h-11 w-[168px] text-xs lg:h-9"
                data-testid="tarefas-filtro-situacao"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="aberto">{t("Em aberto")}</SelectItem>
                <SelectItem value="pending">{t("Pendente")}</SelectItem>
                <SelectItem value="in_progress">{t("Em andamento")}</SelectItem>
                <SelectItem value="done">{t("Concluída")}</SelectItem>
                <SelectItem value="cancelled">{t("Cancelada")}</SelectItem>
              </SelectContent>
            </Select>
          )}

          <Select value={tipo} onValueChange={setTipo}>
            <SelectTrigger aria-label={t("Tipo")} className="h-11 w-[168px] text-xs lg:h-9" data-testid="tarefas-filtro-tipo">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="todos">{t("Todos os tipos")}</SelectItem>
              {TIPOS_DA_TAREFA.map((codigo) => (
                <SelectItem key={codigo} value={codigo}>
                  {rotulosDoTipo(t)[codigo]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {setores.length > 0 && (
            <Select
              value={setor}
              onValueChange={setSetor}
            >
              <SelectTrigger
                aria-label={t("Setor")}
                className="h-11 w-[168px] text-xs lg:h-9"
                data-testid="tarefas-filtro-setor"
              >
                <SelectValue placeholder={t("Todos os setores")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">{t("Todos os setores")}</SelectItem>
                {setores.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          <Select value={responsavel} onValueChange={(v) => mudarResponsavel(v as FiltroDeResponsavel)}>
            <SelectTrigger aria-label={t("Responsável")} className="h-11 w-[168px] text-xs lg:h-9" data-testid="tarefas-filtro-responsavel">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {/* Com o recorte do banco, os colegas não aparecem: a lista de
                  um colega viria só com o que esta pessoa criou para ele. */}
              <SelectItem value="todos">{t("Todos")}</SelectItem>
              <SelectItem value="eu">{t("Minhas")}</SelectItem>
              {!escopoProprio &&
                (membros ?? [])
                  .filter((m) => m.user_id !== usuario.id)
                  .map((m) => (
                    <SelectItem key={m.user_id} value={m.user_id}>
                      {rotuloDoMembro(m, t)}
                    </SelectItem>
                  ))}
              <SelectItem value="ninguem">{t("Sem responsável")}</SelectItem>
            </SelectContent>
          </Select>

          {/* Com um funil só não há o que escolher: o seletor aparece quando há dois ou mais. */}
          {funis.length > 1 && (
            <Select value={funil} onValueChange={setFunil}>
              <SelectTrigger aria-label={t("Funil")} className="h-11 w-[168px] text-xs lg:h-9" data-testid="tarefas-filtro-funil">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">{t("Todos os funis")}</SelectItem>
                {funis.map((f) => (
                  <SelectItem key={f.id} value={f.id}>
                    {f.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          {/* O calendário tem 7 colunas e o quadro tem colunas de 320px: a
              390px nenhum dos dois cabe, e no celular fica a lista. Os três
              modos entram e saem juntos porque a régua é a MESMA `md` — um
              botão visível sem a visão correspondente prenderia a tela. */}
          <div className="hidden items-center gap-0.5 rounded-md border bg-muted p-0.5 md:flex">
            <button
              type="button"
              onClick={() => setModo("lista")}
              aria-pressed={modo === "lista"}
              className={cn(
                "flex min-h-11 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors lg:min-h-0",
                modo === "lista"
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <ListChecks size={14} aria-hidden />
              {t("Lista")}
            </button>
            <button
              type="button"
              onClick={() => setModo("calendario")}
              aria-pressed={modo === "calendario"}
              className={cn(
                "flex min-h-11 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors lg:min-h-0",
                modo === "calendario"
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <CalendarBlank size={14} aria-hidden />
              {t("Calendário")}
            </button>
            <button
              type="button"
              onClick={() => setModo("quadro")}
              aria-pressed={modo === "quadro"}
              data-testid="tarefas-modo-quadro"
              className={cn(
                "flex min-h-11 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors lg:min-h-0",
                modo === "quadro"
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Kanban size={14} aria-hidden />
              {t("Quadro")}
            </button>
            <button
              type="button"
              onClick={() => setModo("cards")}
              aria-pressed={modo === "cards"}
              data-testid="tarefas-modo-cards"
              className={cn(
                "flex min-h-11 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors lg:min-h-0",
                modo === "cards"
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Stack size={14} aria-hidden />
              {t("Por card")}
            </button>
          </div>

          <Button
            variant="outline"
            size="sm"
            className="gap-1.5 text-xs md:h-9"
            onClick={() => recarregar()}
            disabled={carregando}
          >
            <ArrowsClockwise size={14} className={cn(carregando && "animate-spin")} aria-hidden />
            {t("Atualizar")}
          </Button>

          {podeEditar && (
            <Button size="sm" className="gap-1.5 text-xs md:h-9" onClick={() => abrirNova()}>
              <Plus size={14} aria-hidden />
              {t("Nova tarefa")}
            </Button>
          )}
        </div>
      </div>

      {falhou ? (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-center">
          <p className="text-sm font-medium text-destructive">
            {t("Não foi possível carregar as tarefas.")}
          </p>
          <Button variant="outline" size="sm" className="mt-3 text-xs" onClick={() => recarregar()}>
            {t("Tentar novamente")}
          </Button>
        </div>
      ) : carregando ? (
        <div className="space-y-3" aria-busy>
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-14 animate-pulse rounded-lg border bg-card" />
          ))}
        </div>
      ) : (
        <>
          {/* A MESMA régua `md` que esconde o seletor esconde o calendário:
              escolhido no tablet deitado e girado para o celular, ele não pode
              ficar preso na tela sem o botão de voltar para a lista. */}
          {/* O QUADRO: no celular continua a lista — as colunas têm 320px e a
              régua é a mesma `md` do seletor. */}
          {modo === "quadro" && (
            <div data-testid="tarefas-quadro-wrap" className="hidden md:block">
              <QuadroDeTarefas
                podeEditar={podeEditar}
                // A situação NÃO vai: no quadro as colunas são as situações.
                filtros={{
                  assigned_to: responsavelDoFiltro(responsavel),
                  pipeline_id: funil === "todos" ? undefined : funil,
                  sector_id: setor === "todos" ? undefined : setor,
                  task_type: tipo === "todos" ? undefined : tipo,
                  com_setor: setoresLigados,
                  com_missao: verMissoes,
                }}
                aoEditar={abrirEdicao}
                setores={setoresPorId}
              />
            </div>
          )}
          {modo === "calendario" && (
            <div data-testid="tarefas-calendario" className="hidden md:block">
              <CalendarioDeTarefas
                tarefas={tarefas}
                podeEditar={podeEditar}
                aoAbrirTarefa={abrirEdicao}
                aoClicarNoDia={abrirNova}
              />
            </div>
          )}
          {/* A VISÃO POR CARD (#4717, item 3): cada negócio que recebeu uma
              cadência vira um grupo com progresso e ✔ por item. Ela faz a
              própria leitura (`/api/v1/tasks/checklists`), porque a lista de
              tarefas não sabe a ordem do plano. */}
          {modo === "cards" && (
            <div data-testid="tarefas-checklists" className="hidden md:block">
              <ChecklistsPorCard podeEditar={podeEditar} aoMudarItem={() => void recarregar()} />
            </div>
          )}
          <div data-testid="tarefas-lista" className={cn(modo !== "lista" && "md:hidden")}>
            <ListaDeTarefas
              tarefas={tarefas}
              podeEditar={podeEditar}
              aoAlternarConcluida={alternarConcluida}
              aoEditar={abrirEdicao}
              aoApagar={(tarefa) => apagarTarefa(tarefa.id)}
              setores={setoresPorId}
            />
          </div>
        </>
      )}

      <FormularioDeTarefa
        key={aberturas}
        aberto={formAberto}
        aoMudarAbertura={setFormAberto}
        tarefa={emEdicao}
        prazoSugerido={prazoSugerido}
        // Filtrando por alguém, a tarefa nova nasce DESSA pessoa: a lista que
        // está na tela filtra por ela, e uma tarefa sem responsável sumiria logo
        // depois de salva. Com "Todos" ou "Sem responsável", nasce sem dono.
        responsavelPadrao={
          responsavel === "eu"
            ? usuario.id
            : responsavel === "todos" || responsavel === "ninguem"
              ? undefined
              : responsavel
        }
        aoSalvar={criarTarefa}
        aoEditar={editarTarefa}
      />
    </div>
  );
}