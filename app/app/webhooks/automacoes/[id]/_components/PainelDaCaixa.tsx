"use client";

import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Plus, Trash } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";
import { useCapacidadesLigadas, useModulosLigados } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { usePipelineStages, usePipelines, useWebhookSources } from "@/hooks/webhooks/useWebhookSources";
import { acoesQueFechamLaco, MENSAGEM_DO_LACO_DE_LEAD, TRIGGER_EVENTS } from "@/lib/schemas/webhooks";
import {
  CAMPOS_ALTERAVEIS_DO_NEGOCIO,
  CONDICOES_DO_CONTATO,
  contarCondicoes,
  OPERADORES_SEM_VALOR,
  operadorCabeNoCampo,
  rotuloDoCampoAlterado,
  valorPadraoDoCampo,
} from "@/lib/automation/conditions";
import { DIAS_MAX, DIAS_MIN, GATILHO_DE_DATA_DO_FUNIL } from "@/lib/automation/gatilho-de-data-do-funil";
import { GATILHO_DA_ESTADIA } from "@/lib/hotelaria/gatilhos";
import { CamposDaEstadia } from "@/app/app/webhooks/_components/CamposDaEstadia";
import { CapacidadesDoSeletor } from "@/components/variaveis/SeletorDeVariavel";
import {
  DIRECOES_DO_SILENCIO,
  GATILHO_ETAPA_PARADA,
  GATILHO_SILENCIO,
  type DirecaoDoSilencio,
} from "@/lib/automation/gatilhos-de-tempo";
import {
  MAXIMO_DE_CONDICOES,
  type AcaoDaRegra,
  type DadosDasCondicoes,
  type DadosDoGatilho,
  type LinhaDeCondicao,
  type Percurso,
  type ProblemaDoDesenho,
  type TelaDoGatilho,
} from "@/lib/automation/desenho-da-regra";
import { camposDeDataDoNegocio } from "@/lib/leads/campos-do-funil";
import { ActionConfigForm, type ActionItem } from "@/app/app/webhooks/_components/ActionConfigForm";
import {
  ValorDaCondicaoDoContato,
  valorDaCondicaoNaTela,
} from "@/app/app/webhooks/_components/CondicaoDoContato";
import { CURATED_FIELDS, OP_LABELS, type CuratedField, type Op } from "@/app/app/webhooks/_components/RuleEditor";
import { FunilDaCondicao, HotelDaCondicao } from "@/app/app/webhooks/_components/ValoresDeCondicao";
import {
  ACTION_LABELS,
  TRIGGER_LABELS,
  gatilhoOferecido,
  type ActionType,
  type TriggerEvent,
} from "@/app/app/webhooks/_components/labels";

import { VISUAL_DAS_CONDICOES, VISUAL_DO_GATILHO, visualDaAcao, type VisualDaCaixa } from "./visual";

const QUALQUER_FONTE = "__qualquer_fonte__";
/** O formulário em gaveta vive na aba de automações — o "editar pelo formulário". */
const VOLTAR = "/app/webhooks?aba=automacoes";

function Cabecalho({ visual, titulo, etapa }: { visual: VisualDaCaixa; titulo: string; etapa?: string }) {
  const Icone = visual.icon;
  return (
    <div className="flex items-start gap-2">
      <span className={cn("mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full", visual.chipClassName)}>
        <Icone size={16} aria-hidden />
      </span>
      <div className="min-w-0">
        {etapa ? <p className="text-xs font-medium uppercase tracking-wide text-text-muted">{etapa}</p> : null}
        <h2 className="text-base font-semibold text-text">{titulo}</h2>
      </div>
    </div>
  );
}

function Problemas({ lista }: { lista?: ProblemaDoDesenho[] }) {
  const t = useT();
  if (!lista || lista.length === 0) return null;
  return (
    <div role="alert" className="rounded-md border border-error/40 bg-error-bg p-3 text-sm text-error-fg">
      <p className="font-medium">{t("Para salvar, corrija:")}</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {lista.map((p) => (
          <li key={p.mensagem}>{t(p.mensagem)}</li>
        ))}
      </ul>
    </div>
  );
}

/* ───────────────────────── gatilho ───────────────────────── */

