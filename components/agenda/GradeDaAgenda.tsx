"use client";

import * as React from "react";

import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";

import {
  addDays,
  differenceInMinutes,
  format,
  isSameDay,
  isSameMonth,
  startOfWeek,
} from "date-fns";

import {
  PASSO_DA_CELULA_MIN,
  alvoDoArraste,
  celulaQueContem,
  horarioNaCelula,
  minutoSobY,
  paradaMaisProxima,
  paradaVizinha,
  paradasDoFim,
  publicadoVizinho,
  razaoDoBloco,
  razaoDoFim,
  type HorarioPublicado,
  type MotivoDaGradeTravada,
} from "@/lib/agenda/grade-interativa";
import { dividemQuemConduz } from "@/lib/agenda/responsaveis";
import { SEMANAS_NA_VISAO_DE_MES, primeiroDiaDaVisaoDeMes } from "@/lib/agenda/recorte-da-grade";
import type { FechamentoDaGrade } from "@/lib/agenda/fechamentos-na-grade";
import type { BloqueioDaGrade } from "@/lib/agenda/bloqueios-na-grade";
import { diaLocalISO, instanteDe, partesNoFuso } from "@/lib/agenda/fuso";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/i18n/useT";

import { corDaTrilha, fundoDaTrilha } from "./paleta";
import type { Agendamento, Pessoa, VisaoDaAgenda } from "./tipos";

/**
 * Altura de uma hora, em pixels. É a régua de toda a grade: posição e duração
 * de um bloco saem daqui, e o teste mede contra este número.
 *
 * 48px e não os 56px da linha de lista do produto: numa semana de trabalho de
 * 14 horas, 56 dá 784px de rolagem e o dia deixa de caber numa tela de notebook.
 * 48 mantém 12h visíveis em 1080p — e um agendamento de 30 minutos ainda tem
 * 24px, altura suficiente para uma linha de texto legível.
 */
const ALTURA_DA_HORA = 48;

/** A janela que a grade desenha. Fora dela, rola. */
const PRIMEIRA_HORA = 7;
const ULTIMA_HORA = 21;

const HORAS = Array.from({ length: ULTIMA_HORA - PRIMEIRA_HORA + 1 }, (_, i) => PRIMEIRA_HORA + i);

/**
 * O que transforma a grade de DESENHO em AGENDA.
 *
 * A prop inteira é opcional, e isto não é cortesia: a vitrine
 * (`/vitrine-agenda`) monta a mesma grade sem rota nenhuma por trás, e uma
 * grade que exigisse disponibilidade para renderizar deixaria de ser julgável
 * ali. Sem `interacao` a grade é exatamente o que era — só leitura.
 *
 * `horariosPorDia` vem da MESMA rota que o painel de marcação e o agente usam
 * (`GET /api/v1/agenda/horarios-livres`). A grade não recalcula jornada,
 * exceção nem buffer: ela posiciona a resposta. Ver o cabeçalho de
 * `lib/agenda/grade-interativa.ts` para o porquê disso ser uma barreira e não
 * uma preferência.
 */
export interface InteracaoDaGrade {
  /** `yyyy-MM-dd` → horários publicados naquele dia. */
  horariosPorDia: Record<string, HorarioPublicado[]>;
  /** Por que a grade inteira está travada, quando está. */
  motivo: MotivoDaGradeTravada | null;
  /** Duração do tipo escolhido — o tamanho do bloco que se está marcando. */
  duracaoMin: number;
  /** Clique num bloco livre. Recebe o instante PUBLICADO, nunca um calculado. */
  onMarcarEm: (instante: string) => void;
  /**
   * Um card foi solto (ou movido pelo teclado). `instante` nulo quer dizer que
   * o destino está fora da disponibilidade — quem recebe RECUSA e diz `razao`,
   * em vez de remarcar em silêncio ou aproximar para o horário mais perto.
   */
  onArrastarPara?: (entrada: { id: string; instante: string | null; razao: string }) => void;
  /**
   * A borda de baixo de um card foi puxada (ou ajustada pelo teclado) e solta
   * num fim DIFERENTE do original (#4450). `duracaoMin` nulo quer dizer que o
   * fim não pode ser gravado — quem recebe RECUSA e diz `razao`, sem escrever.
   * Ausente = a grade não oferece a borda.
   */
  onMudarDuracao?: (entrada: {
    id: string;
    duracaoMin: number | null;
    razao: string;
    /**
     * O compromisso COMO ELE ERA quando a prévia nasceu. A prévia do teclado
     * sobrevive a uma recarga da lista; sem isto, o `Enter` depois de um colega
     * mudar o início aplicaria a duração ao início NOVO, com a revisão nova.
     */
    base: { revision?: number; comeca: string; termina: string };
  }) => void;
  /**
   * O que OCUPA a agenda de cada responsável, para a prévia da borda — a lista
   * SEM o filtro de profissional. Com o Bruno isolado, o card em que ele é
   * convidado aparece, mas o compromisso seguinte da Ana (a responsável) não; a
   * prévia diria "pode" e o PATCH voltaria recusado. Ausente = `agendamentos`.
   */
  ocupacao?: Agendamento[];
}

/**
 * Onde a borda de baixo de um card está sendo proposta — o mesmo estado para
 * ponteiro e teclado, como `PropostaDeRemarcacao`.
 *
 * Os minutos contam da meia-noite do dia do INÍCIO, e o fim pode passar de
 * 1440: um compromisso que vira a noite tem o fim original como parada, e a
 * conta não pode dobrá-lo de volta para o começo do dia.
 */
interface PropostaDeDuracao {
  id: string;
  /** `yyyy-MM-dd` da coluna onde o card está — o fantasma é desenhado nela. */
  dia: string;
  inicioMin: number;
  /** A parada escolhida, em hora de PAREDE (minutos da régua desenhada). */
  fimMin: number;
  fimOriginalMin: number;
  /** ISO do início e do fim proposto — o rótulo sai deles, no fuso da grade. */
  comeca: string;
  termina: string;
  /**
   * A duração REAL, `termina - comeca`. Não é `fimMin - inicioMin`: na virada
   * do horário de verão a parede pula uma hora que o relógio não anda, e é este
   * número que vai para o PATCH.
   */
  duracaoMin: number;
  /** `""` quando o fim pode ser gravado; senão, a frase da recusa. */
  razao: string;
  /** O card de onde a prévia partiu — vai junto na entrega (ver `onMudarDuracao`). */
  base: { revision?: number; comeca: string; termina: string };
}

/** Onde um card arrastado está sendo proposto — o mesmo estado para ponteiro e teclado. */
interface PropostaDeRemarcacao {
  id: string;
  /** `yyyy-MM-dd` da coluna sob o ponteiro. */
  dia: string;
  /** Minuto do dia onde o fantasma é DESENHADO — já encaixado, quando encaixa. */
  minuto: number;
  /**
   * O minuto pedido, ANTES do encaixe.
   *
   * Os dois são diferentes de propósito: o desenho tem de mostrar onde o card
   * vai cair de verdade, e o próximo passo do teclado tem de partir de onde o
   * usuário pediu. Partir do encaixado é o que fazia a seta travar — somar meia
   * hora a um horário publicado empata entre ele e o seguinte, e o empate volta
   * para ele.
   */
  minutoBruto: number;
  /** O horário publicado que aceita, ou `null` — a proposta continua visível. */
  instante: string | null;
  razao: string;
}

/**
 * Minuto do dia de um INSTANTE, lido no fuso RESOLVIDO da agenda.
 *
 * ERA `d.getHours()` — o relógio do NAVEGADOR. Para quem abre o CRM num fuso
 * diferente da organização, o card do compromisso das 09:00 da clínica caía às
 * 09:00 do relógio dele, e a linha de "agora" apontava para a hora local. A
 * coordenada da grade é hora de parede da ORGANIZAÇÃO (issue #1362).
 *
 * Quando os dois fusos são o mesmo — a maioria, e o CI inteiro — `partesNoFuso`
 * devolve exatamente o que `getHours()` devolvia: a conversão é a identidade.
 */
function minutosDesdeOTopo(d: Date, fuso: string): number {
  const p = partesNoFuso(d, fuso);
  return (p.hora - PRIMEIRA_HORA) * 60 + p.minuto;
}

/** Minuto do dia SEM deslocar da primeira hora — o que o teclado e o arraste pedem. */
function minutoDoInstante(d: Date, fuso: string): number {
  const p = partesNoFuso(d, fuso);
  return p.hora * 60 + p.minuto;
}

/** Rótulo de hora de um INSTANTE na hora de parede do fuso resolvido. */
function rotuloHora(d: Date, fuso: string): string {
  const p = partesNoFuso(d, fuso);
  const dois = (n: number) => String(n).padStart(2, "0");
  return `${dois(p.hora)}:${dois(p.minuto)}`;
}

function pixelsDe(minutos: number): number {
  return (minutos / 60) * ALTURA_DA_HORA;
}

/**
 * A chave de um DIA DA GRADE.
 *
 * Estes `Date` não são instantes quaisquer: nascem de `ancoraLocalDoDia`, que
 * os coloca ao meio-dia do CALENDÁRIO que a grade quer desenhar. Ler a data
 * local deles devolve esse calendário, e é por isso que esta função não muda.
 * O fuso entra é quando o `Date` é um instante de verdade — `chaveDoDiaDoInstante`.
 */
function chaveDoDia(d: Date): string {
  return format(d, "yyyy-MM-dd");
}

/** A chave de um INSTANTE: o dia que ele cai NO FUSO DA ORGANIZAÇÃO. */
function chaveDoDiaDoInstante(instante: Date, fuso: string): string {
  return diaLocalISO(instante, fuso);
}

/**
 * O instante de parede de um minuto do dia.
 *
 * `setHours` e não aritmética sobre a meia-noite: somar minutos a um timestamp
 * atravessa a virada do horário de verão errado por uma hora, e o erro aparece
 * duas vezes por ano num único dia — que é o pior formato de defeito para
 * reproduzir.
 */
function instanteDoMinuto(dia: Date, minuto: number, fuso: string): Date {
  // O CALENDÁRIO do dia vem da data local dele (é assim que a grade o
  // construiu); a HORA DE PAREDE é montada no fuso da organização.
  // Defaults porque `split` devolve `string[]`, e desestruturar `number[]`
  // sem eles dá `number | undefined`. Um `Date` nunca chega aqui sem data, mas
  // o tipo não sabe — e `!` seria trocar uma mentura por outra.
  const [ano = 1970, mes = 1, d = 1] = format(dia, "yyyy-MM-dd").split("-").map(Number);
  return instanteDe({ ano, mes, dia: d, hora: Math.floor(minuto / 60), minuto: minuto % 60 }, fuso);
}

