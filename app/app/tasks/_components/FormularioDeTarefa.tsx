"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useUser } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { useAssignableMembers } from "@/hooks/inbox/useAssignableMembers";
import {
  periodicidadeDaRegra,
  type EdicaoDaTarefa,
  type NovaTarefa,
  type PeriodicidadeDaSerie,
  type PrioridadeDaTarefa,
  type SituacaoDaTarefa,
  type Tarefa,
  TIPOS_DA_TAREFA,
  type TipoDaTarefa,
} from "@/lib/tarefas/tipos";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";

import { rotulosDoTipo } from "./rotulos-do-tipo";

type Props = {
  aberto: boolean;
  aoMudarAbertura: (aberto: boolean) => void;
  /** `YYYY-MM-DD` vindo do clique numa célula do calendário. */
  prazoSugerido?: string;
  sugestao?: { title: string; description: string; hora: string | null; vinculo?: string };
  aoSalvar: (entrada: NovaTarefa) => Promise<unknown>;
  leadId?: string | null;
  contactId?: string | null;
  /**
   * A demanda do atendimento a que a tarefa nova fica presa (#2818). Quem cria
   * de dentro do inbox passa a demanda vigente da conversa: a tarefa nasce no
   * assunto que a originou, e volta para a lista de quem precisa cumpri-la.
   */
  demandaId?: string | null;
  /**
   * Quem nasce como responsável numa tarefa NOVA. O dossiê do negócio passa o
   * próprio usuário: quem anota "ligar sexta" no card quase sempre é quem vai
   * ligar. Ausente = ninguém, como antes.
   */
  responsavelPadrao?: string | null;
} & (
  | { tarefa?: null; aoEditar?: never }
  | { tarefa: Tarefa | null; aoEditar: (id: string, patch: EdicaoDaTarefa) => Promise<unknown> }
);

/** O valor do "ninguém" no Select — o Radix não aceita item com valor vazio. */
const NINGUEM = "__ninguem__";
const SEM_TIPO = "__sem_tipo__";

/**
 * O valor do "não repete" na régua da repetição (#4595).
 *
 * Não é `PeriodicidadeDaSerie`: "não repete" não é uma periodicidade, é a
 * AUSÊNCIA de série. Misturar as duas faria a tela gravar `recurrence` com um
 * tipo que o banco não conhece.
 */
const NAO_REPETE = "nenhuma";
type EscolhaDaRepeticao = PeriodicidadeDaSerie | typeof NAO_REPETE;

/**
 * Um dia da semana no seletor da série (#4595).
 *
 * O rótulo chega JÁ traduzido — `t()` é de quem conhece o idioma, e um
 * `t(rotulo)` aqui seria chave montada em runtime, que o gate de espanhol
 * recusa. Este componente só desenha; a regra de marcar/desmarcar fica no
 * formulário, que é quem conhece o estado.
 */
function BotaoDeDia({
  rotulo,
  marcado,
  aoClicar,
}: {
  rotulo: string;
  marcado: boolean;
  aoClicar: () => void;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant={marcado ? "primary" : "outline"}
      aria-pressed={marcado}
      onClick={aoClicar}
    >
      {rotulo}
    </Button>
  );
}

/**
 * ISO → os dois campos que a pessoa preenche, no fuso DELA.
 *
 * ⚠️ `toISOString().slice(0,10)` para a data era o do original, e ele lê o dia
 * em UTC: 31/12 às 21h em Brasília voltava como 01/01. A pessoa abriria para
 * editar e veria outro dia.
 */
function separaPrazo(iso: string | null | undefined): { dia: string; hora: string } {
  if (!iso) return { dia: "", hora: "09:00" };
  const d = new Date(iso);
  const dois = (n: number) => String(n).padStart(2, "0");
  return {
    dia: `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())}`,
    hora: `${dois(d.getHours())}:${dois(d.getMinutes())}`,
  };
}