export function PainelDoGatilho({
  dados,
  etapa,
  onEvento,
  onTela,
}: {
  dados: DadosDoGatilho;
  etapa?: string;
  onEvento: (evento: string) => void;
  onTela: (tela: TelaDoGatilho) => void;
}) {
  const t = useT();
  const capacidadesLigadas = useCapacidadesLigadas();
  const modulosLigados = useModulosLigados();
  const { data: funisRes } = usePipelines();
  const { data: fontesRes } = useWebhookSources();
  const funis = funisRes?.data ?? [];
  const fontes = fontesRes?.data ?? [];
  const evento = dados.evento;
  const tela = dados.tela;
  const camposDeData = camposDeDataDoNegocio(funis.find((p) => p.id === tela.data.pipeline_id)?.settings ?? null);
  const valorDaFonte = tela.fonte ?? QUALQUER_FONTE;

  return (
    <div className="space-y-4">
      <Cabecalho visual={VISUAL_DO_GATILHO} titulo={t("Gatilho")} etapa={etapa} />
      <Problemas lista={dados.problemas} />
      <div className="space-y-1">
        <Label>{t("O que dispara a automação")}</Label>
        <Select value={evento} onValueChange={onEvento}>
          <SelectTrigger aria-label={t("O que dispara a automação")}>
            <SelectValue placeholder={t("Escolha o gatilho")} />
          </SelectTrigger>
          <SelectContent>
            {TRIGGER_EVENTS.filter((ev) => gatilhoOferecido(ev, capacidadesLigadas, evento, modulosLigados)).map((ev) => (
              <SelectItem key={ev} value={ev}>
                {t(TRIGGER_LABELS[ev])}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-text-muted">
          {t("Trocar o gatilho limpa as condições, como no editor em lista: cada gatilho tem os seus campos.")}
        </p>
      </div>

      {evento === "lead.created" ? (
        <div className="space-y-1">
          <Label>{t("Fonte do formulário")}</Label>
          <Select
            value={valorDaFonte}
            onValueChange={(v) => onTela({ ...tela, fonte: v === QUALQUER_FONTE ? null : v })}
          >
            <SelectTrigger aria-label={t("Fonte do formulário")}>
              <SelectValue placeholder={t("Qualquer fonte")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={QUALQUER_FONTE}>{t("Qualquer fonte")}</SelectItem>
              {tela.fonte && !fontes.some((f) => f.id === tela.fonte) ? (
                <SelectItem value={tela.fonte}>{t("Fonte removida")}</SelectItem>
              ) : null}
              {fontes.map((f) => (
                <SelectItem key={f.id} value={f.id}>
                  {f.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-text-muted">
            {t("Escolha uma fonte para limitar esta automação a um formulário. Qualquer fonte mantém o comportamento geral.")}
          </p>
        </div>
      ) : null}

      {evento === GATILHO_DA_ESTADIA ? (
        <CamposDaEstadia
          valor={tela.estadia}
          onChange={(estadia) => onTela({ ...tela, estadia })}
          idDoCampo="designer-dias-da-estadia"
        />
      ) : null}

      {evento === GATILHO_DE_DATA_DO_FUNIL ? (
        <div className="space-y-3">
          <p className="text-sm text-text-muted">
            {t(
              "O aviso sai no dia em que faltarem N dias para a data, uma vez por negócio. Para avisar DEPOIS da data, use N negativo — -60 confirma a entrega 60 dias após o casamento.",
            )}
          </p>
          <div className="space-y-1">
            <Label>{t("Funil do campo")}</Label>
            <Select
              value={tela.data.pipeline_id}
              onValueChange={(v) => onTela({ ...tela, data: { ...tela.data, pipeline_id: v, campo: "" } })}
            >
              <SelectTrigger aria-label={t("Funil do campo")}>
                <SelectValue placeholder={t("Escolha o funil")} />
              </SelectTrigger>
              <SelectContent>
                {funis.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label>{t("Campo de data")}</Label>
            <Select
              value={tela.data.campo}
              onValueChange={(v) => onTela({ ...tela, data: { ...tela.data, campo: v } })}
              disabled={camposDeData.length === 0}
            >
              <SelectTrigger aria-label={t("Campo de data")}>
                <SelectValue placeholder={t("Escolha o campo")} />
              </SelectTrigger>
              <SelectContent>
                {camposDeData.map((c) => (
                  <SelectItem key={c.key} value={c.key}>
                    {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {tela.data.pipeline_id && camposDeData.length === 0 ? (
              <p className="text-xs text-text-muted">
                {t(
                  "Este funil ainda não tem campo de data. Cadastre um em Funis → Campos personalizados para poder escolhê-lo aqui.",
                )}
              </p>
            ) : null}
          </div>
          <div className="w-40 space-y-1">
            <Label htmlFor="designer-dias-da-data">{t("Faltam N dias")}</Label>
            <Input
              id="designer-dias-da-data"
              type="number"
              inputMode="numeric"
              min={DIAS_MIN}
              max={DIAS_MAX}
              value={tela.data.dias}
              onChange={(e) => onTela({ ...tela, data: { ...tela.data, dias: e.target.value } })}
            />
          </div>
        </div>
      ) : null}

      {evento === GATILHO_SILENCIO || evento === GATILHO_ETAPA_PARADA ? (
        <div className="space-y-3">
          <p className="text-sm text-text-muted">
            {evento === GATILHO_SILENCIO
              ? t(
                  "O lembrete sai quando se passarem N dias sem mensagem na direção escolhida. Chegando mensagem nova, o relógio zera — e um novo silêncio de N dias gera outro lembrete. Nada é enviado ao cliente.",
                )
              : t(
                  "O lembrete sai quando se passarem N dias com o card na mesma etapa. Mudando a etapa, o relógio zera. Nada é enviado ao cliente.",
                )}
          </p>
          <div className="w-40 space-y-1">
            <Label htmlFor="designer-dias-do-tempo">{t("Depois de N dias")}</Label>
            <Input
              id="designer-dias-do-tempo"
              type="number"
              inputMode="numeric"
              min={1}
              max={3650}
              value={tela.tempo.dias}
              onChange={(e) => onTela({ ...tela, tempo: { ...tela.tempo, dias: e.target.value } })}
            />
          </div>
          {evento === GATILHO_SILENCIO ? (
            <div className="space-y-1">
              <Label>{t("Silêncio de")}</Label>
              <Select
                value={tela.tempo.direcao}
                onValueChange={(v) => onTela({ ...tela, tempo: { ...tela.tempo, direcao: v as DirecaoDoSilencio } })}
              >
                <SelectTrigger aria-label={t("Silêncio de")}>
                  <SelectValue placeholder={t("De quem é o silêncio")} />
                </SelectTrigger>
                <SelectContent>
                  {DIRECOES_DO_SILENCIO.map((d) => (
                    <SelectItem key={d} value={d}>
                      {t(
                        d === "da_equipe"
                          ? "Da equipe (nós não falamos)"
                          : d === "do_cliente"
                            ? "Do cliente (ele não respondeu)"
                            : "De qualquer um",
                      )}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={tela.tempo.proteger_pela_agenda}
              onChange={(e) => onTela({ ...tela, tempo: { ...tela.tempo, proteger_pela_agenda: e.target.checked } })}
            />
            {t("Não gerar lembrete quando o cliente tiver compromisso marcado")}
          </label>
        </div>
      ) : null}

      {acoesQueFechamLaco(evento, [{ type: "assign_owner" }]).length > 0 ? (
        <p className="rounded-md border border-border bg-muted p-3 text-xs text-text-muted">{t(MENSAGEM_DO_LACO_DE_LEAD)}</p>
      ) : null}
    </div>
  );
}

/* ───────────────────────── condições ───────────────────────── */

export function PainelDasCondicoes({
  dados,
  evento,
  etapa,
  onLinhas,
}: {
  dados: DadosDasCondicoes;
  evento: string;
  etapa?: string;
  onLinhas: (linhas: LinhaDeCondicao[]) => void;
}) {
  const t = useT();
  const { data: funisRes } = usePipelines();
  const padrao = funisRes?.data?.find((p) => p.is_default) ?? funisRes?.data?.[0] ?? null;
  const { data: quadro } = usePipelineStages(padrao?.id ?? null);
  const etapas = quadro?.data?.stages ?? [];
  // As condições do contato (#3814) valem em qualquer gatilho: entram depois
  // das do evento, e não na tabela de cada um.
  const campos: CuratedField[] = evento
    ? [...(CURATED_FIELDS[evento as TriggerEvent] ?? []), ...CONDICOES_DO_CONTATO]
    : [];
  const linhas = dados.linhas;
  const grupoPreservado = dados.grupoPreservado;
  const mudar = (i: number, patch: Partial<LinhaDeCondicao>) =>
    onLinhas(linhas.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  /**
   * #2727 — o desenho NÃO edita a regra que não sabe representar.
   *
   * A caixa de condições é uma fila combinada por E. Quando a regra gravada
   * combina por "qualquer uma" (um grupo `{any}`), achatá-la aqui trocaria a
   * regra inteira: quem disparava para alguns passaria a disparar para todos.
   * Em vez de achar que o operador edita e gravar outra coisa, o painel MOSTRA o
   * grupo, explica e manda para o formulário — e o salvar do desenho grava o
   * grupo como está (`corpoDoDesenho`).
   */
  if (grupoPreservado) {
    return (
      <div className="space-y-4" data-testid="condicoes-preservadas">
        <Cabecalho visual={VISUAL_DAS_CONDICOES} titulo={t("Condições")} etapa={etapa} />
        <Problemas lista={dados.problemas} />
        <p role="note" className="rounded-md border border-border bg-muted p-3 text-sm text-text-muted">
          {t(
            "Esta automação combina as condições por um grupo (qualquer uma, ou um grupo dentro de outro). Este desenho não edita esse grupo: ele é gravado como está.",
          )}
        </p>
        <ul className="space-y-1 text-sm">
          {linhas.map((linha, i) => {
            // O mesmo rótulo do formulário e do cartão — nunca a chave técnica do campo.
            const curado = campos.find((c) => c.value === linha.field);
            const operador = t(curado?.lista && linha.op === "contains" ? "tem a tag" : OP_LABELS[linha.op]);
            // Condição do contato: o jsonb guarda `sim|7|Manutenção`, e o que a
            // pessoa lê é `Sim · 7 dias · Manutenção`.
            const valor =
              curado?.kind === "sim_nao"
                ? valorDaCondicaoNaTela(linha.value, t)
                : linha.op === "campo_alterado"
                  ? t(rotuloDoCampoAlterado(linha.value))
                  : linha.value;
            return (
              <li key={i} className="rounded-md border border-border px-3 py-2 text-text" data-testid={`condicao-${i}`}>
                <span className="font-medium">{curado ? t(curado.label) : linha.field}</span>
                <span className="text-text-muted">
                  {` ${operador} ${OPERADORES_SEM_VALOR.has(linha.op) ? "" : valor}`.trimEnd()}
                </span>
              </li>
            );
          })}
        </ul>
        <p className="text-xs text-text-muted">
          {`${contarCondicoes(grupoPreservado)} ${contarCondicoes(grupoPreservado) === 1 ? t("condição") : t("condições")}`}
        </p>
        <Button asChild type="button" variant="secondary" size="sm">
          <Link href={VOLTAR}>{t("Editar pelo formulário")}</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Cabecalho visual={VISUAL_DAS_CONDICOES} titulo={t("Condições")} etapa={etapa} />
      <Problemas lista={dados.problemas} />
      <p className="text-sm text-text-muted">
        {t("Todas as condições precisam valer para as ações rodarem. Se alguma não valer, nada acontece.")}
      </p>
      {!evento ? (
        <p className="text-sm text-text-muted">{t("Escolha o gatilho primeiro: cada gatilho tem os seus campos.")}</p>
      ) : null}
      {linhas.map((linha, i) => {
        // Linha nova começa na lista; só cai no modo avançado sozinha quando o
        // campo gravado não está na lista curada — a mesma regra do editor em lista.
        const avancado = linha.avancado ?? (linha.field !== "" && !campos.some((c) => c.value === linha.field));
        const curado = campos.find((c) => c.value === linha.field);
        return (
          <div key={i} className="space-y-2 rounded-md border border-border p-3" data-testid={`condicao-${i}`}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-text-muted">{`${t("Condição")} ${i + 1}`}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => onLinhas(linhas.filter((_, j) => j !== i))}
                aria-label={t("Remover condição")}
              >
                <Trash size={14} aria-hidden />
              </Button>
            </div>
            {avancado ? (
              <Input
                value={linha.field}
                onChange={(e) => mudar(i, { field: e.target.value })}
                placeholder={t("ex: lead.custom_fields.minha_chave")}
                aria-label={t("Campo")}
              />
            ) : (
              <Select
                value={linha.field}
                onValueChange={(v) => {
                  // A condição do contato nasce com um valor aceito pela porta
                  // ("sim"); sem isso a linha nova já seria recusada ao salvar.
                  const padrao = valorPadraoDoCampo(v, linha.value);
                  mudar(i, {
                    field: v,
                    op: campos.find((c) => c.value === v)?.op ?? "eq",
                    ...(padrao === null ? {} : { value: padrao }),
                  });
                }}
              >
                <SelectTrigger aria-label={t("Campo")}>
                  <SelectValue placeholder={t("Campo")} />
                </SelectTrigger>
                <SelectContent>
                  {campos.map((c) => (
                    <SelectItem key={c.value} value={c.value}>
                      {t(c.label)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <div className="flex gap-2">
              <Select value={linha.op} onValueChange={(v) => mudar(i, { op: v as Op })}>
                <SelectTrigger className="w-32" aria-label={t("Operador")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(OP_LABELS) as Op[])
                    .filter((op) => operadorCabeNoCampo(op, linha.field))
                    .map((op) => (
                      <SelectItem key={op} value={op}>
                        {t(curado?.lista && op === "contains" ? "tem a tag" : OP_LABELS[op])}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              {/* `esta vazio`/`esta preenchido` perguntam pelo CAMPO, não por um
                  texto: sem valor a pedir, o campo de valor não é desenhado — a
                  mesma decisão do formulário em `RuleEditor` (#2727). */}
              {OPERADORES_SEM_VALOR.has(linha.op) ? null : curado?.kind === "stage" && !avancado ? (
                <Select value={linha.value} onValueChange={(v) => mudar(i, { value: v })}>
                  <SelectTrigger className="flex-1" aria-label={t("Etapa")}>
                    <SelectValue placeholder={t("Etapa")} />
                  </SelectTrigger>
                  <SelectContent>
                    {etapas.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : curado?.kind === "pipeline" && !avancado ? (
                <FunilDaCondicao value={linha.value} onChange={(v) => mudar(i, { value: v })} />
              ) : curado?.kind === "hotel" && !avancado ? (
                <HotelDaCondicao value={linha.value} onChange={(v) => mudar(i, { value: v })} />
              ) : curado?.kind === "sim_nao" && !avancado ? (
                <ValorDaCondicaoDoContato
                  campo={linha.field}
                  valor={linha.value}
                  onChange={(v) => mudar(i, { value: v })}
                />
              ) : linha.op === "campo_alterado" ? (
                <Select value={linha.value} onValueChange={(v) => mudar(i, { value: v })}>
                  <SelectTrigger className="flex-1" aria-label={t("Campo do negócio")}>
                    <SelectValue placeholder={t("Escolha o campo")} />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.keys(CAMPOS_ALTERAVEIS_DO_NEGOCIO).map((nome) => (
                      <SelectItem key={nome} value={nome}>
                        {t(rotuloDoCampoAlterado(nome))}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  className="flex-1"
                  value={linha.value}
                  onChange={(e) => mudar(i, { value: e.target.value })}
                  placeholder={t("Valor")}
                  aria-label={t("Valor")}
                />
              )}
            </div>
            <button
              type="button"
              className="text-xs text-text-muted underline underline-offset-4"
              onClick={() => mudar(i, { avancado: !avancado, ...(avancado && !curado ? { field: "" } : {}) })}
            >
              {avancado ? t("usar campo da lista") : t("usar campo avançado")}
            </button>
          </div>
        );
      })}
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={() => onLinhas([...linhas, { field: "", op: "eq", value: "" }])}
        disabled={!evento || linhas.length >= MAXIMO_DE_CONDICOES}
      >
        <Plus size={14} aria-hidden /> {t("Adicionar condição")}
      </Button>
      <p className="text-xs text-text-muted">
        {t("Linhas sem campo, ou sem valor quando o operador pede um, são descartadas ao salvar. No máximo 10.")}
      </p>
    </div>
  );
}

/* ───────────────────────── ação ───────────────────────── */

export function PainelDaAcao({
  acao,
  problemas,
  etapa,
  evento,
  onAcao,
}: {
  acao: AcaoDaRegra;
  problemas?: ProblemaDoDesenho[];
  etapa?: string;
  evento: string;
  onAcao: (acao: AcaoDaRegra) => void;
}) {
  const t = useT();
  // As variáveis de módulo opcional (`{{reserva.*}}`) só aparecem com a capacidade ligada.
  const capacidadesLigadas = useCapacidadesLigadas();
  const visual = visualDaAcao(acao.type);
  if (acao.type === "ai_decide") {
    const opcoes = Array.isArray(acao.config.opcoes)
      ? (acao.config.opcoes as Array<{ id?: unknown; rotulo?: unknown; acao?: { type?: unknown } | null }>)
      : [];
    return (
      <div className="space-y-4">
        <Cabecalho visual={visual} titulo={t("A IA decide")} etapa={etapa} />
        <Problemas lista={problemas} />
        <p className="rounded-md border border-border bg-muted p-3 text-sm text-text-muted">
          {t(
            "Este passo foi criado pela API e hoje não tem tela de edição. O designer mostra, mantém a posição dele na fila e grava de volta sem mudar nada.",
          )}
        </p>
        {typeof acao.config.instrucao === "string" ? (
          <div className="space-y-1">
            <Label>{t("Instrução para a IA")}</Label>
            <p className="whitespace-pre-wrap break-words text-sm text-text">{acao.config.instrucao}</p>
          </div>
        ) : null}
        <div className="space-y-1">
          <Label>{t("Opções")}</Label>
          <ul className="space-y-1 text-sm">
            {opcoes.map((o, i) => (
              <li key={i} className="rounded-md border border-border px-3 py-2">
                <span className="font-medium text-text">{typeof o.rotulo === "string" ? o.rotulo : "—"}</span>
                <span className="text-text-muted">
                  {` → ${typeof o.acao?.type === "string" ? t(ACTION_LABELS[o.acao.type as ActionType] ?? o.acao.type) : "—"}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    );
  }
  const conhecida = acao.type in ACTION_LABELS;
  return (
    <div className="space-y-4">
      <Cabecalho
        visual={visual}
        titulo={conhecida ? t(ACTION_LABELS[acao.type as ActionType]) : acao.type}
        etapa={etapa}
      />
      <Problemas lista={problemas} />
      {acoesQueFechamLaco(evento, [acao]).length > 0 ? (
        <p role="alert" className="rounded-md border border-error/40 bg-error-bg p-3 text-sm text-error-fg">
          {t(MENSAGEM_DO_LACO_DE_LEAD)}
        </p>
      ) : null}
      {conhecida ? (
        <CapacidadesDoSeletor.Provider value={capacidadesLigadas}>
          <ActionConfigForm
            action={acao as unknown as ActionItem}
            triggerEvent={evento || undefined}
            onChange={(next) => onAcao(next as unknown as AcaoDaRegra)}
          />
        </CapacidadesDoSeletor.Provider>
      ) : (
        <p className="text-sm text-text-muted">
          {t("Esta ação não existe nesta instalação. Exclua a caixa ou escolha outra ação.")}
        </p>
      )}
    </div>
  );
}

/* ───────────────────────── ligação e resumo ───────────────────────── */

export function PainelDaLigacao({ origem, destino, onExcluir }: { origem: string; destino: string; onExcluir: () => void }) {
  const t = useT();
  return (
    <div className="space-y-3">
      <h2 className="text-base font-semibold text-text">{t("Ligação")}</h2>
      <p className="text-sm text-text">
        {`${t("De")} “${origem}” ${t("para")} “${destino}”.`}
      </p>
      <p className="text-xs text-text-muted">
        {t("Para trocar o destino, arraste a bolinha de saída até outra caixa. Para tirar, exclua a ligação.")}
      </p>
      <Button type="button" variant="outline" size="sm" className="text-destructive" onClick={onExcluir}>
        <Trash size={14} aria-hidden className="mr-1" />
        {t("Excluir ligação")}
      </Button>
    </div>
  );
}

/**
 * #5995 — o «Excluir caixa» mora no rodapé do PAINEL, não só na barra do editor.
 *
 * Abaixo de `lg` o painel vira folha de baixo de `75vh` e cobre a barra (que
 * fica atrás, no `z-30`); e fechar o painel desfaz a seleção. Com o excluir só
 * na barra, a 375 px não havia caminho por toque. O rodapé do
 * `PainelDoCanvas` fica FORA da área rolável, então nunca sai da vista.
 */
export function ExcluirDaCaixa({ onExcluir }: { onExcluir: () => void }) {
  const t = useT();
  return (
    <Button
      type="button"
      variant="outline"
      className="w-full text-destructive"
      onClick={onExcluir}
      data-testid="designer-painel-excluir"
    >
      <Trash size={14} aria-hidden className="mr-1" />
      {t("Excluir caixa")}
    </Button>
  );
}

export function ResumoDaAutomacao({
  percurso,
  evento,
  problemasGerais,
  nova,
  tituloDaAcao,
}: {
  percurso: Percurso;
  evento: string;
  problemasGerais: ProblemaDoDesenho[];
  nova: boolean;
  tituloDaAcao: (acao: AcaoDaRegra) => string;
}) {
  const t = useT();
  const caixaDeCondicoes = percurso.condicoes?.data.kind === "condicoes" ? percurso.condicoes.data : null;
  // A contagem tem de espelhar o que salva: `is_empty`/`is_not_empty` não pedem
  // valor (contá-los por `value.trim()` devolvia 0 para uma regra que tem
  // condição), e um grupo preservado conta as folhas dele.
  const condicoes = caixaDeCondicoes
    ? caixaDeCondicoes.grupoPreservado
      ? contarCondicoes(caixaDeCondicoes.grupoPreservado)
      : caixaDeCondicoes.linhas.filter((l) => l.field.trim() && (OPERADORES_SEM_VALOR.has(l.op) || l.value.trim()))
          .length
    : 0;
  const emGrupo = Boolean(caixaDeCondicoes?.grupoPreservado);
  return (
    <div className="space-y-4">
      <h2 className="text-base font-semibold text-text">{t("Como esta automação roda")}</h2>
      <Problemas lista={problemasGerais} />
      <dl className="space-y-3 text-sm">
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-text-muted">{t("Quando")}</dt>
          <dd className="text-text">{evento ? t(TRIGGER_LABELS[evento as TriggerEvent] ?? evento) : t("Escolha o gatilho")}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-text-muted">{t("Se")}</dt>
          <dd className="text-text">
            {condicoes === 0
              ? t("Sem condições: roda em todo evento.")
              : emGrupo
                ? `${condicoes} ${condicoes === 1 ? t("condição") : t("condições")}, ${t("definidas por um grupo que este desenho não edita")}`
                : `${condicoes} ${condicoes === 1 ? t("condição") : t("condições")}, ${t("todas precisam valer")}`}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium uppercase tracking-wide text-text-muted">{t("Então")}</dt>
          <dd>
            {percurso.acoes.length === 0 ? (
              <span className="text-text-muted">{t("Nenhuma ação ligada.")}</span>
            ) : (
              <ol className="list-decimal space-y-0.5 pl-5 text-text">
                {percurso.acoes.map((c) => (
                  <li key={c.id}>{c.data.kind === "acao" ? tituloDaAcao(c.data.acao) : ""}</li>
                ))}
              </ol>
            )}
          </dd>
        </div>
      </dl>
      <p className="rounded-md border border-border bg-muted p-3 text-xs text-text-muted">
        {t(
          "O desenho vira a mesma regra que o editor em lista grava: o gatilho, as condições e as ações na ordem das ligações. A posição das caixas não é gravada; ao abrir, o designer organiza sozinho.",
        )}
      </p>
      {nova ? <p className="text-xs text-text-muted">{t("A automação nasce pausada. Revise e ligue quando estiver pronta.")}</p> : null}
      <p className="text-xs text-text-muted">
        {t("Clique numa caixa para configurar. Na paleta, clicar põe a caixa logo depois da selecionada, já ligada.")}
      </p>
    </div>
  );
}
