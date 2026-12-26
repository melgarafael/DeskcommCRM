"use client";
/**
 * Editar o rascunho (Spec 12 §6).
 *
 * ═══ Por que esta tela é obrigatória, e não um luxo ═══
 *
 * Sem ela, um erro de digitação no texto não tinha conserto: a API aceitava o
 * PATCH, mas nenhuma tela o oferecia, e duplicar não resolvia — a cópia também
 * não podia ser editada. O caminho real era recriar a campanha do zero, com o
 * público e o ritmo de novo. Medido em produção, no dia em que a feature subiu.
 *
 * ═══ O que esta tela NÃO faz ═══
 *
 * Não edita campanha que já foi preparada. Depois do snapshot, cada destinatário
 * carrega o texto congelado com que vai receber, e trocar a campanha ali faria a
 * tela mostrar uma coisa e a fila enviar outra. Para mexer no conteúdo é preciso
 * voltar ao rascunho — e isso só vale enquanto nada saiu. O RITMO é a exceção, e
 * ele se edita na própria tela de detalhe, com a campanha em pé.
 */
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  useCampanha,
  useEditarCampanha,
  useModelosDaCampanha,
  usePreviaDaAudiencia,
} from "@/hooks/campanhas/useCampanhas";
import { channelLabel, useChannelSessions } from "@/hooks/channels/useChannelSessions";
import { useT } from "@/hooks/i18n/useT";
import { useAgentesPublicados, useEtapas, useFunis } from "@/hooks/campanhas/useDestinoDaCampanha";
import { ArquivoDaCampanha } from "@/components/campaigns/ArquivoDaCampanha";
import { PreviaComValores } from "@/components/variaveis/PreviaComValores";
import { SeletorDeVariavel } from "@/components/variaveis/SeletorDeVariavel";
import { temAlgumCriterio, type FiltroDeAudiencia } from "@/lib/campanhas/audiencia";
import { lerMidiaDaCampanha } from "@/lib/campanhas/midia";
import type { MidiaDaAbordagem } from "@/lib/prospecting/midia-da-abordagem";

import { ConteudoDoEmail } from "../../_components/ConteudoDoEmail";
import { AvisoDeEtiquetasDesconhecidas } from "../../_components/AvisoDeEtiquetasDesconhecidas";
import { EtiquetasDoPublico, acrescentarPendente } from "../../_components/EtiquetasDoPublico";
import {
  ModeloDaCampanha,
  variaveisIncompletas,
  type EscolhaDoModelo,
} from "../../_components/ModeloDaCampanha";

type ValoresOriginais = {
  nome: string;
  canal: string;
  baseLegal: "consent" | "legitimate_interest";
  liaRef: string | null;
  comAlgumaTag: string;
  semTags: string;
  semInteracao: string;
  limite: string;
  texto: string;
  assunto: string;
  funil: string;
  etapa: string;
  agente: string;
  modelo: EscolhaDoModelo | null;
  midia: MidiaDaAbordagem | undefined;
};

/**
 * Monta o filtro a partir de uma base (a carga ou a leitura fresca do banco),
 * preservando os arrays salvos quando a pessoa não editou aquele campo. Um
 * rótulo pode conter vírgula; o split só vale para o que foi digitado agora.
 */
function montarFiltroComBase(
  base: Partial<FiltroDeAudiencia>,
  atual: {
    original: ValoresOriginais | null;
    comAlgumaTag: string;
    semTags: string;
    semInteracao: string;
    limite: string;
    /** O texto ainda digitado nos campos de etiquetas, sem Enter. */
    comAlgumaTagPendente: string | null;
    semTagsPendente: string | null;
  },
): Record<string, unknown> {
  const original = atual.original;
  return {
    ...base,
    com_alguma_tag: acrescentarPendente(
      original === null || atual.comAlgumaTag === original.comAlgumaTag
        ? ((base.com_alguma_tag as string[] | undefined) ?? [])
        : listar(atual.comAlgumaTag),
      atual.comAlgumaTagPendente,
    ),
    sem_tags: acrescentarPendente(
      original === null || atual.semTags === original.semTags
        ? ((base.sem_tags as string[] | undefined) ?? [])
        : listar(atual.semTags),
      atual.semTagsPendente,
    ),
    sem_interacao_ha_dias:
      original === null || atual.semInteracao === original.semInteracao
        ? ((base.sem_interacao_ha_dias as number | null | undefined) ?? null)
        : atual.semInteracao
          ? Number(atual.semInteracao)
          : null,
    limite: Number(atual.limite) || 100,
  };
}