export function FormularioDeTarefa({
  aberto,
  aoMudarAbertura,
  tarefa,
  prazoSugerido,
  sugestao,
  aoSalvar,
  aoEditar,
  leadId,
  contactId,
  demandaId,
  responsavelPadrao,
}: Props) {
  const t = useT();
  const usuario = useUser();
  const editando = Boolean(tarefa);
  // As opções vêm da MESMA régua que a rota usa para aceitar o responsável
  // (`lib/tarefas/responsavel.ts`): o que a lista oferece, o servidor grava.
  const membros = useAssignableMembers(aberto);

  // ⚠️ O ESTADO NASCE DAS PROPS, e não de um `useEffect` que dá setState no
  // corpo — que era o do original e o que o `react-hooks/set-state-in-effect`
  // acusa. Quem garante que o formulário reflete a tarefa certa é a `key` que o
  // pai passa: ela muda a cada abertura, então o componente REMONTA e o
  // inicializador roda de novo. Efeito para sincronizar props com estado é
  // render em cascata e uma janela em que a tela mostra a tarefa anterior.
  const prazoInicial = separaPrazo(tarefa?.due_date);
  const [titulo, setTitulo] = useState(tarefa?.title ?? sugestao?.title ?? "");
  const [descricao, setDescricao] = useState(tarefa?.description ?? sugestao?.description ?? "");
  const [dia, setDia] = useState(tarefa?.due_date ? prazoInicial.dia : (prazoSugerido ?? ""));
  const [hora, setHora] = useState((!editando && sugestao?.hora) || prazoInicial.hora);
  const [tipo, setTipo] = useState<TipoDaTarefa | typeof SEM_TIPO>(tarefa?.task_type ?? SEM_TIPO);
  const [prioridade, setPrioridade] = useState<PrioridadeDaTarefa>(tarefa?.priority ?? "medium");
  const [situacao, setSituacao] = useState<SituacaoDaTarefa>(tarefa?.status ?? "pending");
  const responsavelInicial = (editando ? tarefa?.assigned_to : responsavelPadrao) ?? NINGUEM;
  const [responsavel, setResponsavel] = useState<string>(responsavelInicial);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  // ═══ A TAREFA QUE SE REPETE (#4595) ═══
  //
  // `diasDaSerie` é dia da semana LOCAL (domingo = 0, a mesma régua do banco) e
  // a HORA da série é o campo "Horário" acima: a pessoa já escolheu a hora da
  // tarefa, e pedir a mesma hora outra vez seria um campo a mais para errar.
  const regraDaTarefa = tarefa?.recurrence ?? null;
  const repeticaoInicial = regraDaTarefa?.ativa ? periodicidadeDaRegra(regraDaTarefa) : NAO_REPETE;
  const [repeticao, setRepeticao] = useState<EscolhaDaRepeticao>(repeticaoInicial);
  const [diasDaSerie, setDiasDaSerie] = useState<number[]>(regraDaTarefa?.dias ?? []);
  const [diaDoMes, setDiaDoMes] = useState<number>(regraDaTarefa?.dia_do_mes ?? 1);

  function alternarDia(dia: number) {
    setDiasDaSerie((atuais) =>
      atuais.includes(dia) ? atuais.filter((d) => d !== dia) : [...atuais, dia].sort((a, b) => a - b),
    );
  }

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    if (!titulo.trim()) {
      setErro(t("Escreva um título para a tarefa."));
      return;
    }
    // Prazo é OPCIONAL — a coluna é nullable de propósito (migration 0210).
    // Sem dia não há hora que valha, e uma hora solta viraria "hoje às 9h" sem
    // ninguém ter pedido.
    const prazo = dia ? new Date(`${dia}T${hora || "00:00"}:00`).toISOString() : null;

    // Série sem dia escolhido não gera nada — recusar aqui é melhor que gravar
    // uma tarefa que a pessoa acredita que vai voltar na semana que vem.
    if (repeticao === "semanal" && diasDaSerie.length === 0) {
      setErro(t("Escolha ao menos um dia da semana para a tarefa se repetir."));
      return;
    }
    if (repeticao === "mensal" && (diaDoMes < 1 || diaDoMes > 31)) {
      setErro(t("Escolha um dia do mês entre 1 e 31."));
      return;
    }

    let recurrence: NovaTarefa["recurrence"];
    if (repeticao === NAO_REPETE) {
      if (regraDaTarefa?.ativa) recurrence = null;
    } else {
      // The deadline input uses the operator's clock. The series stores the
      // organization's wall hour, which can differ even for the same instant.
      const horaEscolhida = Number((hora || "09:00").slice(0, 2));
      const horaMudou = horaEscolhida !== Number(prazoInicial.hora.slice(0, 2));
      if (
        repeticao !== repeticaoInicial ||
        horaMudou ||
        (repeticao === "semanal" && diasDaSerie.join() !== regraDaTarefa?.dias.join()) ||
        (repeticao === "mensal" && diaDoMes !== regraDaTarefa?.dia_do_mes)
      ) {
        recurrence = {
          tipo: repeticao,
          dias: repeticao === "semanal" ? diasDaSerie : [],
          dia_do_mes: repeticao === "mensal" ? diaDoMes : null,
          hora: regraDaTarefa?.ativa && !horaMudou ? regraDaTarefa.hora : horaEscolhida,
          ativa: true,
        };
      }
    }

    setSalvando(true);
    setErro(null);
    try {
      const assignedTo = responsavel === NINGUEM ? null : responsavel;
      if (tarefa) {
        // Only send edits. Another operator may already have completed the task.
        // Compare the displayed deadline so a minute-only input never rounds
        // an untouched instant and rearms its reminder.
        const patch: EdicaoDaTarefa = {};
        if (titulo.trim() !== tarefa.title.trim()) patch.title = titulo.trim();
        if (descricao.trim() !== (tarefa.description ?? "").trim()) {
          patch.description = descricao.trim() || null;
        }
        if (dia !== prazoInicial.dia || (dia && hora !== prazoInicial.hora)) patch.due_date = prazo;
        if (tipo !== (tarefa.task_type ?? SEM_TIPO)) patch.task_type = tipo === SEM_TIPO ? null : tipo;
        if (prioridade !== tarefa.priority) patch.priority = prioridade;
        if (situacao !== tarefa.status) patch.status = situacao;
        if (recurrence !== undefined) patch.recurrence = recurrence;
        if (responsavel !== responsavelInicial) patch.assigned_to = assignedTo;
        if (Object.keys(patch).length) await aoEditar(tarefa.id, patch);
      } else {
        await aoSalvar({
          title: titulo.trim(),
          description: descricao.trim() || null,
          due_date: prazo,
          priority: prioridade,
          status: situacao,
          ...(tipo !== SEM_TIPO ? { task_type: tipo } : {}),
          ...(recurrence !== undefined ? { recurrence } : {}),
          lead_id: leadId ?? null,
          contact_id: contactId ?? null,
          demanda_id: demandaId ?? null,
          assigned_to: assignedTo,
        });
      }
      aoMudarAbertura(false);
    } catch (falha) {
      // A mensagem do servidor quando ela existe: ela nomeia o campo recusado.
      setErro(falha instanceof Error ? falha.message : t("Não foi possível salvar a tarefa."));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Dialog open={aberto} onOpenChange={aoMudarAbertura}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{editando ? t("Editar tarefa") : t("Nova tarefa")}</DialogTitle>
          {sugestao?.vinculo && <p className="text-sm break-words">{sugestao.vinculo}</p>}
        </DialogHeader>

        <form onSubmit={enviar} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="tarefa-tipo">{t("Tipo")}</Label>
            <Select value={tipo} onValueChange={(v) => setTipo(v as TipoDaTarefa | typeof SEM_TIPO)}>
              <SelectTrigger id="tarefa-tipo">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={SEM_TIPO}>{t("Sem tipo")}</SelectItem>
                {TIPOS_DA_TAREFA.map((codigo) => (
                  <SelectItem key={codigo} value={codigo}>
                    {rotulosDoTipo(t)[codigo]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="tarefa-titulo">{t("O que precisa ser feito")}</Label>
            <Input
              id="tarefa-titulo"
              value={titulo}
              onChange={(e) => setTitulo(e.target.value)}
              placeholder={t("Ex.: ligar de volta para fechar a proposta")}
              autoFocus
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="tarefa-descricao">{t("Detalhes")}</Label>
            <Textarea
              id="tarefa-descricao"
              rows={2}
              className="resize-none"
              value={descricao}
              onChange={(e) => setDescricao(e.target.value)}
              placeholder={t("O que você vai querer lembrar quando chegar a hora")}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="tarefa-dia">{t("Prazo")}</Label>
              <Input
                id="tarefa-dia"
                type="date"
                value={dia}
                onChange={(e) => setDia(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tarefa-hora">{t("Horário")}</Label>
              <Input
                id="tarefa-hora"
                type="time"
                value={hora}
                disabled={!dia}
                onChange={(e) => setHora(e.target.value)}
              />
            </div>
          </div>

          {/* ═══ A TAREFA QUE SE REPETE (#4595) ═══
              A hora da série é o campo "Horário" acima: quem escolhe "toda
              segunda às 9h" já digitou as 9h ali, e um segundo campo de hora
              seria mais um lugar para divergir. Os dias são os do relógio da
              EMPRESA (o servidor converte com o fuso da organização), e nenhum
              dia marcado é recusado no envio, não silenciado aqui.

              O TIPO vai gravado, não inferido: "diária" e "semanal com os sete
              dias" produzem as mesmas datas, e sem o tipo a edição não saberia
              qual mostrar. */}
          <div className="space-y-2 rounded-md border border-border p-3">
            <div className="space-y-1.5">
              <Label htmlFor="tarefa-repetir">{t("Repetir")}</Label>
              <Select
                value={repeticao}
                onValueChange={(v) => setRepeticao(v as EscolhaDaRepeticao)}
              >
                <SelectTrigger id="tarefa-repetir">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NAO_REPETE}>{t("Não repete")}</SelectItem>
                  <SelectItem value="diaria">{t("Diária")}</SelectItem>
                  <SelectItem value="semanal">{t("Semanal")}</SelectItem>
                  <SelectItem value="mensal">{t("Mensal")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {repeticao === "diaria" ? (
              <p className="text-xs text-muted-foreground">
                {t("A tarefa volta todo dia, no horário acima, no fuso da empresa.")}
              </p>
            ) : null}
            {repeticao === "semanal" ? (
              <>
                <p className="text-xs text-muted-foreground">
                  {t("A tarefa volta nos dias escolhidos, no horário acima, no fuso da empresa.")}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  <BotaoDeDia rotulo={t("Dom")} marcado={diasDaSerie.includes(0)} aoClicar={() => alternarDia(0)} />
                  <BotaoDeDia rotulo={t("Seg")} marcado={diasDaSerie.includes(1)} aoClicar={() => alternarDia(1)} />
                  <BotaoDeDia rotulo={t("Ter")} marcado={diasDaSerie.includes(2)} aoClicar={() => alternarDia(2)} />
                  <BotaoDeDia rotulo={t("Qua")} marcado={diasDaSerie.includes(3)} aoClicar={() => alternarDia(3)} />
                  <BotaoDeDia rotulo={t("Qui")} marcado={diasDaSerie.includes(4)} aoClicar={() => alternarDia(4)} />
                  <BotaoDeDia rotulo={t("Sex")} marcado={diasDaSerie.includes(5)} aoClicar={() => alternarDia(5)} />
                  <BotaoDeDia rotulo={t("Sáb")} marcado={diasDaSerie.includes(6)} aoClicar={() => alternarDia(6)} />
                </div>
              </>
            ) : null}
            {repeticao === "mensal" ? (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="tarefa-dia-do-mes">{t("Dia do mês")}</Label>
                  <Input
                    id="tarefa-dia-do-mes"
                    type="number"
                    min={1}
                    max={31}
                    value={String(diaDoMes)}
                    onChange={(e) => setDiaDoMes(Number(e.target.value))}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("A tarefa volta todo mês nesse dia, no horário acima, no fuso da empresa.")}
                </p>
              </>
            ) : null}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="tarefa-prioridade">{t("Prioridade")}</Label>
              <Select
                value={prioridade}
                onValueChange={(v) => setPrioridade(v as PrioridadeDaTarefa)}
              >
                <SelectTrigger id="tarefa-prioridade">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="low">{t("Baixa")}</SelectItem>
                  <SelectItem value="medium">{t("Média")}</SelectItem>
                  <SelectItem value="high">{t("Alta")}</SelectItem>
                  <SelectItem value="urgent">{t("Urgente")}</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="tarefa-situacao">{t("Situação")}</Label>
              <Select value={situacao} onValueChange={(v) => setSituacao(v as SituacaoDaTarefa)}>
                <SelectTrigger id="tarefa-situacao">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="pending">{t("Pendente")}</SelectItem>
                  <SelectItem value="in_progress">{t("Em andamento")}</SelectItem>
                  <SelectItem value="done">{t("Concluída")}</SelectItem>
                  <SelectItem value="cancelled">{t("Cancelada")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="tarefa-responsavel">{t("Responsável")}</Label>
            <Select value={responsavel} onValueChange={setResponsavel}>
              <SelectTrigger id="tarefa-responsavel">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NINGUEM}>{t("Ninguém")}</SelectItem>
                {(membros.data ?? []).map((membro) => (
                  <SelectItem key={membro.user_id} value={membro.user_id}>
                    {membro.user_id === usuario.id
                      ? t("Eu")
                      : rotuloDoMembro(membro, t)}
                  </SelectItem>
                ))}
                {/* O responsável de hoje pode não estar mais na lista (saiu da
                    equipe): ele continua como opção para o Select não ficar em
                    branco, e quem abre vê que a tarefa tem dono. */}
                {responsavelInicial !== NINGUEM &&
                !(membros.data ?? []).some((m) => m.user_id === responsavelInicial) ? (
                  <SelectItem value={responsavelInicial}>
                    {responsavelInicial === usuario.id
                      ? t("Eu")
                      : membros.isSuccess
                        ? t("Fora da equipe")
                        : t("Carregando…")}
                  </SelectItem>
                ) : null}
              </SelectContent>
            </Select>
          </div>

          {erro ? (
            <p role="alert" className="rounded-md bg-destructive/10 p-2 text-xs font-medium text-destructive">
              {erro}
            </p>
          ) : null}

          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="ghost"
              disabled={salvando}
              onClick={() => aoMudarAbertura(false)}
            >
              {t("Cancelar")}
            </Button>
            <Button type="submit" disabled={salvando}>
              {salvando ? t("Salvando…") : t("Salvar")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
