"use client";
import * as React from "react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useT } from "@/hooks/i18n/useT";
import { ORIGEM_AGENDA_DO_CELULAR } from "@/lib/leads/origem-do-contato";
import { FUSO_PADRAO } from "@/lib/tempo/fusos";

export interface BusinessHoursValue {
  timezone: string;
  start: string;
  end: string;
  weekdays: number[];
  /**
   * Horário próprio por dia da semana (#6313), opcional. Chave = dia (0=domingo
   * … 6=sábado). Dia ausente usa `start`/`end`. `end <= start` termina no dia
   * seguinte e pertence ao dia em que começa (`00:00–00:00` = dia inteiro).
   */
  horario_por_dia?: Record<string, { start: string; end: string }> | null;
  /**
   * Aviso de fora do horário (#1926) — texto fixo enviado NA HORA quando o
   * cliente escreve fora da janela, uma vez por contato por período fechado.
   * Ausente/vazio = sem aviso (comportamento de antes).
   */
  notice?: string | null;
  /**
   * Aviso PRÓPRIO de feriado nacional (#3877) — a chave é opcional: em branco,
   * o feriado sai com o `notice` de cima, sem texto novo nenhum.
   */
  notice_feriado?: string | null;
  /**
   * "Não atender em feriado nacional" (#3877, doc de decisão 316 A). Desligada
   * de fábrica (ausente = `false`): ligada, o feriado nacional conta como dia
   * fechado — sai o aviso e a IA responde no próximo dia útil.
   */
  fechado_em_feriado_nacional?: boolean;
}

export interface TriggerValue {
  events: ("message")[];
  filters: {
    ignore_groups: boolean;
    ignore_self: boolean;
    keyword_regex: string | null;
    business_hours: BusinessHoursValue | null;
    /**
     * PÚBLICO do agente (#3722). `include_` = só atende quem cumpre;
     * `exclude_` = não atende quem cumpre, e a exclusão vence. Opcionais na
     * INTERFACE porque draft salvo antes desta entrega não tem as chaves — a
     * tela lê com `?? []` e quem grava é o Zod (`lib/ai/agents/validation.ts`),
     * que preenche as seis.
     */
    include_tags?: string[];
    exclude_tags?: string[];
    include_pipeline_ids?: string[];
    exclude_pipeline_ids?: string[];
    /** Origem do contato (`contacts.source`) — ex.: `prospecting`, `whatsapp`. */
    include_sources?: string[];
    exclude_sources?: string[];
  };
  concurrency: "one_per_conversation" | "one_per_contact";
  /** Retomar ao devolver — ausente = desligado (o padrão). */
  resume_on_handback?: boolean;
  /** Parar sem responder quando chegar áudio — ausente = desligado. */
  pausar_em_audio?: boolean;
  /** Reação do cliente à última mensagem do agente abre um turno — ausente = desligado. */
  reacao_abre_turno?: boolean;
}

interface Props {
  value: TriggerValue;
  onChange: (v: TriggerValue) => void;
  disabled?: boolean;
  organizationTimezone?: string;
  /**
   * Os funis da organização, para o público escolher por FUNIL. Vem por prop
   * pelo mesmo motivo da marcação de escopo (já é server component na página):
   * lista vazia no primeiro render diria "nenhum funil" por engano.
   */
  funis?: readonly { id: string; name: string }[];
}

/** Etiquetas digitadas como lista: separa por vírgula, tira vazio e repetida. */
function listaDeEtiquetas(texto: string): string[] {
  const vistas = new Set<string>();
  const saida: string[] = [];
  for (const crua of texto.split(",")) {
    const nome = crua.trim();
    if (nome === "") continue;
    const chave = nome.toLowerCase();
    if (vistas.has(chave)) continue;
    vistas.add(chave);
    saida.push(nome);
  }
  return saida;
}

/**
 * Campo de etiquetas separadas por vírgula. O TEXTO digitado mora aqui, e a
 * lista sai para o pai a cada tecla: se o campo exibisse a lista já limpa, a
 * vírgula e o espaço do fim sumiriam no meio da digitação e "cliente ativo,
 * contrato" viraria "clienteativocontrato".
 */