export function EditarCampanha({ id }: { id: string }) {
  const t = useT();
  const router = useRouter();
  const campanha = useCampanha(id);
  const canais = useChannelSessions();
  const salvar = useEditarCampanha(id);
  const previa = usePreviaDaAudiencia();

  const [nome, setNome] = useState("");
  const [canal, setCanal] = useState("");
  const [baseLegal, setBaseLegal] = useState<"consent" | "legitimate_interest">("consent");
  const [liaRef, setLiaRef] = useState("");
  const [comAlgumaTag, setComAlgumaTag] = useState("");
  const [semTags, setSemTags] = useState("");
  // O texto AINDA digitado nos campos de etiquetas, sem Enter: conta na prévia e
  // no salvar, como o `<Input>` antigo em que o valor do campo era o filtro.
  const [pendenteComAlgumaTag, setPendenteComAlgumaTag] = useState<string | null>(null);
  const [pendenteSemTags, setPendenteSemTags] = useState<string | null>(null);
  const [semInteracao, setSemInteracao] = useState("");
  const [limite, setLimite] = useState("100");
  const [texto, setTexto] = useState("");
  const [assunto, setAssunto] = useState("");
  const [filtroBase, setFiltroBase] = useState<Partial<FiltroDeAudiencia>>({});
  const [original, setOriginal] = useState<ValoresOriginais | null>(null);
  const [funil, setFunil] = useState("");
  const [etapa, setEtapa] = useState("");
  const [agente, setAgente] = useState("");
  const [carregado, setCarregado] = useState(false);
  const [modelo, setModelo] = useState<EscolhaDoModelo | null>(null);
  const [midia, setMidia] = useState<MidiaDaAbordagem | undefined>(undefined);
  const [midiaUrlInicial, setMidiaUrlInicial] = useState<string | null>(null);

  const funis = useFunis();
  const etapas = useEtapas(funil || null);
  const agentes = useAgentesPublicados();

  // Uma carga só: depois disso quem manda é o que a pessoa está digitando. Sem
  // a trava, o `refetchInterval` do detalhe apagaria a edição em andamento.
  useEffect(() => {
    const c = campanha.data;
    if (!c || carregado) return;
    const f = (c.audience_filter ?? {}) as Record<string, unknown>;
    setNome(c.name);
    setCanal(c.channel_session_id ?? "");
    setBaseLegal(c.base_legal === "legitimate_interest" ? "legitimate_interest" : "consent");
    setLiaRef(c.lia_ref ?? "");
    setComAlgumaTag(juntar(f.com_alguma_tag));
    setSemTags(juntar(f.sem_tags));
    setSemInteracao(f.sem_interacao_ha_dias == null ? "" : String(f.sem_interacao_ha_dias));
    setLimite(f.limite == null ? "100" : String(f.limite));
    setTexto(c.message_body ?? "");
    setAssunto(c.email_subject ?? "");
    // O que a tela edita é um pedaço do filtro: o resto (funil, etapa, dono,
    // origem, incluir/excluir) é preservado como veio, em vez de sumir no save.
    setFiltroBase(f as Partial<FiltroDeAudiencia>);
    const modeloOriginal =
      c.provider_template_name && c.provider_template_language
        ? {
            name: c.provider_template_name,
            language: c.provider_template_language,
            variables: c.provider_template_variables ?? {},
          }
        : null;
    setModelo(modeloOriginal);
    setFunil(c.pipeline_id ?? "");
    setEtapa(c.stage_id ?? "");
    setAgente(c.agent_id ?? "");
    const midiaSalva = lerMidiaDaCampanha(c) ?? undefined;
    setMidia(midiaSalva);
    setMidiaUrlInicial(c.midia_url ?? null);
    setOriginal({
      nome: c.name,
      canal: c.channel_session_id ?? "",
      baseLegal: c.base_legal === "legitimate_interest" ? "legitimate_interest" : "consent",
      liaRef: (c.lia_ref ?? "").trim() || null,
      comAlgumaTag: juntar(f.com_alguma_tag),
      semTags: juntar(f.sem_tags),
      semInteracao: f.sem_interacao_ha_dias == null ? "" : String(f.sem_interacao_ha_dias),
      limite: f.limite == null ? "100" : String(f.limite),
      texto: c.message_body ?? "",
      assunto: c.email_subject ?? "",
      funil: c.pipeline_id ?? "",
      etapa: c.stage_id ?? "",
      agente: c.agent_id ?? "",
      modelo: modeloOriginal,
      midia: midiaSalva,
    });
    setCarregado(true);
  }, [campanha.data, carregado]);

  // O filtro mostrado (prévia e botão) usa a carga; o salvar busca a versão
  // fresca antes de montar, para não apagar o que outra pessoa acabou de salvar.
  const filtro = useMemo(
    () =>
      montarFiltroComBase(filtroBase, {
        original,
        comAlgumaTag,
        semTags,
        semInteracao,
        limite,
        comAlgumaTagPendente: pendenteComAlgumaTag,
        semTagsPendente: pendenteSemTags,
      }),
    [
      filtroBase,
      original,
      comAlgumaTag,
      semTags,
      semInteracao,
      limite,
      pendenteComAlgumaTag,
      pendenteSemTags,
    ],
  );

  const temCriterio = temAlgumCriterio(filtro);

  // O que o número escolhido aceita: texto livre (QR) ou modelo aprovado (oficial).
  // Antes dos retornos de carregamento: hook não pode ser condicional.
  const doCanal = useModelosDaCampanha(canal);

  if (campanha.isLoading || !carregado) {
    return (
      <div className="space-y-3 p-6">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const c = campanha.data;
  if (!c) {
    return (
      <div className="p-6">
        <Card className="p-6 text-center">
          <p className="text-sm text-error-fg">{t("Não foi possível carregar a campanha.")}</p>
        </Card>
      </div>
    );
  }

  if (c.status !== "draft") {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        <h1 className="text-2xl font-semibold tracking-tight">{t("Editar campanha")}</h1>
        <Card className="space-y-3 p-4">
          <p className="text-sm">
            {t(
              "Esta campanha já foi preparada: cada pessoa da lista tem o texto que vai receber guardado. Para mudar o texto ou o público, volte a campanha para rascunho — isso descarta a lista montada.",
            )}
          </p>
          <p className="text-sm text-muted-foreground">
            {t("O ritmo você ajusta na própria tela da campanha, sem descartar nada.")}
          </p>
          <Button variant="outline" onClick={() => router.push(`/app/campaigns/${id}`)}>
            {t("Voltar para a campanha")}
          </Button>
        </Card>
      </div>
    );
  }

  const ehEmail = c.message_mode === "email";
  const ehOficial = !ehEmail && doCanal.data?.modo === "template";
  const providerDoCanal = (canais.data ?? []).find((c) => c.id === canal)?.provider ?? null;
  const modeloEscolhido =
    modelo && doCanal.data
      ? (doCanal.data.modelos.find(
          (m) => m.name === modelo.name && m.language === modelo.language,
        ) ?? null)
      : null;
  const modeloPronto =
    modelo !== null &&
    modeloEscolhido !== null &&
    variaveisIncompletas(modeloEscolhido, modelo.variables).length === 0;

  const podeSalvar =
    nome.trim() !== "" &&
    (ehEmail
      ? assunto.trim() !== "" && texto.trim() !== ""
      : canal !== "" && (ehOficial ? modeloPronto : texto.trim() !== "" || midia !== undefined)) &&
    temCriterio &&
    (baseLegal !== "legitimate_interest" || liaRef.trim() !== "");

  /**
   * Só o que a pessoa mudou desde a carga vai no PATCH. O formulário fica aberto
   * enquanto outra pessoa salva; reenviar o corpo/filtro antigos apagaria a
   * edição dela. O público é comparado pelo que a tela edita — os campos que ela
   * não mostra já viajam intactos dentro de `filtro`.
   */
  function corpoDaEdicao(filtroAtual: Record<string, unknown>): Record<string, unknown> {
    if (!original) return {};
    const corpo: Record<string, unknown> = {};
    if (nome.trim() !== original.nome) corpo.name = nome.trim();

    if (ehEmail) {
      if (assunto.trim() !== original.assunto) corpo.email_subject = assunto.trim();
      if (texto.trim() !== original.texto) corpo.message_body = texto.trim();
    } else {
      const trocouCanal = canal !== original.canal;
      const trocouModelo = JSON.stringify(modelo) !== JSON.stringify(original.modelo);
      if (trocouCanal) corpo.channel_session_id = canal;
      if (ehOficial && modelo && (trocouCanal || trocouModelo)) {
        corpo.message_mode = "template";
        corpo.provider_template_name = modelo.name;
        corpo.provider_template_language = modelo.language;
        corpo.provider_template_variables = modelo.variables;
      } else if (!ehOficial) {
        if (texto.trim() !== original.texto) corpo.message_body = texto.trim();
        if ((midia?.storage_path ?? null) !== (original.midia?.storage_path ?? null)) {
          corpo.midia = midia ?? null;
        }
      }
    }

    if (
      comAlgumaTag !== original.comAlgumaTag ||
      semTags !== original.semTags ||
      semInteracao !== original.semInteracao ||
      limite !== original.limite ||
      // Só o rascunho digitado (sem Enter) já muda o filtro e precisa viajar.
      pendenteComAlgumaTag !== null ||
      pendenteSemTags !== null
    ) {
      corpo.audience_filter = filtroAtual;
    }
    if (baseLegal !== original.baseLegal) corpo.base_legal = baseLegal;
    if ((liaRef.trim() || null) !== original.liaRef) corpo.lia_ref = liaRef.trim() || null;
    const trocouFunil = funil !== original.funil;
    if (trocouFunil) corpo.pipeline_id = funil || null;
    // Funnel e etapa andam juntos: trocar o funil sem mandar a etapa deixaria a
    // etapa do funil ANTIGO no registro (o padrão novo é a primeira do funil).
    if (trocouFunil || etapa !== original.etapa) corpo.stage_id = etapa || null;
    if (agente !== original.agente) corpo.agent_id = agente || null;
    return corpo;
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{t("Editar campanha")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("Enquanto é rascunho, tudo muda. Depois de preparada, só o ritmo.")}
        </p>
      </header>

      <Card className="space-y-4 p-4">
        <h2 className="font-medium">{t("Informações")}</h2>
        <div className="space-y-2">
          <Label htmlFor="e-nome">{t("Nome da campanha")}</Label>
          <Input id="e-nome" value={nome} onChange={(e) => setNome(e.target.value)} />
        </div>
        {!ehEmail && (
          <div className="space-y-2">
            <Label htmlFor="e-canal">{t("Enviar pelo número")}</Label>
            <select
              id="e-canal"
              className="h-9 w-full rounded-md border border-border bg-surface px-2 text-sm"
              value={canal}
              onChange={(e) => {
                setCanal(e.target.value);
                // Cada número tem os próprios modelos: o escolhido no outro não vale aqui.
                setModelo(null);
              }}
            >
              {(canais.data ?? []).map((s) => (
                <option key={s.id} value={s.id}>
                  {channelLabel(s, t)}
                </option>
              ))}
            </select>
          </div>
        )}
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t("Base legal do envio")}</legend>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="e-base-legal"
              checked={baseLegal === "consent"}
              onChange={() => setBaseLegal("consent")}
            />
            {t("Consentimento — estas pessoas pediram para receber")}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="e-base-legal"
              checked={baseLegal === "legitimate_interest"}
              onChange={() => setBaseLegal("legitimate_interest")}
            />
            {t("Interesse legítimo — com avaliação (LIA) registrada")}
          </label>
          {baseLegal === "legitimate_interest" && (
            <div className="space-y-2">
              <Label htmlFor="e-lia">{t("Referência da avaliação (LIA)")}</Label>
              <Input id="e-lia" value={liaRef} onChange={(e) => setLiaRef(e.target.value)} />
            </div>
          )}
        </fieldset>
      </Card>

      <Card className="space-y-4 p-4">
        <h2 className="font-medium">{t("Público")}</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="e-com-tags">{t("Com alguma destas etiquetas")}</Label>
            <EtiquetasDoPublico
              id="e-com-tags"
              value={comAlgumaTag}
              onChange={setComAlgumaTag}
              onPendente={setPendenteComAlgumaTag}
              rotulo={t("Com alguma destas etiquetas")}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="e-sem-tags">{t("Sem nenhuma destas etiquetas")}</Label>
            <EtiquetasDoPublico
              id="e-sem-tags"
              value={semTags}
              onChange={setSemTags}
              onPendente={setPendenteSemTags}
              rotulo={t("Sem nenhuma destas etiquetas")}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="e-silencio">{t("Sem falar com a gente há (dias)")}</Label>
            <Input
              id="e-silencio"
              type="number"
              min={1}
              value={semInteracao}
              onChange={(e) => setSemInteracao(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="e-limite">{t("Máximo de contatos nesta campanha")}</Label>
            <Input
              id="e-limite"
              type="number"
              min={1}
              value={limite}
              onChange={(e) => setLimite(e.target.value)}
            />
          </div>
        </div>
        <AvisoDeEtiquetasDesconhecidas
          comAlgumaTag={comAlgumaTag}
          semTags={semTags}
          comAlgumaTagPendente={pendenteComAlgumaTag}
          semTagsPendente={pendenteSemTags}
        />
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            disabled={!temCriterio || previa.isPending}
            onClick={async () => {
              const fresca = await campanha.refetch();
              const filtroAtual = montarFiltroComBase(
                (fresca.data?.audience_filter ?? filtroBase) as Partial<FiltroDeAudiencia>,
                { original, comAlgumaTag, semTags, semInteracao, limite, comAlgumaTagPendente: pendenteComAlgumaTag, semTagsPendente: pendenteSemTags },
              );
              previa.mutate({
                audience_filter: filtroAtual,
                message_body: ehOficial ? "" : texto,
                campaign_id: id,
                ...(ehEmail ? { canal: "email" as const } : {}),
                ...(ehOficial && modelo
                  ? {
                      modelo: {
                        channel_session_id: canal,
                        name: modelo.name,
                        language: modelo.language,
                        variables: modelo.variables,
                      },
                    }
                  : {}),
              });
            }}
          >
            {previa.isPending ? t("Contando…") : t("Ver quantas pessoas")}
          </Button>
          {previa.data && (
            <p className="text-sm">
              <strong>{previa.data.elegiveis}</strong> {t("podem receber")}
              {previa.data.excluidos > 0 ? ` · ${previa.data.excluidos} ${t("ficam de fora")}` : ""}
            </p>
          )}
          {previa.data?.truncado && (
            <p className="text-sm text-amber-600">
              {t(
                "O recorte bateu o teto de 20.000 negócios desta prévia — a lista pode estar incompleta. Refine o filtro para ver o todo.",
              )}
            </p>
          )}
        </div>
      </Card>

      {!ehEmail && (
      <Card className="space-y-4 p-4">
        <h2 className="font-medium">{t("Quem responder")}</h2>
        <p className="text-sm text-muted-foreground">
          {t(
            "Em branco, tudo segue como hoje: o card nasce no funil do número e quem atende é o agente publicado nele.",
          )}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="e-funil">{t("Vira card no funil")}</Label>
            <select
              id="e-funil"
              className="h-9 w-full rounded-md border border-border bg-surface px-2 text-sm"
              value={funil}
              onChange={(ev) => {
                setFunil(ev.target.value);
                setEtapa("");
              }}
            >
              <option value="">{t("Funil do número (padrão)")}</option>
              {(funis.data ?? []).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="e-etapa">{t("Na etapa")}</Label>
            <select
              id="e-etapa"
              className="h-9 w-full rounded-md border border-border bg-surface px-2 text-sm"
              value={etapa}
              onChange={(ev) => setEtapa(ev.target.value)}
              disabled={!funil}
            >
              <option value="">{t("Primeira etapa do funil")}</option>
              {(etapas.data ?? [])
                .filter((x) => !x.is_won && !x.is_lost)
                .map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
            </select>
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor="e-agente">{t("Quem atende a resposta")}</Label>
          <select
            id="e-agente"
            className="h-9 w-full rounded-md border border-border bg-surface px-2 text-sm"
            value={agente}
            onChange={(ev) => setAgente(ev.target.value)}
          >
            <option value="">{t("Agente publicado no número (padrão)")}</option>
            {(agentes.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
      </Card>
      )}

      <Card className="space-y-4 p-4">
        <h2 className="font-medium">{t("Mensagem")}</h2>
        {ehEmail ? (
          <ConteudoDoEmail
            assunto={assunto}
            onAssunto={setAssunto}
            texto={texto}
            onTexto={setTexto}
          />
        ) : ehOficial ? (
          <ModeloDaCampanha
            channelSessionId={canal}
            provider={providerDoCanal}
            valor={modelo}
            onChange={setModelo}
          />
        ) : (
          <>
            <Textarea
              rows={6}
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
              aria-label={t("Texto da mensagem")}
            />
            <PreviaComValores texto={texto} fonte="campanha" />
            <SeletorDeVariavel
              fonte="campanha"
              onInserir={(token) => setTexto((atual) => `${atual}${token}`)}
            />
            <p className="text-sm text-muted-foreground">{t('Para não depender do dado, ponha um texto de reserva: {{primeiro_nome|"aluno"}}.')}</p>
            <p className="text-sm text-muted-foreground">{t("Para variar a frase, escreva as opções entre chaves, separadas por barra: {olá|oi|e aí}. Cada pessoa recebe uma delas.")}</p>
            <ArquivoDaCampanha
              valor={midia}
              onChange={setMidia}
              urlInicial={midiaUrlInicial}
            />
          </>
        )}
      </Card>

      <div className="flex items-center justify-end gap-2">
        <Button variant="outline" onClick={() => router.push(`/app/campaigns/${id}`)}>
          {t("Cancelar")}
        </Button>
        <Button
          disabled={!podeSalvar || salvar.isPending}
          onClick={async () => {
            const fresca = await campanha.refetch();
            const filtroAtual = montarFiltroComBase(
              (fresca.data?.audience_filter ?? filtroBase) as Partial<FiltroDeAudiencia>,
              { original, comAlgumaTag, semTags, semInteracao, limite, comAlgumaTagPendente: pendenteComAlgumaTag, semTagsPendente: pendenteSemTags },
            );
            try {
              await salvar.mutateAsync(corpoDaEdicao(filtroAtual));
            } catch {
              // A recusa já virou aviso no `onError` do hook; ficar na tela
              // basta. Sem este catch a promessa rejeitada vaza para o console
              // como erro não tratado (#5624).
              return;
            }
            router.push(`/app/campaigns/${id}`);
          }}
        >
          {salvar.isPending ? t("Salvando…") : t("Salvar alterações")}
        </Button>
      </div>
    </div>
  );
}

function listar(bruto: string): string[] {
  return bruto
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function juntar(valor: unknown): string {
  return Array.isArray(valor) ? valor.filter((v) => typeof v === "string").join(", ") : "";
}