/** Os começos de célula que a camada de marcação desenha, em minutos do dia. */
const CELULAS = Array.from(
  { length: ((ULTIMA_HORA - PRIMEIRA_HORA + 1) * 60) / PASSO_DA_CELULA_MIN },
  (_, i) => PRIMEIRA_HORA * 60 + i * PASSO_DA_CELULA_MIN,
);

function diasDaSemanaDe(ancora: Date): Date[] {
  const inicio = startOfWeek(ancora, { weekStartsOn: 0 });
  return Array.from({ length: 7 }, (_, i) => addDays(inicio, i));
}

/**
 * Onde cada bloco cabe quando dois caem no mesmo horário.
 *
 * Sem isto o segundo agendamento das 16h desenha EM CIMA do primeiro e some da
 * tela — e o pior é que a agenda continua parecendo correta: quem olha vê um
 * compromisso onde há dois, e a única pista é que a pessoa some do dia. Numa
 * clínica com dois profissionais atendendo em paralelo esse é o caso normal,
 * não a exceção.
 *
 * O algoritmo é o de qualquer agenda: agrupa os que se encavalam (transitivo —
 * A com B e B com C põe os três no mesmo grupo, mesmo que A e C não se toquem),
 * dá a cada um a primeira coluna livre do grupo, e reparte a largura pelo
 * número de colunas que o grupo precisou.
 */
type Posicionado = { agendamento: Agendamento; coluna: number; colunas: number };

/**
 * O mesmo reparto, para qualquer coisa que ocupe uma FAIXA de tempo.
 *
 * O algoritmo nasceu para os compromissos; a faixa de bloqueio (serviço,
 * aparelho, agenda externa) tem o mesmo problema — três aparelhos fora no mesmo
 * dia desenham um em cima do outro e só o último aparece. A conta é uma só, e
 * cada chamador diz o que é começo e fim no seu eixo: milissegundos para o card,
 * minutos do dia para a faixa.
 */
function repartirEmFaixas<T>(
  itens: readonly T[],
  comecoDe: (t: T) => number,
  fimDe: (t: T) => number,
): Array<{ item: T; faixa: number; faixas: number }> {
  const ordenados = [...itens].sort((a, b) => comecoDe(a) - comecoDe(b));

  const resultado: Array<{ item: T; faixa: number; faixas: number }> = [];
  let grupo: Array<{ item: T; faixa: number }> = [];
  let fimDoGrupo = 0;

  const fecharGrupo = () => {
    if (grupo.length === 0) return;
    const faixas = Math.max(...grupo.map((g) => g.faixa)) + 1;
    for (const g of grupo) resultado.push({ ...g, faixas });
    grupo = [];
    fimDoGrupo = 0;
  };

  for (const item of ordenados) {
    const comeca = comecoDe(item);
    const termina = fimDe(item);
    // Começou depois de TUDO do grupo acabar: o grupo fechou.
    if (grupo.length > 0 && comeca >= fimDoGrupo) fecharGrupo();

    const ocupadas = new Set(grupo.filter((g) => fimDe(g.item) > comeca).map((g) => g.faixa));
    let faixa = 0;
    while (ocupadas.has(faixa)) faixa += 1;

    grupo.push({ item, faixa });
    fimDoGrupo = Math.max(fimDoGrupo, termina);
  }
  fecharGrupo();
  return resultado;
}

function repartirSobrepostos(agendamentos: Agendamento[]): Posicionado[] {
  return repartirEmFaixas(
    agendamentos,
    (a) => new Date(a.comeca).getTime(),
    (a) => new Date(a.termina).getTime(),
  ).map(({ item, faixa, faixas }) => ({ agendamento: item, coluna: faixa, colunas: faixas }));
}

/**
 * OS BLOCOS VAZIOS — a camada que faz a grade aceitar um clique.
 *
 * Um botão por meia hora, e cada um resolve a MESMA pergunta que o painel de
 * marcação resolve por dia: existe horário publicado aqui? Se existe, o botão
 * abre a marcação NAQUELE instante — o que a rota devolveu, não um que a tela
 * calculou. Se não existe, ele nasce `disabled` **e diz por quê**.
 *
 * ⚠️ O "diz por quê" é o ponto, e é dívida que esta tela já pagou uma vez.
 * `PainelDeMarcacao` apagava os dias por uma conta e explicava por outra, então
 * havia estado em que a grade travava em silêncio — 42 dias mortos, aviso
 * nenhum. Aqui a frase sai de `razaoDoBloco`, alimentada pela MESMA entrada que
 * desabilita o botão: por construção os dois não voltam a divergir.
 *
 * A razão vai no `aria-label` E no `title`, como o painel faz — e o motivo
 * global também aparece em TEXTO acima da grade, porque atributo de hover não
 * existe para quem usa toque, que é o dono de clínica no celular.
 */
function CamadaDeMarcacao({
  dia,
  agora,
  fuso,
  agendamentosDoDia,
  interacao,
}: {
  dia: Date;
  agora: Date;
  fuso: string;
  agendamentosDoDia: Agendamento[];
  interacao: InteracaoDaGrade;
}) {
  const t = useT();
  const localeDaData = useLocaleDeData();
  const chave = chaveDoDia(dia);
  const publicados = interacao.horariosPorDia[chave] ?? [];

  return (
    <>
      {CELULAS.map((minuto) => {
        const livre = horarioNaCelula(publicados, minuto, fuso);
        const inicio = instanteDoMinuto(dia, minuto, fuso);
        const fim = instanteDoMinuto(dia, minuto + PASSO_DA_CELULA_MIN, fuso);
        const ocupado = agendamentosDoDia.some(
          (a) =>
            a.situacao !== "cancelled" && new Date(a.comeca) < fim && new Date(a.termina) > inicio,
        );
        const passado = fim.getTime() <= agora.getTime();
        const rotulo = rotuloHora(inicio, fuso);
        const razao = t(razaoDoBloco({ motivo: interacao.motivo, ocupado, passado }));

        return (
          <button
            key={minuto}
            type="button"
            data-testid={`bloco-${chave}-${rotulo}`}
            data-livre={livre !== null}
            disabled={livre === null}
            aria-label={
              livre
                ? t("Marcar às {hora} de {data}")
                    .replace("{hora}", livre.rotulo)
                    .replace("{data}", format(dia, t("d 'de' MMMM"), { locale: localeDaData }))
                : t("{data} às {hora} — {motivo}")
                    .replace("{data}", format(dia, t("d 'de' MMMM"), { locale: localeDaData }))
                    .replace("{hora}", rotulo)
                    .replace("{motivo}", razao)
            }
            title={livre ? undefined : razao}
            onClick={livre ? () => interacao.onMarcarEm(livre.instante) : undefined}
            className={cn(
              "absolute inset-x-0 z-0 transition-colors duration-fast ease-out",
              "focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-500",
              livre
                ? "cursor-pointer hover:bg-accent-soft"
                : // Sem cor de bloqueio: pintar o vazio indisponível encheria a
                  // grade de faixas cinzas e faria o que ESTÁ livre desaparecer
                  // no meio. O sinal fica na ausência de resposta ao passar o
                  // mouse, no cursor e no motivo escrito.
                  "cursor-default",
            )}
            style={{
              top: pixelsDe(minuto - PRIMEIRA_HORA * 60),
              height: pixelsDe(PASSO_DA_CELULA_MIN),
            }}
          />
        );
      })}
    </>
  );
}

/**
 * O pedaço de um fechamento que cai NESTE dia, em minutos do dia (`0..1440`), no
 * fuso da grade.
 *
 * O fechamento chega em INSTANTES, já convertidos no fuso da jornada da pessoa
 * (`lib/agenda/fechamentos-na-grade.ts`) — a grade não sabe que fuso é esse e
 * não precisa saber. Aqui ele é só recortado pelas bordas do dia, como um
 * compromisso seria: num fuso diferente do da organização um "dia todo" pode
 * atravessar a meia-noite da grade e virar dois pedaços, um em cada coluna.
 */
function trechoNoDia(
  f: { comeca: string; termina: string },
  dia: Date,
  fuso: string,
): { de: number; ate: number } | null {
  const inicioDoDia = instanteDoMinuto(dia, 0, fuso).getTime();
  const inicioDoSeguinte = instanteDoMinuto(addDays(dia, 1), 0, fuso).getTime();
  const comeca = new Date(f.comeca).getTime();
  const termina = new Date(f.termina).getTime();
  if (!(termina > inicioDoDia && comeca < inicioDoSeguinte)) return null;
  const de = comeca <= inicioDoDia ? 0 : minutoDoInstante(new Date(comeca), fuso);
  const ate = termina >= inicioDoSeguinte ? 24 * 60 : minutoDoInstante(new Date(termina), fuso);
  return ate > de ? { de, ate } : null;
}