function CampoDeEtiquetas({
  id,
  valor,
  onChange,
  placeholder,
  disabled,
}: {
  id: string;
  valor: readonly string[];
  onChange: (lista: string[]) => void;
  placeholder: string;
  disabled?: boolean;
}) {
  const [texto, setTexto] = React.useState(() => valor.join(", "));
  // O pai pode trocar a lista por fora (o "Descartar alterações" volta ao
  // salvo): se o texto já não descreve `valor`, a tela mostra `valor`, senão
  // ela exibiria o digitado enquanto o salvar grava outra coisa.
  const exibido =
    JSON.stringify(listaDeEtiquetas(texto)) === JSON.stringify(valor)
      ? texto
      : valor.join(", ");
  return (
    <Input
      id={id}
      value={exibido}
      onChange={(e) => {
        setTexto(e.target.value);
        onChange(listaDeEtiquetas(e.target.value));
      }}
      placeholder={placeholder}
      disabled={disabled}
      spellCheck={false}
    />
  );
}

/**
 * Lista de funis com caixa de seleção — o "só estes" / "não estes" do público
 * (#3722). Sem `t()` aqui de propósito: os rótulos chegam já traduzidos de quem
 * chama, e o nome do funil é DADO do operador (não se traduz).
 */
function ListaDeFunis({
  id,
  rotulo,
  ajuda,
  funis,
  selecionados,
  onChange,
  disabled,
}: {
  id: string;
  rotulo: string;
  ajuda: string;
  funis?: readonly { id: string; name: string }[];
  selecionados: readonly string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}) {
  if (!funis || funis.length === 0) return null;
  const marcados = new Set(selecionados);
  return (
    <div className="space-y-1" id={id}>
      <Label>{rotulo}</Label>
      <div className="flex flex-wrap gap-2">
        {funis.map((f) => {
          const marcado = marcados.has(f.id);
          return (
            <label
              key={f.id}
              className="flex cursor-pointer items-center gap-2 rounded-md border border-border/60 px-2 py-1 text-xs"
            >
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-primary"
                checked={marcado}
                disabled={disabled}
                aria-label={f.name}
                onChange={() =>
                  onChange(
                    marcado ? selecionados.filter((x) => x !== f.id) : [...selecionados, f.id],
                  )
                }
              />
              {f.name}
            </label>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">{ajuda}</p>
    </div>
  );
}

/**
 * As origens que a tela oferece: as do filtro de origem da lista de contatos
 * (`app/app/contacts/_client.tsx`) mais `prospecting`, a de quem nasce de uma
 * campanha de prospecção. Uma função com o LITERAL em cada ramo, e não uma
 * tabela `{ rotulo }`: `t()` com argumento não literal escapa do guardião de
 * espanhol (`i18n-espanhol-cobre-a-tela`).
 */
const ORIGENS_OFERECIDAS = [
  "whatsapp",
  "prospecting",
  "site",
  "meta_ads",
  "google_ads",
  "manual",
  "import_csv",
  ORIGEM_AGENDA_DO_CELULAR,
  "nuvemshop",
] as const;

function rotuloDaOrigem(source: string, t: (texto: string) => string): string {
  switch (source) {
    case "whatsapp":
      return t("Chegou pelo WhatsApp");
    case "prospecting":
      return t("Prospecção");
    case "site":
      return t("Site (landing page)");
    case "meta_ads":
      return t("Anúncio da Meta");
    case "google_ads":
      return t("Anúncio do Google");
    case "manual":
      return t("Manual");
    case "import_csv":
      return t("Importado (CSV)");
    case ORIGEM_AGENDA_DO_CELULAR:
      return t("Agenda do celular");
    case "nuvemshop":
      return "Nuvemshop";
    default:
      return source;
  }
}

/**
 * Lista de origens com caixa de seleção — o "só estas" / "não estas" do
 * público. Uma origem gravada pela API que a tela não conhece continua
 * aparecendo, marcada: escondê-la faria o próximo salvar apagá-la sem aviso.
 */
function ListaDeOrigens({
  id,
  rotulo,
  ajuda,
  selecionados,
  onChange,
  disabled,
}: {
  id: string;
  rotulo: string;
  ajuda: string;
  selecionados: readonly string[];
  onChange: (origens: string[]) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const marcados = new Set(selecionados.map((o) => o.toLowerCase()));
  const conhecidas: readonly string[] = ORIGENS_OFERECIDAS;
  const extras = selecionados.filter((o) => !conhecidas.includes(o.toLowerCase()));
  const opcoes = [...conhecidas, ...extras];
  return (
    <div className="space-y-1" id={id}>
      <Label>{rotulo}</Label>
      <div className="flex flex-wrap gap-2">
        {opcoes.map((origem) => {
          const marcado = marcados.has(origem.toLowerCase());
          const nome = rotuloDaOrigem(origem, t);
          return (
            <label
              key={origem}
              className="flex cursor-pointer items-center gap-2 rounded-md border border-border/60 px-2 py-1 text-xs"
            >
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-primary"
                checked={marcado}
                disabled={disabled}
                aria-label={nome}
                onChange={() =>
                  onChange(
                    marcado
                      ? selecionados.filter((x) => x.toLowerCase() !== origem.toLowerCase())
                      : [...selecionados, origem],
                  )
                }
              />
              {nome}
            </label>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">{ajuda}</p>
    </div>
  );
}

const WEEKDAYS = [
  { id: 0, label: "Dom" },
  { id: 1, label: "Seg" },
  { id: 2, label: "Ter" },
  { id: 3, label: "Qua" },
  { id: 4, label: "Qui" },
  { id: 5, label: "Sex" },
  { id: 6, label: "Sáb" },
];

type HorarioPorDia = Record<string, { start: string; end: string }>;

/** Horário que a grade mostra para um dia: próprio, se houver; senão o padrão. */
function horarioDoDiaNaTela(
  bh: BusinessHoursValue,
  dia: number,
): { start: string; end: string; ativo: boolean } {
  const proprio = bh.horario_por_dia?.[String(dia)];
  if (proprio) return { ...proprio, ativo: true };
  return { start: bh.start, end: bh.end, ativo: bh.weekdays.includes(dia) };
}

/** Monta o business_hours removendo `horario_por_dia` quando não há exceção nenhuma. */
function businessHoursCom(
  bh: BusinessHoursValue,
  weekdays: number[],
  porDia: HorarioPorDia,
): BusinessHoursValue {
  const { horario_por_dia: _anterior, ...resto } = bh;
  return Object.keys(porDia).length > 0
    ? { ...resto, weekdays, horario_por_dia: porDia }
    : { ...resto, weekdays };
}

export function TriggerEditor({ value, onChange, disabled, organizationTimezone, funis }: Props) {
  const t = useT();
  const defaultTimezone = organizationTimezone ?? FUSO_PADRAO;
  const idDaConcorrencia = React.useId();

  function patchFilters(p: Partial<TriggerValue["filters"]>) {
    onChange({ ...value, filters: { ...value.filters, ...p } });
  }

  const bh = value.filters.business_hours;

  function setBhEnabled(enabled: boolean) {
    patchFilters({
      business_hours: enabled
        ? bh ?? {
            timezone: defaultTimezone,
            start: "08:00",
            end: "20:00",
            weekdays: [1, 2, 3, 4, 5],
          }
        : null,
    });
  }

  function patchBh(p: Partial<BusinessHoursValue>) {
    if (!bh) return;
    patchFilters({ business_hours: { ...bh, ...p } });
  }

  function setDiaAtivo(dia: number, ativo: boolean) {
    if (!bh) return;
    const porDia: HorarioPorDia = { ...(bh.horario_por_dia ?? {}) };
    let weekdays = bh.weekdays.filter((x) => x !== dia);
    if (ativo) weekdays = [...weekdays, dia].sort((a, b) => a - b);
    else delete porDia[String(dia)];
    patchFilters({ business_hours: businessHoursCom(bh, weekdays, porDia) });
  }

  function setHorarioDoDia(dia: number, campo: "start" | "end", valor: string) {
    if (!bh) return;
    const atual = horarioDoDiaNaTela(bh, dia);
    const proximo = { start: atual.start, end: atual.end, [campo]: valor };
    const porDia: HorarioPorDia = { ...(bh.horario_por_dia ?? {}) };
    const weekdays = bh.weekdays.includes(dia)
      ? [...bh.weekdays]
      : [...bh.weekdays, dia].sort((a, b) => a - b);
    if (proximo.start === bh.start && proximo.end === bh.end) {
      delete porDia[String(dia)];
    } else {
      porDia[String(dia)] = { start: proximo.start, end: proximo.end };
    }
    patchFilters({ business_hours: businessHoursCom(bh, weekdays, porDia) });
  }

  /** Atalho: todos os 7 dias ligados no par padrão, sem exceção por dia. */
  function mesmoHorarioEmTodosOsDias() {
    if (!bh) return;
    patchFilters({ business_hours: businessHoursCom(bh, WEEKDAYS.map((d) => d.id), {}) });
  }

  return (
    <div className="space-y-4">
      <div>
        <Label>{t("O que faz ele responder")}</Label>
        <div className="mt-1 flex flex-wrap gap-2">
          {(["message"] as const).map((ev) => {
            const checked = value.events.includes(ev);
            return (
              <label
                key={ev}
                className="flex cursor-pointer items-center gap-2 rounded-md border border-border/60 px-2 py-1 text-xs"
              >
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 accent-primary"
                  checked={checked}
                  onChange={() =>
                    onChange({
                      ...value,
                      events: checked
                        ? (value.events.filter((e) => e !== ev) as TriggerValue["events"])
                        : ([...value.events, ev] as TriggerValue["events"]),
                    })
                  }
                  disabled={disabled}
                />
                {/* `message` é o nome do evento no wire; na tela vale o que ele
                    significa para quem lê. */}
                {ev === "message" ? t("Uma mensagem nova do cliente") : ev}
              </label>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="flex items-center gap-2">
          <Switch
            checked={value.filters.ignore_groups}
            onCheckedChange={(v) => patchFilters({ ignore_groups: v })}
            disabled={disabled}
            id="ignore_groups"
          />
          <Label htmlFor="ignore_groups">{t("Não responder em grupos")}</Label>
        </div>
        <div className="flex items-center gap-2">
          <Switch
            checked={value.filters.ignore_self}
            onCheckedChange={(v) => patchFilters({ ignore_self: v })}
            disabled={disabled}
            id="ignore_self"
          />
          <Label htmlFor="ignore_self">{t("Não responder às mensagens que saem do seu próprio número")}</Label>
        </div>
      </div>

      <div className="space-y-1">
        <Label htmlFor="keyword_regex">{t("Só responder quando a mensagem falar de algo específico (opcional)")}</Label>
        <Input
          id="keyword_regex"
          value={value.filters.keyword_regex ?? ""}
          onChange={(e) =>
            patchFilters({ keyword_regex: e.target.value.trim() === "" ? null : e.target.value })
          }
          placeholder={t("Ex.: pedido|status|orçamento")}
          disabled={disabled}
          spellCheck={false}
        />
        <p className="text-xs text-muted-foreground">
          {t(
            "Deixe em branco para o agente responder a tudo. Se preencher, ele só entra quando a mensagem contiver uma dessas palavras — separe por barra vertical (|). Aceita expressão regular, para quem já conhece.",
          )}
        </p>
      </div>

      {/* PÚBLICO DO AGENTE (#3722) — quem este agente atende, no MESMO número
          em que outro atende o resto. Ao lado do filtro de palavra-chave
          porque é a mesma família: uma régua de ENTRADA. A diferença é que ela
          olha o CONTATO (etiquetas e funis dos negócios abertos), não o texto
          da mensagem — é o que permite um agente de vendas e um de clientes
          dividirem o número. */}
      <div className="space-y-3 rounded-md border border-border/60 p-3">
        <div>
          <Label>{t("Público do agente")}</Label>
          <p className="text-xs text-muted-foreground">
            {t(
              "Em branco, ele atende todo mundo. Preenchido, ele só atende quem cumpre TODOS os critérios — e quem tem um item de \"não atender\" fica de fora mesmo que cumpra os de \"atender\".",
            )}
          </p>
        </div>

        <div className="space-y-1">
          <Label htmlFor="include_tags">{t("Atender só quem tem estas etiquetas")}</Label>
          <CampoDeEtiquetas
            id="include_tags"
            valor={value.filters.include_tags ?? []}
            onChange={(lista) => patchFilters({ include_tags: lista })}
            placeholder={t("Ex.: cliente ativo, contrato")}
            disabled={disabled}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="exclude_tags">{t("Não atender quem tem estas etiquetas")}</Label>
          <CampoDeEtiquetas
            id="exclude_tags"
            valor={value.filters.exclude_tags ?? []}
            onChange={(lista) => patchFilters({ exclude_tags: lista })}
            placeholder={t("Ex.: cliente ativo, contrato")}
            disabled={disabled}
          />
        </div>

        <ListaDeFunis
          id="include_pipeline_ids"
          rotulo={t("Atender só quem está nestes funis")}
          ajuda={t("Estar no funil é ter um negócio ABERTO nele. Quem ainda não tem card não entra em \"só estes funis\".")}
          funis={funis}
          selecionados={value.filters.include_pipeline_ids ?? []}
          onChange={(ids) => patchFilters({ include_pipeline_ids: ids })}
          disabled={disabled}
        />
        <ListaDeFunis
          id="exclude_pipeline_ids"
          rotulo={t("Não atender quem está nestes funis")}
          ajuda={t("Estar no funil é ter um negócio ABERTO nele. Quem ainda não tem card NÃO é barrado por esta lista.")}
          funis={funis}
          selecionados={value.filters.exclude_pipeline_ids ?? []}
          onChange={(ids) => patchFilters({ exclude_pipeline_ids: ids })}
          disabled={disabled}
        />

        <ListaDeOrigens
          id="include_sources"
          rotulo={t("Atender só quem chegou por estas origens")}
          ajuda={t("A origem é por onde o contato entrou no CRM. Em branco, qualquer origem serve.")}
          selecionados={value.filters.include_sources ?? []}
          onChange={(origens) => patchFilters({ include_sources: origens })}
          disabled={disabled}
        />
        <ListaDeOrigens
          id="exclude_sources"
          rotulo={t("Não atender quem chegou por estas origens")}
          ajuda={t("Ex.: marque Prospecção para que as respostas de uma campanha fiquem com o agente que fez a abordagem.")}
          selecionados={value.filters.exclude_sources ?? []}
          onChange={(origens) => patchFilters({ exclude_sources: origens })}
          disabled={disabled}
        />

        <p className="text-xs text-muted-foreground">
          {t(
            "Com dois agentes neste número, atende o primeiro na ordem de prioridade que aceita o contato. Se nenhum aceitar, o sistema não responde: a mensagem fica na caixa de entrada para uma pessoa.",
          )}
        </p>
      </div>

      <div className="space-y-1 rounded-md border border-border/60 p-3">
        <div className="flex items-center gap-2">
          <Switch
            checked={value.resume_on_handback === true}
            onCheckedChange={(v) => onChange({ ...value, resume_on_handback: v })}
            disabled={disabled}
            id="resume_on_handback"
          />
          <Label htmlFor="resume_on_handback">{t("Continuar a conversa assim que a equipe devolver ao automático")}</Label>
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            "Quando alguém da equipe atende, manda a última mensagem (um orçamento, por exemplo) e clica em Devolver ao automático, o agente continua dali na hora, sem esperar o cliente escrever. Ele não fala se o cliente já respondeu, se a conversa tem um follow-up em andamento ou se o contato está marcado para atendimento humano.",
          )}
        </p>
      </div>

      <div className="space-y-1 rounded-md border border-border/60 p-3">
        <div className="flex items-center gap-2">
          <Switch
            checked={value.pausar_em_audio === true}
            onCheckedChange={(v) => onChange({ ...value, pausar_em_audio: v })}
            disabled={disabled}
            id="pausar_em_audio"
          />
          <Label htmlFor="pausar_em_audio">{t("Parar sem responder quando o cliente mandar áudio")}</Label>
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            "Ao chegar um áudio, o agente não envia nenhuma mensagem e a conversa fica para a equipe. Para a IA voltar, clique em Devolver ao automático.",
          )}
        </p>
      </div>

      <div className="space-y-1 rounded-md border border-border/60 p-3">
        <div className="flex items-center gap-2">
          <Switch
            checked={value.reacao_abre_turno === true}
            onCheckedChange={(v) => onChange({ ...value, reacao_abre_turno: v })}
            disabled={disabled}
            id="reacao_abre_turno"
          />
          <Label htmlFor="reacao_abre_turno">
            {t("Abrir um turno quando o cliente reagir à última mensagem do agente")}
          </Label>
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            "Só funciona no WhatsApp oficial: num número conectado por QR Code, ligar não faz nada. Quando o cliente reagir (👍, 👎…) à última mensagem que o agente enviou, a IA recebe a reação como texto e pode continuar a conversa. Reação a mensagem antiga, reação removida e reação a mensagem da equipe continuam apenas registradas, sem turno. Respeita atendimento humano, horário e as demais regras do agente.",
          )}
        </p>
      </div>

      <div className="space-y-1">
        <Label htmlFor={idDaConcorrencia}>{t("Quantos atendimentos ao mesmo tempo")}</Label>
        <Select
          value={value.concurrency}
          onValueChange={(v) => onChange({ ...value, concurrency: v as TriggerValue["concurrency"] })}
          disabled={disabled}
        >
          <SelectTrigger id={idDaConcorrencia}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="one_per_conversation">{t("Um de cada vez por conversa")}</SelectItem>
            <SelectItem value="one_per_contact">{t("Um de cada vez por cliente")}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* `@container`: os três campos do topo decidem pela largura DESTE cartão,
          não da janela. Em 375/390 px a caixa tem menos de 24rem e a hora em
          12 h saía cortada ("08:00 A", "Americ"); abaixo de 24rem empilha. */}
      <div className="@container space-y-2 rounded-md border border-border/60 p-3">
        <div className="flex items-center gap-2">
          <Switch
            checked={!!bh}
            onCheckedChange={setBhEnabled}
            disabled={disabled}
            id="bh_enabled"
          />
          <Label htmlFor="bh_enabled">{t("Só atender em horário de funcionamento")}</Label>
        </div>
        {bh ? (
          <div className="space-y-2">
            {/* Abaixo de 24rem empilha (uma coluna); na caixa larga, as três
                colunas de sempre. A hora e o fuso ficam inteiros no celular. */}
            <div className="grid grid-cols-1 gap-2 @min-[24rem]:grid-cols-3">
              <div className="space-y-1">
                <Label htmlFor="bh_tz">{t("Fuso horário")}</Label>
                {/* `title`: o nome inteiro do fuso, sem mexer no desenho. Empilhado, o
                    campo tem 216 px úteis em 390 e 201 em 375; o maior de
                    `FUSOS_OFERECIDOS` ("America/Argentina/Buenos_Aires") pede 233 em
                    16 px. Os 32 px só sairiam do `px-4` do Input, do padding dos
                    cartões e da página, ou de fonte abaixo de 16 px, que devolve o
                    zoom de foco do iPhone (ver `components/ui/input.tsx`). */}
                <Input
                  id="bh_tz"
                  value={bh.timezone}
                  title={bh.timezone}
                  onChange={(e) => patchBh({ timezone: e.target.value })}
                  disabled={disabled}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="bh_start">{t("Início")}</Label>
                <Input
                  id="bh_start"
                  type="time"
                  value={bh.start}
                  onChange={(e) => patchBh({ start: e.target.value })}
                  disabled={disabled}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="bh_end">{t("Fim")}</Label>
                <Input
                  id="bh_end"
                  type="time"
                  value={bh.end}
                  onChange={(e) => patchBh({ end: e.target.value })}
                  disabled={disabled}
                />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              {t("Início e fim valem para os dias sem horário próprio abaixo.")}
            </p>
            {bh.end <= bh.start ? (
              <p className="text-xs text-amber-600" data-testid="bh_aviso_par_invertido">
                {t(
                  "Início e fim daqui não podem passar da meia-noite. Enquanto o fim não vier depois do início, o agente fica sem restrição de horário, mesmo com horários por dia definidos abaixo. Corrija este par e configure a virada no dia em que ela começa, na grade abaixo.",
                )}
              </p>
            ) : null}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label>{t("Horário por dia da semana")}</Label>
                <button
                  type="button"
                  onClick={mesmoHorarioEmTodosOsDias}
                  disabled={disabled}
                  className="rounded-md border border-border/60 px-2 py-1 text-xs text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t("Mesmo horário em todos os dias")}
                </button>
              </div>
              {/* `@container`: a linha decide pela largura DESTA caixa, não da janela.
                  Dois campos de hora lado a lado pedem ~380px; no celular a caixa
                  tem ~240 e o "Fim" saía do cartão. Abaixo de 24rem, empilha. */}
              <div className="@container space-y-2">
                {WEEKDAYS.map((d) => {
                  const horario = horarioDoDiaNaTela(bh, d.id);
                  // Só horário PRÓPRIO vira a meia-noite. O Início/Fim do topo
                  // invertido é recusado pelo motor (#6313, ponto 2): dizer
                  // "termina no dia seguinte" ali seria prometer o que não acontece.
                  const terminaNoDiaSeguinte =
                    bh.horario_por_dia?.[String(d.id)] !== undefined && horario.end <= horario.start;
                  return (
                    <div key={d.id} className="space-y-1" data-testid={`bh_dia_${d.id}`}>
                      <div className="grid grid-cols-[auto_1fr] items-center gap-2 @min-[24rem]:grid-cols-[auto_2.5rem_1fr_1fr]">
                        <Switch
                          id={`bh_dia_${d.id}`}
                          checked={horario.ativo}
                          onCheckedChange={(v) => setDiaAtivo(d.id, v)}
                          disabled={disabled}
                        />
                        <Label htmlFor={`bh_dia_${d.id}`} className="text-xs">
                          {t(d.label)}
                        </Label>
                        <span aria-hidden className="text-xs text-muted-foreground @min-[24rem]:hidden">
                          {t("Início")}
                        </span>
                        <Input
                          id={`bh_inicio_${d.id}`}
                          type="time"
                          value={horario.start}
                          aria-label={t("Início")}
                          onChange={(e) => setHorarioDoDia(d.id, "start", e.target.value)}
                          disabled={disabled || !horario.ativo}
                        />
                        <span aria-hidden className="text-xs text-muted-foreground @min-[24rem]:hidden">
                          {t("Fim")}
                        </span>
                        <Input
                          id={`bh_fim_${d.id}`}
                          type="time"
                          value={horario.end}
                          aria-label={t("Fim")}
                          onChange={(e) => setHorarioDoDia(d.id, "end", e.target.value)}
                          disabled={disabled || !horario.ativo}
                        />
                      </div>
                      {horario.ativo && terminaNoDiaSeguinte ? (
                        <p
                          className="text-xs text-amber-600"
                          data-testid={`bh_termina_no_dia_seguinte_${d.id}`}
                        >
                          {t("termina no dia seguinte")}
                        </p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
            <p className="text-xs text-muted-foreground" data-testid="bh_aviso_janela_de_resposta">
              {t(
                "O agente só responde dentro da janela de resposta do número. Ela herda a janela de disparo (7h às 22h); para atender à noite ou no fim de semana, ajuste Conexões → Janela de resposta (horário local) para 0 e 24.",
              )}
            </p>
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Switch
                  checked={bh.fechado_em_feriado_nacional === true}
                  onCheckedChange={(v) => patchBh({ fechado_em_feriado_nacional: v })}
                  disabled={disabled}
                  id="bh_fechado_em_feriado_nacional"
                />
                <Label htmlFor="bh_fechado_em_feriado_nacional">{t("Não atender em feriado nacional")}</Label>
              </div>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Ligado, feriado nacional conta como dia fechado: quem escrever recebe a mensagem de fora do horário e o agente responde no próximo dia útil. Desligado, o feriado é um dia comum.",
                )}
              </p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="bh_notice">{t("Mensagem fora do horário (opcional)")}</Label>
              <Textarea
                id="bh_notice"
                rows={3}
                maxLength={1000}
                value={bh.notice ?? ""}
                onChange={(e) => patchBh({ notice: e.target.value })}
                disabled={disabled}
                placeholder={t(
                  "Ex.: Nosso atendimento funciona de segunda a sexta, das 8h às 18h. Recebemos sua mensagem e respondemos no próximo horário de atendimento.",
                )}
              />
              <p className="text-xs text-muted-foreground">
                {t(
                  "Quando o cliente escrever fora do horário, esta mensagem é enviada na hora — uma vez por cliente por período fechado, e nunca para quem pediu para parar. Deixe em branco para não enviar.",
                )}
              </p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="bh_notice_feriado">{t("Mensagem em feriado nacional (opcional)")}</Label>
              <Textarea
                id="bh_notice_feriado"
                rows={3}
                maxLength={1000}
                value={bh.notice_feriado ?? ""}
                onChange={(e) => patchBh({ notice_feriado: e.target.value })}
                disabled={disabled}
                placeholder={t(
                  "Ex.: Hoje é feriado nacional e não estamos atendendo. Recebemos sua mensagem e respondemos no próximo dia útil.",
                )}
              />
              <p className="text-xs text-muted-foreground">
                {t(
                  "Enviada no lugar da mensagem acima quando hoje é feriado nacional. Em branco, a mensagem de sempre continua valendo.",
                )}
              </p>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