/** "14:00–15:30", ou "o dia todo" quando o trecho cobre o dia inteiro da grade. */
function rotuloDoTrecho(trecho: { de: number; ate: number }, t: (s: string) => string): string {
  if (trecho.de === 0 && trecho.ate === 24 * 60) return t("o dia todo");
  const hhmm = (m: number) =>
    `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return `${hhmm(trecho.de)}–${hhmm(trecho.ate)}`;
}

/**
 * Hachura NEUTRA, com traço fino: diz "aqui não tem atendimento" sem parecer um
 * compromisso (que tem fundo de trilha) nem a ocupação do Google (hachura larga,
 * de bloco). Só tokens: o tema escuro troca as cores sem regra própria.
 */
const HACHURA_DO_FECHAMENTO =
  "repeating-linear-gradient(135deg, var(--color-border) 0 1px, transparent 1px 7px), var(--color-surface-elevated)";

/**
 * A FAIXA FECHADA — o "Dias fora da rotina" desenhado na própria grade.
 *
 * Até aqui o fechamento só existia na lista das configurações e na AUSÊNCIA de
 * horários: o dono fechava 14h–15h e a grade mostrava o mesmo vazio de sempre,
 * sem nada que dissesse que aquele vazio era escolha dele (pedido real numa
 * instalação em 02/11/2026: "isso aparece marcado com alguma cor?").
 *
 * ⚠️ NÃO INTERCEPTA O PONTEIRO. Os horários fechados já nascem desabilitados na
 * camada de marcação (quem decide é a rota de horários livres, que conhece o
 * fechamento); a faixa é só leitura por cima deles, e um card que caia ali —
 * marcado antes do fechamento — continua clicável por cima dela.
 *
 * O comentário de `CamadaDeMarcacao` recusa pintar o vazio indisponível, e esta
 * faixa não o contradiz: ela não pinta TODO horário sem oferta (fora da
 * jornada, aviso mínimo, lotado), só o que alguém fechou de propósito — poucos
 * trechos, cada um com nome.
 */
function FaixaFechada({
  fechamento,
  trecho,
  pessoa,
  mostrarQuem,
}: {
  fechamento: FechamentoDaGrade;
  trecho: { de: number; ate: number };
  pessoa: Pessoa | undefined;
  /** Com duas pessoas ou mais na grade, a faixa diz DE QUEM é o fechamento. */
  mostrarQuem: boolean;
}) {
  const t = useT();
  const topo = Math.max(trecho.de, PRIMEIRA_HORA * 60);
  const fim = Math.min(trecho.ate, (ULTIMA_HORA + 1) * 60);
  // Fechamento todo fora da janela desenhada (22h–23h, por exemplo): não há
  // onde pô-lo, e uma faixa de altura zero só confundiria o teste e o leitor.
  if (fim <= topo) return null;
  const texto = [t("Fechado"), mostrarQuem ? pessoa?.nome : null, fechamento.motivo]
    .filter(Boolean)
    .join(" · ");

  return (
    <div
      data-testid={`fechamento-${fechamento.id}`}
      data-responsavel={fechamento.responsavelId}
      className="pointer-events-none absolute inset-x-0 overflow-hidden border-y border-border px-1.5 py-0.5"
      style={{
        top: pixelsDe(topo - PRIMEIRA_HORA * 60),
        height: pixelsDe(fim - topo),
        background: HACHURA_DO_FECHAMENTO,
      }}
    >
      {mostrarQuem && pessoa && (
        <span
          aria-hidden
          className="absolute inset-y-0 left-0 w-[3px]"
          style={{ backgroundColor: corDaTrilha(pessoa.trilha) }}
        />
      )}
      <span className="ml-1 block truncate text-[10px] leading-4 font-semibold text-text-muted">
        {texto}
        <span className="sr-only"> · {rotuloDoTrecho(trecho, t)}</span>
      </span>
    </div>
  );
}

/**
 * A FAIXA DO QUE ESTÁ FORA — bloqueio de serviço, de aparelho e agenda externa.
 *
 * ─── O que ela resolve ─────────────────────────────────────────────────────
 *
 * Clínica que loca aparelhos: no dia da locação a profissional atende todo o
 * resto, mas aquele serviço não existe. O motor já recusava (IA e painel), a
 * grade mostrava o dia livre, e a equipe só descobria ao tentar marcar. A faixa
 * é a MESMA leitura do motor (`fn_agenda_bloqueios_do_servico`), desenhada onde
 * se planeja a semana.
 *
 * ─── Como ela se distingue do dia fechado da PESSOA ────────────────────────
 *
 * `FaixaFechada` diz "Fechado · Ana · Banco": a pessoa não atende. Esta diz
 * "Indisponível · Laser CO2 · Manutenção": o serviço/o aparelho não está lá, e
 * a pessoa continua atendendo o resto. Três sinais, de propósito redundantes:
 * a palavra ("Indisponível" ≠ "Fechado"), a hachura a 45° em tom de aviso (a do
 * fechamento é neutra e a 135°) e a borda esquerda de 2px, que ocupa o lugar do
 * filete colorido que identifica a pessoa.
 *
 * ⚠️ `pointer-events-none`, como a faixa fechada: marcar os OUTROS serviços no
 * mesmo horário continua possível — é exatamente o caso de uso (o laser saiu, a
 * limpeza de pele não).
 */
const HACHURA_DO_BLOQUEIO =
  "repeating-linear-gradient(45deg, var(--color-warning) 0 1px, transparent 1px 7px), var(--color-warning-bg)";

/**
 * O texto da faixa: `Indisponível · <serviço ou aparelho> · <motivo | agenda>`.
 *
 * O motivo é do operador e vai como está (nunca traduzido). No caso da agenda
 * externa não há motivo: o que nomeia a origem é o NOME DA AGENDA — nunca o
 * título do evento, que é de terceiro e não entra nesta tela (migration 0261).
 */
function textoDoBloqueio(b: BloqueioDaGrade, t: (s: string) => string): string {
  return [t("Indisponível"), b.nome, b.motivo ?? b.fonte].filter(Boolean).join(" · ");
}

function FaixaDeBloqueio({
  bloqueio,
  trecho,
  faixa,
  faixas,
}: {
  bloqueio: BloqueioDaGrade;
  trecho: { de: number; ate: number };
  /** A coluna horizontal quando dois bloqueios se sobrepõem no mesmo dia. */
  faixa: number;
  faixas: number;
}) {
  const t = useT();
  const topo = Math.max(trecho.de, PRIMEIRA_HORA * 60);
  const fim = Math.min(trecho.ate, (ULTIMA_HORA + 1) * 60);
  // Todo fora da janela desenhada: não há onde pôr, e altura zero só confundiria.
  if (fim <= topo) return null;
  const largura = 100 / faixas;
  const texto = textoDoBloqueio(bloqueio, t);

  return (
    <div
      data-testid={`bloqueio-${bloqueio.id}`}
      data-tipo={bloqueio.tipo}
      title={texto}
      className="pointer-events-none absolute overflow-hidden rounded-sm border-l-2 border-warning px-1.5 py-0.5"
      style={{
        top: pixelsDe(topo - PRIMEIRA_HORA * 60),
        height: pixelsDe(fim - topo),
        left: `${faixa * largura}%`,
        width: `${largura}%`,
        background: HACHURA_DO_BLOQUEIO,
      }}
    >
      <span className="ml-1 block truncate text-[10px] leading-4 font-semibold text-warning">
        {texto}
        <span className="sr-only"> · {rotuloDoTrecho(trecho, t)}</span>
      </span>
    </div>
  );
}

/**
 * O bloco de um agendamento dentro de um dia.
 *
 * A faixa lateral tem 3px, e não os 2px do card do funil, porque ali a cor diz
 * *estado* (informação secundária, ao lado de um título de duas linhas) e aqui
 * ela diz *de quem é* — que é o que se lê primeiro num bloco de 24px de altura,
 * antes de qualquer texto.
 */
function BlocoDeAgendamento({
  agendamento,
  pessoa,
  convidados = [],
  conduzem = [],
  onAbrir,
  fuso,
  coluna,
  colunas,
  arraste,
  borda,
}: {
  agendamento: Agendamento;
  pessoa: Pessoa | undefined;
  /**
   * QUEM MAIS FOI CONVIDADO (#4006) — pessoas da equipe, resolvidas pelo pai.
   *
   * O card responde de quem é o bloco (a faixa) e com quem é o atendimento (a
   * segunda linha); sem esta linha, o compromisso em que a pessoa foi convidada
   * era indistinguível de um compromisso dela. Vem como `Pessoa[]` já filtrada:
   * id de quem saiu da equipe não vira nome inventado nem quebra o card.
   */
  convidados?: Pessoa[];
  /** Quem conduz junto com o principal (#3067), com a mesma filtragem dos convidados. */
  conduzem?: Pessoa[];
  onAbrir?: (id: string) => void;
  fuso: string;
  coluna: number;
  colunas: number;
  /**
   * O gesto de remarcar — ponteiro e teclado pelo MESMO caminho.
   *
   * Drag-and-drop puro exclui quem usa teclado, e a saída aqui não é uma
   * segunda funcionalidade: `Alt+↑/↓` alimenta a mesma proposta que o arraste
   * alimenta, e `Enter` a consuma pelo mesmo `onArrastarPara`. Dois gestos, um
   * mecanismo — o que impede o caminho por teclado de apodrecer é ele não ter
   * código próprio para apodrecer.
   */
  arraste?: {
    /** Este card está com uma proposta aberta. */
    ativo: boolean;
    aoApontar: (e: React.PointerEvent<HTMLButtonElement>, a: Agendamento) => void;
    aoTeclar: (e: React.KeyboardEvent<HTMLButtonElement>, a: Agendamento) => void;
    /** Houve arraste de verdade: o clique que vem a seguir não deve abrir nada. */
    moveu: () => boolean;
  };
  /**
   * A BORDA DE BAIXO (#4450) — presente só quando ESTE card pode mudar de
   * duração (ver `podeMudarDuracao` na grade). Ausente, não há alça: prometer o
   * gesto num serviço, num desfecho já registrado ou num dia que acabou seria o
   * controle decorativo de novo.
   */
  borda?: {
    /** Este card está com uma proposta de duração aberta. */
    ativo: boolean;
    aoApontar: (e: React.PointerEvent<HTMLSpanElement>, a: Agendamento) => void;
    aoTeclar: (e: React.KeyboardEvent<HTMLButtonElement>, a: Agendamento) => void;
    moveu: () => boolean;
  };
}) {
  const t = useT();
  const comeca = new Date(agendamento.comeca);
  const termina = new Date(agendamento.termina);
  const duracao = Math.max(differenceInMinutes(termina, comeca), 15);
  const trilha = pessoa?.trilha ?? 1;
  const doGoogle = agendamento.origem === "google_sync";
  const cancelado = agendamento.situacao === "cancelled";

  return (
    <button
      type="button"
      data-testid={`agendamento-${agendamento.id}`}
      data-origem={agendamento.origem}
      data-trilha={trilha}
      data-situacao={agendamento.situacao}
      data-colunas={colunas}
      data-coluna={coluna}
      // Ocupação do Google não abre: não há o que editar deste lado. Deixar o
      // clique disponível prometeria uma ação que não existe — o defeito do
      // "controle decorativo" que esta base já pagou uma vez.
      disabled={doGoogle}
      data-arrastavel={arraste !== undefined && !doGoogle && !cancelado}
      data-arrastando={arraste?.ativo === true}
      // ⚠️ O CLIQUE QUE FECHA UM ARRASTE NÃO ABRE O COMPROMISSO.
      //
      // `pointerup` dispara `click` logo em seguida, sempre. Sem esta guarda,
      // arrastar um card para outro horário abriria o painel de remarcação por
      // cima da confirmação que o arraste acabou de pedir — duas perguntas na
      // tela ao mesmo tempo, e a de baixo é a que o usuário pediu.
      onClick={
        doGoogle
          ? undefined
          : () => {
              if (!arraste?.moveu() && !borda?.moveu()) onAbrir?.(agendamento.id);
            }
      }
      onPointerDown={
        arraste && !doGoogle && !cancelado ? (e) => arraste.aoApontar(e, agendamento) : undefined
      }
      onKeyDown={
        (arraste || borda) && !doGoogle && !cancelado
          ? (e) => (borda ?? arraste)?.aoTeclar(e, agendamento)
          : undefined
      }
      // "com" nesta tela significa QUEM SERÁ ATENDIDO — é o vocabulário do
      // próprio subtítulo ("O que está marcado, com quem, e quem atende"). O
      // rótulo dizia `, com ${pessoa.nome}`, que é o ATENDENTE: quem usa leitor
      // de tela ouvia os dois papéis trocados, e o card visual não desmente
      // porque em compromisso de 30min ele nem mostra o contato.
      // `titulo` é DADO DO OPERADOR — a rota grava `title ?? tipo.name`, e
      // `tipo.name` é o nome que ele cadastrou em Tipos de agendamento. Passá-lo
      // por `t()` fazia "Retorno" virar "Seguimiento" na leitura de tela.
      aria-label={`${agendamento.titulo}, ${rotuloHora(comeca, fuso)} ${t("às")} ${rotuloHora(termina, fuso)}${
        agendamento.quemSeraAtendido ? `, ${t("com")} ${agendamento.quemSeraAtendido}` : ""
      }${pessoa ? `, ${t("atendido por")} ${pessoa.nome}` : ""}${
        // Quem conduz junto e a equipe entram no rótulo SEMPRE, inclusive no
        // compromisso curto em que a linha visível não cabe: é a única pista de
        // que este bloco não é só do responsável para quem lê a agenda com leitor
        // de tela (#4006, #3067).
        conduzem.length > 0 ? `, ${t("conduz com")} ${conduzem.map((p) => p.nome).join(", ")}` : ""
      }${
        convidados.length > 0
          ? `, ${t("com a equipe")} ${convidados.map((p) => p.nome).join(", ")}`
          : ""
      }${doGoogle ? `, ${t("ocupado na agenda externa")}` : ""}`}
      className={cn(
        "group absolute flex flex-col items-start overflow-hidden rounded-sm px-1.5 py-0.5 text-left",
        "border border-border/60 transition-colors duration-fast ease-out",
        doGoogle ? "cursor-default" : "cursor-pointer hover:border-border-strong",
        // `grab` só quando remarcar é possível: o cursor é a única pista de que
        // o card se move, e prometê-la num card que não se move (ocupação do
        // Google, compromisso cancelado) é o controle decorativo de novo.
        arraste && !doGoogle && !cancelado && "cursor-grab touch-none active:cursor-grabbing",
        // ⚠️ CANCELADO NÃO INTERCEPTA O PONTEIRO — e isto é conserto de produto,
        // achado pela spec em tela.
        //
        // O card é `absolute` e fica por cima da camada de blocos vazios.
        // Cancelar DEVOLVE o horário (`cancelled` está em `SITUACOES_QUE_LIBERAM`,
        // e a rota volta a oferecê-lo), então o bloco embaixo nasce clicável — e
        // o clique morria no card cancelado. Medido: `locator.click` esperando
        // 150s porque `<button data-situacao="cancelled">` recebia o evento
        // "from" o bloco livre. Numa clínica com uma semana de cancelamentos, o
        // horário reaberto vira inalcançável pela grade.
        //
        // O card continua VISÍVEL — ele é a memória do que houve ali, e some-lo
        // faria o horário parecer que nunca teve nada. O que ele perde é o
        // clique, que já existe na aba "Cancelados" do histórico logo acima. A
        // ação viva naquele espaço é marcar; o cancelado é registro.
        cancelado && "pointer-events-none opacity-55",
        // Enquanto a proposta está aberta o card original esmaece e o fantasma
        // mostra onde ele cairia. Sumir com o original faria perder a
        // referência de onde ele estava — que é o que se desfaz ao cancelar.
        (arraste?.ativo || borda?.ativo) && "opacity-40",
      )}
      style={{
        top: pixelsDe(minutosDesdeOTopo(comeca, fuso)),
        height: Math.max(pixelsDe(duracao) - 2, 18),
        // `calc` em vez de porcentagem crua para os 2px de respiro entre
        // colunas vizinhas não saírem da largura útil de cada bloco.
        left: `calc(${(coluna / colunas) * 100}% + 2px)`,
        width: `calc(${(1 / colunas) * 100}% - 4px)`,
        background: doGoogle
          ? // Hachura: diz "ocupado" sem fingir que é um agendamento nosso. A cor
            // é neutra de propósito — a agenda de fora não pertence a ninguém da
            // equipe, então não recebe trilha.
            "repeating-linear-gradient(135deg, var(--color-surface-elevated) 0 6px, var(--color-surface) 6px 12px)"
          : fundoDaTrilha(trilha),
        opacity: doGoogle ? 0.75 : undefined,
      }}
    >
      <span
        aria-hidden
        data-testid={`faixa-${agendamento.id}`}
        className="absolute inset-y-0 left-0 w-[3px] rounded-l-sm"
        style={{ backgroundColor: doGoogle ? "var(--color-border-strong)" : corDaTrilha(trilha) }}
      />
      <span className="ml-1 truncate text-[11px] leading-4 font-semibold text-text">
        {agendamento.titulo}
      </span>
      {duracao >= 45 && (
        <span className="ml-1 truncate text-[10px] leading-3 text-text-muted tabular-nums">
          {rotuloHora(comeca, fuso)}
          {agendamento.quemSeraAtendido ? ` · ${agendamento.quemSeraAtendido}` : ""}
        </span>
      )}
      {conduzem.length > 0 && duracao >= 60 && (
        <span
          data-testid={`responsaveis-do-compromisso-${agendamento.id}`}
          className="ml-1 truncate text-[10px] leading-3 text-text-muted"
        >
          {t("Conduz com:")} {conduzem.map((p) => p.nome).join(", ")}
        </span>
      )}
      {convidados.length > 0 && duracao >= (conduzem.length > 0 ? 75 : 60) && (
        /* 60min = 48px: cabe a terceira linha (16 + 12 + 12 + padding). Abaixo
           disso o `overflow-hidden` do card cortaria o nome ao meio, e um nome
           cortado é pior que nenhum — o rótulo acessível leva a lista inteira.
           Com quem conduz também presente, sobe para 75 min: a linha de quem
           conduz tem prioridade e a de convidados só cabe num card mais largo. */
        <span
          data-testid={`convidados-do-compromisso-${agendamento.id}`}
          className="ml-1 truncate text-[10px] leading-3 text-text-muted"
        >
          {t("Com a equipe:")} {convidados.map((p) => p.nome).join(", ")}
        </span>
      )}
      {borda && (
        /* A ALÇA DA BORDA DE BAIXO (#4450). Só mouse, trackpad e caneta: o
           DEDO segue arrastando o card inteiro, como sempre (a decisão de não
           mexer no toque está no PR). Ela aparece quando HÁ um ponteiro fino
           (`any-pointer`, não o principal: um tablet com mouse tem o toque como
           principal), e o `pointerType` decide no `pointerdown` — o dedo cai no
           arraste de sempre. */
        <span
          aria-hidden
          data-testid={`alca-duracao-${agendamento.id}`}
          title={t("Arraste para mudar a duração")}
          onPointerDown={(e) => borda.aoApontar(e, agendamento)}
          onClick={(e) => {
            if (borda.moveu()) e.stopPropagation();
          }}
          className="absolute inset-x-0 bottom-0 z-10 hidden h-2 cursor-ns-resize items-end justify-center any-pointer-fine:flex"
        >
          <span className="mb-px h-0.5 w-6 rounded-full bg-transparent transition-colors duration-fast group-hover:bg-text-muted/60" />
        </span>
      )}
    </button>
  );
}

/** A régua do agora — a linha que faz a tela parecer viva em vez de impressa. */
function ReguaDoAgora({ agora, fuso }: { agora: Date; fuso: string }) {
  const minutos = minutosDesdeOTopo(agora, fuso);
  if (minutos < 0 || minutos > (ULTIMA_HORA - PRIMEIRA_HORA + 1) * 60) return null;
  return (
    <div
      data-testid="regua-do-agora"
      aria-hidden
      className="pointer-events-none absolute inset-x-0 z-10 flex items-center"
      style={{ top: pixelsDe(minutos) }}
    >
      {/* Vermelho, e não a accent: a accent é trocável pelo revendedor e além
          disso é a cor de "nosso", não de "agora". Vermelho para a linha do
          instante é convenção de calendário há vinte anos — aqui no tom terroso
          do produto (`--color-error`), não no vermelho puro que a doutrina bane. */}
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-error" />
      <span className="h-px flex-1 bg-error" />
    </div>
  );
}

function ColunaDeHoras() {
  const t = useT();
  return (
    <div className="w-12 shrink-0 border-r border-border select-none" aria-hidden>
      <div className="h-8 border-b border-border" />
      {HORAS.map((h) => (
        <div
          key={h}
          className="relative border-b border-border/50 text-right"
          style={{ height: ALTURA_DA_HORA }}
        >
          <span className="absolute -top-1.5 right-1 text-[10px] text-text-subtle tabular-nums">
            {t("{hora}h").replace("{hora}", String(h).padStart(2, "0"))}
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * ONDE O CARD VAI CAIR — o fantasma.
 *
 * Ele existe porque o arraste precisa responder à pergunta "para que horário?"
 * ANTES de consumar, e um card que só acompanha o ponteiro responde "para onde
 * o seu dedo está", que não é a mesma coisa: o instante de destino é encaixado
 * na disponibilidade publicada, e o encaixe é justamente o que o usuário não
 * consegue prever olhando o cursor.
 *
 * Ele também é o que dá ao gesto uma versão INVÁLIDA visível: solto fora da
 * disponibilidade, o fantasma aparece em vermelho com o motivo, em vez de o
 * card simplesmente voltar sem explicação.
 */
function FantasmaDoArraste({
  proposta,
  duracaoMin,
  fuso,
}: {
  proposta: PropostaDeRemarcacao;
  duracaoMin: number;
  fuso: string;
}) {
  const t = useT();
  const valido = proposta.instante !== null;
  return (
    <div
      data-testid="fantasma-do-arraste"
      data-instante={proposta.instante ?? ""}
      data-valido={valido}
      aria-hidden
      className={cn(
        "pointer-events-none absolute inset-x-0.5 z-20 rounded-sm border-2 border-dashed px-1.5 py-0.5",
        valido ? "border-accent bg-accent-soft" : "border-error bg-error-bg",
      )}
      style={{
        top: pixelsDe(proposta.minuto - PRIMEIRA_HORA * 60),
        height: Math.max(pixelsDe(duracaoMin) - 2, 18),
      }}
    >
      <span className="truncate text-[10px] leading-4 font-semibold text-text">
        {valido ? rotuloHora(new Date(proposta.instante!), fuso) : t(proposta.razao)}
      </span>
    </div>
  );
}

/**
 * O NOVO TAMANHO, antes de gravar — o fantasma da borda (#4450).
 *
 * Mesma linguagem do fantasma do arraste: tracejado na accent quando pode,
 * no erro com o motivo quando não pode. O rótulo diz o intervalo e a conta em
 * minutos, porque é isso que a pessoa está decidindo — "até que horas" e
 * "quanto tempo" — e o encaixe de 15 em 15 não é visível só pelo ponteiro.
 */
function FantasmaDaDuracao({ proposta, fuso }: { proposta: PropostaDeDuracao; fuso: string }) {
  const t = useT();
  const valido = proposta.razao === "";
  const minutos = proposta.duracaoMin;
  return (
    <div
      data-testid="fantasma-da-duracao"
      data-valido={valido}
      data-duracao={minutos}
      aria-hidden
      className={cn(
        "pointer-events-none absolute inset-x-0.5 z-20 rounded-sm border-2 border-dashed px-1.5 py-0.5",
        valido ? "border-accent bg-accent-soft" : "border-error bg-error-bg",
      )}
      style={{
        top: pixelsDe(proposta.inicioMin - PRIMEIRA_HORA * 60),
        height: Math.max(pixelsDe(proposta.fimMin - proposta.inicioMin) - 2, 18),
      }}
    >
      <span
        className={cn(
          "block text-[10px] leading-4 font-semibold text-text tabular-nums",
          // O motivo da recusa QUEBRA a linha em vez de cortar: na semana a
          // coluna é estreita, e é lendo o motivo que se ajusta o gesto.
          valido ? "truncate" : "break-words whitespace-normal",
        )}
      >
        {textoDaPropostaDeDuracao(proposta, fuso, t)}
      </span>
    </div>
  );
}

/** O que a prévia diz — o mesmo texto no desenho e no anúncio do leitor de tela. */
function textoDaPropostaDeDuracao(
  proposta: PropostaDeDuracao,
  fuso: string,
  t: (s: string) => string,
): string {
  return proposta.razao === ""
    ? `${rotuloHora(new Date(proposta.comeca), fuso)}–${rotuloHora(new Date(proposta.termina), fuso)} · ${proposta.duracaoMin} min`
    : t(proposta.razao);
}

/** Dias de calendário entre duas chaves `yyyy-MM-dd` — sem fuso, só calendário. */
function diasEntre(de: string, ate: string): number {
  const utc = (k: string) => {
    const [a = 1970, m = 1, d = 1] = k.split("-").map(Number);
    return Date.UTC(a, m - 1, d);
  };
  return Math.round((utc(ate) - utc(de)) / 86_400_000);
}

/**
 * As faixas de bloqueio que caem NESTE dia, já repartidas quando se sobrepõem.
 *
 * O recorte por dia é o mesmo de `trechoNoDia` (o bloqueio que atravessa a
 * meia-noite vira um pedaço em cada coluna), e o reparto é o mesmo dos
 * compromissos — dois aparelhos fora no mesmo horário viram duas faixas lado a
 * lado em vez de uma esconder a outra.
 */
function faixasDeBloqueioDoDia(
  bloqueios: readonly BloqueioDaGrade[],
  dia: Date,
  fuso: string,
): Array<{
  item: { bloqueio: BloqueioDaGrade; trecho: { de: number; ate: number } };
  faixa: number;
  faixas: number;
}> {
  const trechos = bloqueios.flatMap((bloqueio) => {
    const trecho = trechoNoDia(bloqueio, dia, fuso);
    return trecho ? [{ bloqueio, trecho, de: trecho.de, ate: trecho.ate }] : [];
  });
  return repartirEmFaixas(
    trechos,
    (t) => t.de,
    (t) => t.ate,
  );
}

function ColunaDeDia({
  dia,
  agora,
  fuso,
  agendamentos,
  fechamentos,
  bloqueios = [],
  pessoas,
  onAbrir,
  destacado,
  soNoDesktop,
  interacao,
  proposta,
  arrasteDoCard,
  propostaDeDuracao,
  bordaDoCard,
}: {
  dia: Date;
  agora: Date;
  fuso: string;
  agendamentos: Agendamento[];
  fechamentos: FechamentoDaGrade[];
  /** O que trava um serviço sem travar a pessoa — ausente = nenhum (a vitrine). */
  bloqueios?: BloqueioDaGrade[];
  pessoas: Pessoa[];
  onAbrir?: (id: string) => void;
  destacado: boolean;
  /**
   * Some abaixo de `md`. Na semana, o celular mostra UM dia por vez: sete
   * colunas em 360px dão ~44px cada, e a célula de meia hora vira um alvo de
   * ~44x24 — errar o toque passa a ser o caso comum, não a exceção. Com uma
   * coluna só, o mesmo alvo fica com a largura inteira da tela.
   */
  soNoDesktop?: boolean;
  interacao?: InteracaoDaGrade;
  proposta?: PropostaDeRemarcacao | null;
  arrasteDoCard?: {
    aoApontar: (e: React.PointerEvent<HTMLButtonElement>, a: Agendamento) => void;
    aoTeclar: (e: React.KeyboardEvent<HTMLButtonElement>, a: Agendamento) => void;
    moveu: () => boolean;
  };
  propostaDeDuracao?: PropostaDeDuracao | null;
  bordaDoCard?: {
    pode: (a: Agendamento) => boolean;
    aoApontar: (e: React.PointerEvent<HTMLSpanElement>, a: Agendamento) => void;
    aoTeclar: (e: React.KeyboardEvent<HTMLButtonElement>, a: Agendamento) => void;
    moveu: () => boolean;
  };
}) {
  const localeDaData = useLocaleDeData();
  const doDia = agendamentos.filter(
    (c) => chaveDoDiaDoInstante(new Date(c.comeca), fuso) === chaveDoDia(dia),
  );
  // "Hoje" é o dia da ORGANIZAÇÃO, não o do navegador: a mesma data marca
  // colunas diferentes em cada lado do mundo.
  const ehHoje = chaveDoDia(dia) === chaveDoDiaDoInstante(agora, fuso);

  return (
    <div
      data-testid={`coluna-dia-${format(dia, "yyyy-MM-dd")}`}
      className={cn(
        "relative min-w-0 flex-1 border-r border-border last:border-r-0",
        soNoDesktop && "max-md:hidden",
        destacado && "bg-surface-elevated/40",
      )}
    >
      <div
        className={cn(
          "sticky top-0 z-20 flex h-8 items-center justify-center gap-1.5 border-b border-border bg-surface px-2",
        )}
      >
        <span className="truncate text-[11px] font-semibold tracking-wide text-text-muted uppercase">
          {format(dia, "EEE", { locale: localeDaData }).replace(".", "")}
        </span>
        <span
          className={cn(
            "flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11px] tabular-nums",
            ehHoje ? "bg-accent font-semibold text-accent-foreground" : "text-text",
          )}
        >
          {format(dia, "d")}
        </span>
      </div>

      <div
        className="relative"
        // O ALVO DO ARRASTE, e ele é lido por GEOMETRIA e não por hit-testing.
        //
        // `document.elementFromPoint` devolveria o card arrastado ou o fantasma
        // conforme a ordem de pintura, e o `setPointerCapture` desliga o hit
        // test de qualquer forma. Comparar `getBoundingClientRect()` de cada
        // corpo de dia é determinístico e independe do que está desenhado por
        // cima — que é exatamente o que muda durante um arraste.
        data-corpo-do-dia={chaveDoDia(dia)}
        style={{ height: HORAS.length * ALTURA_DA_HORA }}
      >
        {HORAS.map((h) => (
          <div key={h} className="border-b border-border/50" style={{ height: ALTURA_DA_HORA }} />
        ))}
        {interacao && (
          <CamadaDeMarcacao
            dia={dia}
            agora={agora}
            fuso={fuso}
            agendamentosDoDia={doDia}
            interacao={interacao}
          />
        )}
        {/* Depois da camada de marcação e ANTES dos cards: a faixa cobre os
            blocos (já desabilitados) e fica por baixo do que está marcado. */}
        {fechamentos.map((f) => {
          const trecho = trechoNoDia(f, dia, fuso);
          return trecho ? (
            <FaixaFechada
              key={f.id}
              fechamento={f}
              trecho={trecho}
              pessoa={pessoas.find((p) => p.id === f.responsavelId)}
              mostrarQuem={pessoas.length > 1}
            />
          ) : null;
        })}
        {/* DEPOIS das faixas fechadas e ANTES dos cards, pela mesma razão: o que
            está bloqueado é estado do dia; um card que caia ali continua por cima
            e clicável. */}
        {faixasDeBloqueioDoDia(bloqueios, dia, fuso).map(({ item, faixa, faixas }) => (
          <FaixaDeBloqueio
            key={item.bloqueio.id}
            bloqueio={item.bloqueio}
            trecho={item.trecho}
            faixa={faixa}
            faixas={faixas}
          />
        ))}
        {repartirSobrepostos(doDia).map(({ agendamento, coluna, colunas }) => (
          <BlocoDeAgendamento
            key={agendamento.id}
            agendamento={agendamento}
            pessoa={pessoas.find((p) => p.id === agendamento.responsavelId)}
            convidados={(agendamento.convidadosDaEquipe ?? [])
              .map((id) => pessoas.find((p) => p.id === id))
              .filter((p): p is Pessoa => p !== undefined)}
            conduzem={(agendamento.responsaveis ?? [])
              .map((id) => pessoas.find((p) => p.id === id))
              .filter((p): p is Pessoa => p !== undefined)}
            onAbrir={onAbrir}
            fuso={fuso}
            coluna={coluna}
            colunas={colunas}
            arraste={
              arrasteDoCard
                ? { ...arrasteDoCard, ativo: proposta?.id === agendamento.id }
                : undefined
            }
            borda={
              bordaDoCard?.pode(agendamento)
                ? {
                    aoApontar: bordaDoCard.aoApontar,
                    aoTeclar: bordaDoCard.aoTeclar,
                    moveu: bordaDoCard.moveu,
                    ativo: propostaDeDuracao?.id === agendamento.id,
                  }
                : undefined
            }
          />
        ))}
        {propostaDeDuracao && propostaDeDuracao.dia === chaveDoDia(dia) && (
          <FantasmaDaDuracao proposta={propostaDeDuracao} fuso={fuso} />
        )}
        {proposta && proposta.dia === chaveDoDia(dia) && (
          <FantasmaDoArraste
            proposta={proposta}
            duracaoMin={interacao?.duracaoMin ?? 30}
            fuso={fuso}
          />
        )}
        {ehHoje && <ReguaDoAgora agora={agora} fuso={fuso} />}
      </div>
    </div>
  );
}

function VisaoDeMes({
  ancora,
  agora,
  fuso,
  agendamentos,
  fechamentos,
  bloqueios = [],
  pessoas,
}: {
  ancora: Date;
  agora: Date;
  fuso: string;
  agendamentos: Agendamento[];
  fechamentos: FechamentoDaGrade[];
  /** O que trava um serviço — no mês ele vira um marcador no dia. */
  bloqueios?: BloqueioDaGrade[];
  pessoas: Pessoa[];
}) {
  const t = useT();
  const localeDaData = useLocaleDeData();
  // O mesmo período que `_client.tsx` BUSCA — ver `lib/agenda/recorte-da-grade.ts`.
  const primeiro = primeiroDiaDaVisaoDeMes(ancora);
  // SEIS semanas sempre, mesmo quando o mês cabe em cinco.
  //
  // Um mês que ocupa 5 linhas e outro que ocupa 6 fariam a célula mudar de
  // altura ao virar o mês — a grade "pula" e quem estava olhando um dia perde
  // a referência. O custo é uma linha de dias do mês seguinte, que já nasce
  // esmaecida.
  const semanas: Date[][] = Array.from({ length: SEMANAS_NA_VISAO_DE_MES }, (_, s) =>
    Array.from({ length: 7 }, (_, d) => addDays(primeiro, s * 7 + d)),
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid grid-cols-7 border-b border-border">
        {semanas[0]?.map((d) => (
          <div
            key={`cab-${d.toISOString()}`}
            className="px-2 py-1.5 text-center text-[11px] font-semibold tracking-wide text-text-muted uppercase"
          >
            {format(d, "EEEEEE", { locale: localeDaData }).replace(".", "")}
          </div>
        ))}
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-7 grid-rows-[repeat(auto-fit,minmax(0,1fr))]">
        {semanas.flat().map((d) => {
          const doDia = agendamentos.filter(
            (c) => chaveDoDiaDoInstante(new Date(c.comeca), fuso) === chaveDoDia(d),
          );
          const doMes = isSameMonth(d, ancora);
          return (
            <div
              key={d.toISOString()}
              data-testid={`celula-mes-${format(d, "yyyy-MM-dd")}`}
              className={cn(
                "min-h-20 border-r border-b border-border p-1",
                !doMes && "bg-surface-elevated/30",
              )}
            >
              <div className="mb-1 flex items-center justify-between px-0.5">
                <span
                  className={cn(
                    "flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11px] tabular-nums",
                    chaveDoDia(d) === chaveDoDiaDoInstante(agora, fuso)
                      ? "bg-accent font-semibold text-accent-foreground"
                      : doMes
                        ? "text-text"
                        : "text-text-subtle",
                  )}
                >
                  {format(d, "d")}
                </span>
                {doDia.length > 2 && (
                  <span className="text-[10px] text-text-subtle tabular-nums">
                    +{doDia.length - 2}
                  </span>
                )}
              </div>
              <div className="space-y-0.5">
                {/* O fechamento vem ANTES dos compromissos e não conta no "+N":
                    é o estado do dia, não mais um item dele. */}
                {fechamentos.flatMap((f) => {
                  const trecho = trechoNoDia(f, d, fuso);
                  if (!trecho) return [];
                  return [
                    <div
                      key={`fechamento-${f.id}`}
                      data-testid={`fechamento-mes-${f.id}`}
                      className="truncate rounded-sm px-1 py-0.5 text-[10px] leading-4 text-text-muted"
                      style={{ background: HACHURA_DO_FECHAMENTO }}
                    >
                      {trecho.de === 0 && trecho.ate === 24 * 60
                        ? t("Fechado")
                        : `${rotuloDoTrecho(trecho, t)} ${t("Fechado")}`}
                    </div>,
                  ];
                })}
                {bloqueios.flatMap((b) => {
                  const trecho = trechoNoDia(b, d, fuso);
                  if (!trecho) return [];
                  const texto = textoDoBloqueio(b, t);
                  return [
                    <div
                      key={`bloqueio-${b.id}`}
                      data-testid={`bloqueio-mes-${b.id}`}
                      data-tipo={b.tipo}
                      title={texto}
                      className="truncate rounded-sm border-l-2 border-warning px-1 py-0.5 text-[10px] leading-4 font-semibold text-warning"
                      style={{ background: HACHURA_DO_BLOQUEIO }}
                    >
                      {texto}
                    </div>,
                  ];
                })}
                {doDia.slice(0, 2).map((c) => {
                  const trilha = pessoas.find((p) => p.id === c.responsavelId)?.trilha ?? 1;
                  return (
                    <div
                      key={c.id}
                      data-testid={`chip-mes-${c.id}`}
                      // A MESMA identidade que o bloco da semana carrega.
                      //
                      // Desde que a ocupação do Google passou a ser lida por
                      // `fn_agenda_ocupacao_google_do_dono`, ela não tem id de
                      // compromisso: o `c.id` daqui é DERIVADO (dono + fatia
                      // visível), então não há como apontar para o chip por
                      // fora. O bloco da semana já resolvia isso com a origem;
                      // o chip do mês não a carregava, e sobrava apontá-lo pelo
                      // rótulo "Ocupado" — que é justamente o que a spec
                      // AFIRMA, e um seletor que repete a asserção não prova
                      // nada.
                      data-origem={c.origem}
                      className="flex items-center gap-1 rounded-sm px-1 py-0.5"
                      style={{ background: fundoDaTrilha(trilha, 14) }}
                    >
                      <span
                        aria-hidden
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: corDaTrilha(trilha) }}
                      />
                      <span className="truncate text-[10px] leading-4 text-text">
                        {rotuloHora(new Date(c.comeca), fuso)} {c.titulo}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function GradeDaAgenda({
  visao,
  ancora,
  agora,
  fuso,
  pessoas,
  agendamentos,
  fechamentos = [],
  bloqueios = [],
  onAbrirAgendamento,
  interacao,
  className,
}: {
  visao: VisaoDaAgenda;
  /** O período que a grade mostra. */
  ancora: Date;
  /**
   * O fuso RESOLVIDO da organização — a régua de toda a grade.
   *
   * Sem isto a grade desenha hora de parede no relógio do NAVEGADOR: para quem
   * abre o CRM fora do fuso da empresa, o compromisso das 09:00 da clínica
   * aparece às 09:00 do relógio dele, e a régua do "agora" aponta para outra
   * hora (issue #1362).
   */
  fuso: string;
  /**
   * O instante do "agora" — INJETADO, nunca `new Date()` aqui dentro.
   *
   * Um relógio lido dentro do componente daria à vitrine e ao teste dois
   * relógios diferentes, e a asserção sobre a posição da régua passaria a
   * depender do minuto em que a suíte rodou.
   */
  agora: Date;
  pessoas: Pessoa[];
  agendamentos: Agendamento[];
  /**
   * As faixas fechadas em "Dias fora da rotina", já em instantes e já filtradas
   * pela mesma pessoa que os agendamentos. Ausente = nenhuma (a vitrine).
   */
  fechamentos?: FechamentoDaGrade[];
  /**
   * O que trava um SERVIÇO sem travar a pessoa: bloqueio de serviço, bloqueio
   * de recurso (aparelho locado) e o ocupado das "Agendas que bloqueiam este
   * serviço". Diferente de `fechamentos`, não tem pessoa — é o estado do
   * serviço/aparelho, e por isso não passa pelo filtro de profissional.
   *
   * Vem da leitura do MOTOR (`fn_agenda_bloqueios_do_servico`): a grade não
   * recalcula nada. Ausente = nenhum (a vitrine).
   */
  bloqueios?: BloqueioDaGrade[];
  onAbrirAgendamento?: (id: string) => void;
  /** Ausente = grade só de leitura, como a vitrine a monta. Ver `InteracaoDaGrade`. */
  interacao?: InteracaoDaGrade;
  className?: string;
}) {
  const dias = visao === "dia" ? [ancora] : diasDaSemanaDe(ancora);
  const t = useT();

  const gradeRef = React.useRef<HTMLDivElement>(null);
  const [proposta, setProposta] = React.useState<PropostaDeRemarcacao | null>(null);
  /**
   * O gesto em curso vive numa REF, não no estado.
   *
   * Ele muda a cada `pointermove` — sessenta vezes por segundo — e nada na tela
   * depende dele diretamente (quem a tela desenha é a `proposta`, que só muda
   * quando o encaixe muda). Em estado, cada pixel de movimento re-renderizaria
   * a semana inteira.
   */
  const gesto = React.useRef<{
    id: string;
    x0: number;
    y0: number;
    /** Onde dentro do card o ponteiro pegou — o que faz o TOPO seguir o dedo. */
    deslocamentoNoCard: number;
    moveu: boolean;
  } | null>(null);

  const limites = { primeiro: PRIMEIRA_HORA * 60, ultimo: (ULTIMA_HORA + 1) * 60 };

  /** A proposta para um instante — a mesma conta para o ponteiro e para o teclado. */
  const montarProposta = React.useCallback(
    (id: string, chave: string, minutoBruto: number): PropostaDeRemarcacao => {
      const publicados = interacao?.horariosPorDia[chave] ?? [];
      const alvo = alvoDoArraste(publicados, minutoBruto, fuso);
      const dia = new Date(`${chave}T12:00:00`);
      const minutoCelula = celulaQueContem(minutoBruto);
      const inicio = instanteDoMinuto(dia, minutoCelula, fuso);
      const fim = instanteDoMinuto(dia, minutoCelula + PASSO_DA_CELULA_MIN, fuso);
      const ocupado = agendamentos.some(
        (a) =>
          a.id !== id &&
          a.situacao !== "cancelled" &&
          new Date(a.comeca) < fim &&
          new Date(a.termina) > inicio,
      );
      return {
        id,
        dia: chave,
        // O fantasma gruda no horário PUBLICADO quando há um; sem ele, na
        // célula sob o ponteiro — que é onde a recusa precisa ser mostrada.
        minuto: alvo ? minutoDoInstante(new Date(alvo.instante), fuso) : minutoCelula,
        minutoBruto,
        instante: alvo?.instante ?? null,
        razao: razaoDoBloco({
          motivo: interacao?.motivo ?? null,
          ocupado,
          passado: fim.getTime() <= agora.getTime(),
        }),
      };
    },
    [agendamentos, agora, interacao, fuso],
  );

  /** Que coluna e que minuto estão sob um ponto da tela. */
  const propostaSobPonto = React.useCallback(
    (id: string, clientX: number, clientYDoTopo: number): PropostaDeRemarcacao | null => {
      const corpos = Array.from(
        gradeRef.current?.querySelectorAll<HTMLElement>("[data-corpo-do-dia]") ?? [],
      );
      if (corpos.length === 0) return null;
      // A coluna sob o ponteiro; fora de todas, a mais próxima na horizontal —
      // arrastar até a beirada não deve fazer a proposta desaparecer.
      const escolhido =
        corpos.find((el) => {
          const r = el.getBoundingClientRect();
          return clientX >= r.left && clientX <= r.right;
        }) ??
        corpos.reduce((melhor, el) => {
          const d = (r: DOMRect) =>
            Math.min(Math.abs(clientX - r.left), Math.abs(clientX - r.right));
          return d(el.getBoundingClientRect()) < d(melhor.getBoundingClientRect()) ? el : melhor;
        });
      const chave = escolhido.dataset.corpoDoDia;
      if (!chave) return null;
      const r = escolhido.getBoundingClientRect();
      const bruto = minutoSobY({
        y: clientYDoTopo - r.top,
        alturaDaHoraPx: ALTURA_DA_HORA,
        primeiraHora: PRIMEIRA_HORA,
      });
      return montarProposta(
        id,
        chave,
        Math.min(Math.max(bruto, limites.primeiro), limites.ultimo - PASSO_DA_CELULA_MIN),
      );
    },
    [montarProposta, limites.primeiro, limites.ultimo],
  );

  const aoApontar = React.useCallback(
    (e: React.PointerEvent<HTMLButtonElement>, a: Agendamento) => {
      if (e.button !== 0 || !interacao?.onArrastarPara) return;
      const el = e.currentTarget;
      const g = {
        id: a.id,
        x0: e.clientX,
        y0: e.clientY,
        deslocamentoNoCard: e.clientY - el.getBoundingClientRect().top,
        moveu: false,
      };
      gesto.current = g;
      el.setPointerCapture(e.pointerId);

      const mover = (ev: PointerEvent) => {
        // Limiar de 4px: sem ele, o tremor de um clique comum já criaria uma
        // proposta e o card abriria a confirmação em vez do compromisso.
        if (!g.moveu && Math.abs(ev.clientY - g.y0) < 4 && Math.abs(ev.clientX - g.x0) < 4) return;
        g.moveu = true;
        setProposta(propostaSobPonto(g.id, ev.clientX, ev.clientY - g.deslocamentoNoCard));
      };
      const soltar = (ev: PointerEvent) => {
        window.removeEventListener("pointermove", mover);
        window.removeEventListener("pointerup", soltar);
        window.removeEventListener("pointercancel", soltar);
        const houve = g.moveu;
        const p = houve
          ? propostaSobPonto(g.id, ev.clientX, ev.clientY - g.deslocamentoNoCard)
          : null;
        setProposta(null);
        // A ref só zera no tique seguinte: o `click` que o `pointerup` dispara
        // ainda não aconteceu, e é ele que precisa consultar `moveu()`.
        setTimeout(() => {
          gesto.current = null;
        }, 0);
        if (p) interacao.onArrastarPara?.({ id: g.id, instante: p.instante, razao: p.razao });
      };
      window.addEventListener("pointermove", mover);
      window.addEventListener("pointerup", soltar);
      window.addEventListener("pointercancel", soltar);
    },
    [interacao, propostaSobPonto],
  );

  /**
   * O MESMO gesto, pelo teclado — `Alt` + setas move a proposta, `Enter`
   * consuma, `Esc` desfaz.
   *
   * `Alt` e não a seta pura porque a grade rola: seta pura dentro de um
   * contêiner com rolagem é a rolagem, e roubá-la quebraria a navegação de quem
   * usa só o teclado para chegar ao card seguinte.
   */
  const aoTeclar = React.useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, a: Agendamento) => {
      if (!interacao?.onArrastarPara) return;
      const atual = proposta?.id === a.id ? proposta : null;
      const comeca = new Date(a.comeca);

      if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        const dia = atual?.dia ?? chaveDoDiaDoInstante(comeca, fuso);
        const base = atual ? atual.minutoBruto : minutoDoInstante(comeca, fuso);
        const direcao = e.key === "ArrowDown" ? 1 : -1;
        // A seta salta de VAGA em VAGA, não de meia em meia hora: é a
        // informação que o arraste dá pelos olhos e o teclado não tem como ver.
        // Sem vaga adiante, ela ainda anda — e o fantasma inválido é o que diz
        // que não há para onde ir, em vez de a tecla ficar muda.
        const vizinho = publicadoVizinho(interacao.horariosPorDia[dia] ?? [], base, direcao, fuso);
        const alvo = vizinho
          ? minutoDoInstante(new Date(vizinho.instante), fuso)
          : base + direcao * PASSO_DA_CELULA_MIN;
        setProposta(
          montarProposta(
            a.id,
            dia,
            Math.min(Math.max(alvo, limites.primeiro), limites.ultimo - PASSO_DA_CELULA_MIN),
          ),
        );
        return;
      }
      if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        const base = atual ? atual.minutoBruto : minutoDoInstante(comeca, fuso);
        const diaAtual = new Date(`${atual?.dia ?? chaveDoDiaDoInstante(comeca, fuso)}T12:00:00`);
        setProposta(
          montarProposta(
            a.id,
            chaveDoDia(addDays(diaAtual, e.key === "ArrowRight" ? 1 : -1)),
            base,
          ),
        );
        return;
      }
      if (atual && e.key === "Enter") {
        // `preventDefault` porque `Enter` num `<button>` vira `click`, e o
        // clique abriria o painel por cima da confirmação que estamos pedindo.
        e.preventDefault();
        setProposta(null);
        interacao.onArrastarPara?.({ id: a.id, instante: atual.instante, razao: atual.razao });
        return;
      }
      if (atual && e.key === "Escape") {
        e.preventDefault();
        setProposta(null);
      }
    },
    [interacao, proposta, montarProposta, limites.primeiro, limites.ultimo, fuso],
  );

  // ─── A BORDA DE BAIXO: mudar a duração (#4450) ─────────────────────────
  const [propostaDeDuracao, setPropostaDeDuracao] = React.useState<PropostaDeDuracao | null>(null);
  /** O gesto da borda em curso — numa ref pelo mesmo motivo de `gesto`. */
  const gestoDaBorda = React.useRef<{
    id: string;
    y0: number;
    moveu: boolean;
    terminou: boolean;
  } | null>(null);
  /** Há um puxar da borda EM CURSO (a ref sobrevive um tique depois de soltar, para o `click`). */
  const bordaEmCurso = () => gestoDaBorda.current !== null && !gestoDaBorda.current.terminou;
  const onMudarDuracao = interacao?.onMudarDuracao;
  const ocupacao = interacao?.ocupacao ?? agendamentos;

  /**
   * O RELÓGIO NA HORA DO GESTO, não o do último render.
   *
   * `agora` chega como prop e só muda quando a tela re-renderiza. Uma grade
   * aberta há meia hora sem render nenhum julgaria "depois de agora" pelo
   * relógio de meia hora atrás — e um fim que acabou de passar sairia verde.
   * Daí `agora` + o tempo corrido desde que ele chegou: o teste continua
   * injetando o relógio, e a tela real anda com o tempo.
   */
  const baseDoRelogio = React.useRef<{ agora: number; em: number | null }>({
    agora: agora.getTime(),
    em: null,
  });
  React.useEffect(() => {
    baseDoRelogio.current = { agora: agora.getTime(), em: Date.now() };
  }, [agora]);
  const agoraNoGesto = React.useCallback(() => {
    const b = baseDoRelogio.current;
    return b.agora + (b.em === null ? 0 : Date.now() - b.em);
  }, []);

  /**
   * As paradas possíveis do fim de um card, e de onde elas partem.
   *
   * As paradas são HORA DE PAREDE (é a régua desenhada); o instante de cada uma
   * sai de `instanteDoMinuto`, no fuso da grade — nunca de "início + diferença de
   * parede", que erra uma hora no dia da virada do horário de verão. O fim
   * original é o instante REAL de `termina`, e na régua ele fica na posição de
   * parede dele (dia seguinte = +1440), não em "início + duração".
   */
  const geometriaDoFim = React.useCallback(
    (a: Agendamento) => {
      const comeca = new Date(a.comeca);
      const fimLido = new Date(a.termina);
      const termina =
        fimLido.getTime() > comeca.getTime() ? fimLido : new Date(comeca.getTime() + 15 * 60_000);
      const dia = chaveDoDiaDoInstante(comeca, fuso);
      const inicioMin = minutoDoInstante(comeca, fuso);
      const fimOriginalMin =
        diasEntre(dia, chaveDoDiaDoInstante(termina, fuso)) * 1440 +
        minutoDoInstante(termina, fuso);
      const meioDia = new Date(`${dia}T12:00:00`);
      const instanteDaParada = (m: number) =>
        m === fimOriginalMin ? termina : instanteDoMinuto(meioDia, m, fuso);
      // ⚠️ Na virada do horário de verão a parede e o relógio discordam: na
      // primavera 02:45 não existe (vira 03:45, depois de 03:00); no outono 01:45
      // existe duas vezes, e a conversão pode cair ANTES do início. Fica só a
      // parada cujo instante anda para a frente, a pelo menos 15 minutos do
      // início — nunca uma duração negativa, nunca o fim voltando ao descer.
      const paradas: number[] = [];
      let ultimo = comeca.getTime() + 15 * 60_000 - 1;
      for (const m of paradasDoFim({ inicioMin, fimOriginalMin, limiteMin: limites.ultimo })) {
        const instante = instanteDaParada(m).getTime();
        if (m === fimOriginalMin || instante > ultimo) {
          paradas.push(m);
          ultimo = Math.max(ultimo, instante);
        }
      }
      return { comeca, dia, inicioMin, fimOriginalMin, paradas, instanteDaParada };
    },
    [fuso, limites.ultimo],
  );

  /** A proposta para um fim — a mesma conta para o ponteiro e para o teclado. */
  const montarPropostaDeDuracao = React.useCallback(
    (a: Agendamento, fimMin: number): PropostaDeDuracao => {
      const geo = geometriaDoFim(a);
      const fim = geo.instanteDaParada(fimMin);
      const original = fimMin === geo.fimOriginalMin;
      // Quem ocupa é o que o servidor contaria (`exigeSemSobreposicao`): alguém que
      // conduz os dois — principal ou adicional —, fora quem cancelou ou faltou.
      // O colega ao lado na grade não é conflito, e a rota também não o vê.
      const ocupado = ocupacao.some(
        (b) =>
          b.id !== a.id &&
          dividemQuemConduz(a, b) &&
          b.situacao !== "cancelled" &&
          b.situacao !== "no_show" &&
          new Date(b.comeca) < fim &&
          new Date(b.termina) > geo.comeca,
      );
      return {
        id: a.id,
        dia: geo.dia,
        inicioMin: geo.inicioMin,
        fimMin,
        fimOriginalMin: geo.fimOriginalMin,
        comeca: geo.comeca.toISOString(),
        termina: fim.toISOString(),
        duracaoMin: Math.round((fim.getTime() - geo.comeca.getTime()) / 60_000),
        base: { revision: a.revision, comeca: a.comeca, termina: a.termina },
        // Voltar ao fim original é "não mudar nada": não há o que recusar.
        razao: original ? "" : razaoDoFim({ passado: fim.getTime() <= agoraNoGesto(), ocupado }),
      };
    },
    [ocupacao, agoraNoGesto, geometriaDoFim],
  );

  /**
   * Este card oferece a borda?
   *
   * Não para: ocupação do Google e cancelado (já não se movem); serviço (a rota
   * recusa `agenda_duracao_do_servico`); desfecho registrado — "realizado" e
   * "faltou" são histórico, e mexer neles pela borda contornaria a regra de que
   * o fim novo fica depois de agora; e o card sem NENHUM fim possível depois de
   * agora (o dia que acabou), onde a alça só serviria para mostrar vermelho.
   */
  const podeMudarDuracao = React.useCallback(
    (a: Agendamento) => {
      if (!onMudarDuracao) return false;
      if (a.origem === "google_sync" || a.duracaoFixa) return false;
      if (a.situacao === "cancelled" || a.situacao === "completed" || a.situacao === "no_show") {
        return false;
      }
      const geo = geometriaDoFim(a);
      const ultima = geo.paradas[geo.paradas.length - 1] ?? geo.fimOriginalMin;
      return geo.instanteDaParada(ultima).getTime() > agora.getTime();
    },
    [onMudarDuracao, geometriaDoFim, agora],
  );

  /** Entrega a proposta — ou nada, quando o fim é o original. */
  const entregarDuracao = React.useCallback(
    (p: PropostaDeDuracao) => {
      if (p.fimMin === p.fimOriginalMin) return;
      // O relógio de NOVO na entrega: a prévia do teclado pode ter ficado aberta
      // enquanto o fim escolhido passava.
      const razao =
        p.razao === "" && new Date(p.termina).getTime() <= agoraNoGesto()
          ? "este horário já passou"
          : p.razao;
      onMudarDuracao?.({
        id: p.id,
        duracaoMin: razao === "" ? p.duracaoMin : null,
        razao,
        base: p.base,
      });
    },
    [onMudarDuracao, agoraNoGesto],
  );

  const aoApontarBorda = React.useCallback(
    (e: React.PointerEvent<HTMLSpanElement>, a: Agendamento) => {
      // O DEDO não puxa a borda: o evento segue para o card, que arrasta inteiro
      // como sempre arrastou.
      if (e.pointerType === "touch" || e.button !== 0 || !onMudarDuracao) return;
      e.stopPropagation();
      if (bordaEmCurso()) return;
      const geo = geometriaDoFim(a);
      const rolagem = gradeRef.current;
      const rolagem0 = rolagem?.scrollTop ?? 0;
      const ponteiro = e.pointerId;
      const g = { id: a.id, y0: e.clientY, moveu: false, terminou: false, cancelado: false };
      gestoDaBorda.current = g;
      setProposta(null);
      e.currentTarget.setPointerCapture?.(ponteiro);

      // ⚠️ PELO DESLOCAMENTO, ancorado no fim original — não pela posição
      // absoluta do ponteiro. A alça tem altura, e o card é desenhado 2px mais
      // curto (e com no mínimo 15 minutos): pegar no meio dela já ficava 6px
      // acima do fim, e voltar ao mesmo pixel encaixava em 14:15 e pedia
      // confirmação de uma mudança que ninguém fez.
      //
      // A rolagem da grade ENTRA no deslocamento: rolar com o botão apertado
      // muda a hora sob o ponteiro sem mudar o `clientY`.
      const fimSob = (clientY: number) =>
        paradaMaisProxima(
          geo.paradas,
          geo.fimOriginalMin +
            ((clientY - g.y0 + (rolagem?.scrollTop ?? 0) - rolagem0) / ALTURA_DA_HORA) * 60,
        );
      const mover = (ev: PointerEvent) => {
        // Só o ponteiro que começou o gesto: um dedo encostando na tela no meio
        // do arraste do mouse não mexe na prévia nem a encerra.
        if (ev.pointerId !== ponteiro || g.cancelado) return;
        if (!g.moveu && Math.abs(ev.clientY - g.y0) < 3) return;
        g.moveu = true;
        setPropostaDeDuracao(montarPropostaDeDuracao(a, fimSob(ev.clientY)));
      };
      // Esc desfaz a prévia, como no teclado. O gesto segue até soltar o botão:
      // o `click` que o `pointerup` dispara ainda não pode abrir o card.
      const cancelar = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape") return;
        ev.preventDefault();
        g.cancelado = true;
        setPropostaDeDuracao(null);
      };
      const soltar = (ev: PointerEvent) => {
        if (ev.pointerId !== ponteiro) return;
        g.terminou = true;
        window.removeEventListener("pointermove", mover);
        window.removeEventListener("pointerup", soltar);
        window.removeEventListener("pointercancel", soltar);
        window.removeEventListener("keydown", cancelar);
        const p = g.moveu && !g.cancelado ? montarPropostaDeDuracao(a, fimSob(ev.clientY)) : null;
        setPropostaDeDuracao(null);
        // Como no arraste: a ref zera depois do `click` que o `pointerup` dispara.
        setTimeout(() => {
          gestoDaBorda.current = null;
        }, 0);
        if (p && ev.type === "pointerup") entregarDuracao(p);
      };
      window.addEventListener("pointermove", mover);
      window.addEventListener("pointerup", soltar);
      window.addEventListener("pointercancel", soltar);
      window.addEventListener("keydown", cancelar);
    },
    [onMudarDuracao, geometriaDoFim, montarPropostaDeDuracao, entregarDuracao],
  );

  /**
   * O teclado do card: `Alt+Shift+↑/↓` é a borda, `Alt+↑/↓/←/→` é o arraste.
   *
   * ⚠️ O Shift é conferido PRIMEIRO. `aoTeclar` olha só `altKey` e a seta, então
   * `Alt+Shift+↓` cairia nele e moveria o card em vez de esticá-lo.
   */
  const aoTeclarNoCard = React.useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, a: Agendamento) => {
      const atual = propostaDeDuracao?.id === a.id ? propostaDeDuracao : null;
      if (e.altKey && e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        if (!podeMudarDuracao(a)) return;
        e.preventDefault();
        const geo = geometriaDoFim(a);
        const fim = paradaVizinha(
          geo.paradas,
          atual ? atual.fimMin : geo.fimOriginalMin,
          e.key === "ArrowDown" ? 1 : -1,
        );
        setProposta(null);
        setPropostaDeDuracao(montarPropostaDeDuracao(a, fim));
        return;
      }
      if (atual && e.key === "Enter") {
        // `preventDefault`: `Enter` num `<button>` vira clique e abriria o painel.
        e.preventDefault();
        setPropostaDeDuracao(null);
        entregarDuracao(atual);
        return;
      }
      if (atual && e.key === "Escape") {
        e.preventDefault();
        setPropostaDeDuracao(null);
        return;
      }
      if (e.altKey && e.key.startsWith("Arrow")) setPropostaDeDuracao(null);
      aoTeclar(e, a);
    },
    [
      propostaDeDuracao,
      podeMudarDuracao,
      geometriaDoFim,
      montarPropostaDeDuracao,
      entregarDuracao,
      aoTeclar,
    ],
  );

  const arrasteDoCard = interacao?.onArrastarPara
    ? {
        aoApontar: (e: React.PointerEvent<HTMLButtonElement>, a: Agendamento) => {
          // Um gesto por vez: um dedo no card enquanto o mouse puxa a borda não
          // vira um segundo arraste nem apaga a prévia da borda.
          if (bordaEmCurso()) return;
          setPropostaDeDuracao(null);
          aoApontar(e, a);
        },
        aoTeclar: aoTeclarNoCard,
        moveu: () => gesto.current?.moveu === true || gestoDaBorda.current?.moveu === true,
      }
    : undefined;

  const bordaDoCard = onMudarDuracao
    ? {
        pode: podeMudarDuracao,
        aoApontar: aoApontarBorda,
        aoTeclar: aoTeclarNoCard,
        moveu: () => gestoDaBorda.current?.moveu === true,
      }
    : undefined;

  return (
    <div
      data-testid="grade-da-agenda"
      data-visao={visao}
      className={cn(
        "flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-surface",
        className,
      )}
    >
      {/* A prévia da borda em VOZ: o fantasma é desenho (`aria-hidden`), e quem
          ajusta com Alt+Shift+setas pelo leitor de tela precisa ouvir até que
          horas, quanto tempo — ou por que não dá. */}
      <div role="status" aria-live="polite" className="sr-only" data-testid="anuncio-da-duracao">
        {propostaDeDuracao ? textoDaPropostaDeDuracao(propostaDeDuracao, fuso, t) : ""}
      </div>
      {visao === "mes" ? (
        <VisaoDeMes
          ancora={ancora}
          agora={agora}
          fuso={fuso}
          agendamentos={agendamentos}
          fechamentos={fechamentos}
          bloqueios={bloqueios}
          pessoas={pessoas}
        />
      ) : (
        // A rolagem mora AQUI dentro, e não na página: `html, body` têm
        // `overflow-x: hidden` no globals.css, então uma grade que estourasse a
        // largura simplesmente sumiria pela direita, sem barra para trazê-la de volta.
        <div ref={gradeRef} className="flex min-h-0 flex-1 overflow-auto">
          <ColunaDeHoras />
          <div className="flex min-w-0 flex-1">
            {dias.map((d) => (
              <ColunaDeDia
                key={d.toISOString()}
                dia={d}
                agora={agora}
                fuso={fuso}
                agendamentos={agendamentos}
                fechamentos={fechamentos}
                bloqueios={bloqueios}
                pessoas={pessoas}
                onAbrir={onAbrirAgendamento}
                destacado={
                  visao === "semana" && chaveDoDia(d) === chaveDoDiaDoInstante(agora, fuso)
                }
                soNoDesktop={visao === "semana" && !isSameDay(d, ancora)}
                interacao={interacao}
                proposta={proposta}
                arrasteDoCard={arrasteDoCard}
                propostaDeDuracao={propostaDeDuracao}
                bordaDoCard={bordaDoCard}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export const ALTURA_DA_HORA_PX = ALTURA_DA_HORA;
export const JANELA_DA_GRADE = { primeira: PRIMEIRA_HORA, ultima: ULTIMA_HORA };
