"use client";
/**
 * Criar campanha (PRD §8).
 *
 * ═══ Por que SEÇÕES e não um wizard de cinco passos ═══
 *
 * O PRD recomenda o wizard; a ordem das perguntas aqui é a mesma dele
 * (Informações → Público → Mensagem → Entrega), mas numa página só. O wizard
 * acrescentaria estado de passo, navegação entre passos e rascunho parcial
 * gravado a cada etapa — máquina para um formulário que cabe numa tela. O que
 * ele daria de útil, que é não deixar apertar "enviar" antes de conferir, já
 * existe: criar uma campanha cria um RASCUNHO, e preparar/testar/iniciar são
 * ações da tela de detalhe, cada uma com sua confirmação.
 *
 * A prévia do público fica ao lado do filtro, e não depois: o número que o
 * operador precisa ver antes de apertar é "quantas pessoas isto pega".
 */
import { NativeSelect } from "@/components/ui/native-select";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  useCriarCampanha,
  useModelosDaCampanha,
  usePreviaDaAudiencia,
} from "@/hooks/campanhas/useCampanhas";
import { channelLabel, useChannelSessions } from "@/hooks/channels/useChannelSessions";
import { useT } from "@/hooks/i18n/useT";
import { useDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";
import { useAgentesPublicados, useEtapas, useFunis } from "@/hooks/campanhas/useDestinoDaCampanha";
import { ArquivoDaCampanha } from "@/components/campaigns/ArquivoDaCampanha";
import { ImportContactsDialog } from "@/components/contacts/ImportContactsDialog";
import { SeletorDeVariavel } from "@/components/variaveis/SeletorDeVariavel";
import { PreviaComValores } from "@/components/variaveis/PreviaComValores";
import {
  acrescentarEtiqueta,
  etiquetaDaLeva as gerarEtiquetaDaLeva,
} from "@/lib/campanhas/leva-da-planilha";
import type { MidiaDaAbordagem } from "@/lib/prospecting/midia-da-abordagem";

import { JanelaDeEnvio, janelaIncompleta } from "../_components/JanelaDeEnvio";
import { ConteudoDoEmail } from "../_components/ConteudoDoEmail";
import { AvisoDeEtiquetasDesconhecidas } from "../_components/AvisoDeEtiquetasDesconhecidas";
import { EtiquetasDoPublico, etiquetasDoFiltro } from "../_components/EtiquetasDoPublico";
import {
  ModeloDaCampanha,
  variaveisIncompletas,
  type EscolhaDoModelo,
} from "../_components/ModeloDaCampanha";
import {
  VelocidadeDaCampanha,
  variaveisParaOBroadcast,
  variaveisQueImpedemOBroadcast,
  type Velocidade,
} from "../_components/VelocidadeDaCampanha";

export function NovaCampanha({ emailLigado = false }: { emailLigado?: boolean }) {
  const t = useT();
  const router = useRouter();
  // A lista de números vem por react-query e o SSR nunca a tem; o shell
  // (`ConnectionHealthDot`) busca a mesma consulta antes de esta página
  // hidratar. Quando ela chegava primeiro, as `<option>` nasciam num render
  // comparado com um HTML só com "Escolha um número" (React #418) — o mesmo
  // caso do seletor do Inbox (#6697). Ver `hooks/ui/useDepoisDeMontar.ts`.
  const depoisDeMontar = useDepoisDeMontar();
  const sessoes = useChannelSessions();
  const canais = { data: depoisDeMontar ? sessoes.data : undefined };
  const criar = useCriarCampanha();
  const consulta = usePreviaDaAudiencia();

  const [nome, setNome] = useState("");
  const [canal, setCanal] = useState("");
  const [baseLegal, setBaseLegal] = useState<"consent" | "legitimate_interest">("consent");
  const [liaRef, setLiaRef] = useState("");
  const [comAlgumaTag, setComAlgumaTag] = useState("");
  // O texto AINDA digitado nos campos de etiquetas, sem Enter: conta na prévia e
  // no salvar, como o `<Input>` antigo em que o valor do campo era o filtro.
  const [pendenteComAlgumaTag, setPendenteComAlgumaTag] = useState<string | null>(null);
  /**
   * #5649 — a planilha de fora entra pela porta da importação de Contatos e
   * deixa em cada contato uma etiqueta única da leva; é por ela que o público
   * desta campanha é recortado. O estado fica aqui porque a leva é DA TELA: a
   * mesma etiqueta vale para todas as planilhas que a pessoa subir enquanto
   * monta esta campanha, e o resumo conta quem entrou.
   */
  const [planilhaAberta, setPlanilhaAberta] = useState(false);
  const [etiquetaDaLeva, setEtiquetaDaLeva] = useState("");
  // #6227 — o resumo da leva mostra QUEM ENTROU na lista (ganharam a etiqueta
  // dela: os novos e, com "acrescentar etiquetas", os que já existiam), e não
  // só os contatos criados.
  const [leva, setLeva] = useState<{
    importados: number;
    jaExistiam: number;
    entraramNaLista: number;
  } | null>(null);
  const [semTags, setSemTags] = useState("");
  const [pendenteSemTags, setPendenteSemTags] = useState<string | null>(null);
  const [semInteracao, setSemInteracao] = useState("");
  const [limite, setLimite] = useState("100");
  const [texto, setTexto] = useState("");
  /** #5310: a mídia do número por QR — referência devolvida pela rota de upload. */
  const [midia, setMidia] = useState<MidiaDaAbordagem | undefined>(undefined);
  const [intervalo, setIntervalo] = useState("");
  const [intervaloMax, setIntervaloMax] = useState("");
  const [janela, setJanela] = useState({ inicio: "", fim: "" });
  const [tetoDiario, setTetoDiario] = useState("");
  const [tetoHorario, setTetoHorario] = useState("");
  const [extras, setExtras] = useState<string[]>([]);
  const [funil, setFunil] = useState("");
  const [etapa, setEtapa] = useState("");
  const [agente, setAgente] = useState("");
  const [funilDoPublico, setFunilDoPublico] = useState("");
  const [etapaDoPublico, setEtapaDoPublico] = useState("");
  const [modelo, setModelo] = useState<EscolhaDoModelo | null>(null);
  const [velocidade, setVelocidade] = useState<Velocidade>("gradual");
  /**
   * Canal de e-mail (#3441). Ligado, a campanha não tem número: o remetente é a
   * conta Resend da organização e o endereço é o de cada contato. Quem recusa a
   * organização sem conta é o servidor — a tela não sabe (nem deve) se ela existe.
   */
  const [canalDeEmail, setCanalDeEmail] = useState(false);
  const [assunto, setAssunto] = useState("");

  // O que o número escolhido aceita: texto livre (QR) ou modelo aprovado
  // (oficial). Quem decide é o servidor, pela capability do canal.
  // E-mail não tem modelo: o hook nem consulta, porque não há número escolhido.
  const doCanal = useModelosDaCampanha(canalDeEmail ? "" : canal);
  const ehOficial = !canalDeEmail && doCanal.data?.modo === "template";
  // Rápida e broadcast só no número oficial: trocar para um número por QR volta
  // a gradual. O broadcast, só quando o provedor do número o faz.
  const transmissaoNoNumero = ehOficial && doCanal.data?.transmissao === true;
  const velocidadeEfetiva: Velocidade = !ehOficial
    ? "gradual"
    : velocidade === "transmissao" && !transmissaoNoNumero
      ? "rapida"
      : velocidade;
  const emBroadcast = velocidadeEfetiva === "transmissao";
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
  const variaveisDoBroadcast = variaveisParaOBroadcast(modeloEscolhido, modelo?.variables);
  const broadcastTravado = emBroadcast && variaveisQueImpedemOBroadcast(variaveisDoBroadcast).length > 0;

  const funis = useFunis();
  const etapas = useEtapas(funil || null);
  const etapasDoPublico = useEtapas(funilDoPublico || null);
  const agentes = useAgentesPublicados();

  const filtro = useMemo(
    () => ({
      com_alguma_tag: etiquetasDoFiltro(comAlgumaTag, pendenteComAlgumaTag),
      sem_tags: etiquetasDoFiltro(semTags, pendenteSemTags),
      sem_interacao_ha_dias: semInteracao ? Number(semInteracao) : null,
      funis: funilDoPublico ? [funilDoPublico] : [],
      etapas: etapaDoPublico ? [etapaDoPublico] : [],
      limite: Number(limite) || 100,
    }),
    [comAlgumaTag, semTags, pendenteComAlgumaTag, pendenteSemTags, semInteracao, funilDoPublico, etapaDoPublico, limite],
  );

  const temCriterio =
    filtro.com_alguma_tag.length > 0 ||
    filtro.sem_tags.length > 0 ||
    filtro.funis.length > 0 ||
    filtro.etapas.length > 0 ||
    filtro.sem_interacao_ha_dias !== null;

  const pedidoDaPrevia = useMemo(
    () => ({
      audience_filter: filtro,
      message_body: ehOficial ? "" : texto,
      ...(canalDeEmail ? { canal: "email" as const } : {}),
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
    }),
    [filtro, texto, canalDeEmail, canal, ehOficial, modelo],
  );
  // A pending or completed preview belongs only to the request that produced it.
  const previa =
    consulta.variables && consulta.variables !== pedidoDaPrevia
      ? { isPending: false, data: undefined }
      : consulta;

  const podeSalvar =
    (canalDeEmail || !janelaIncompleta(janela)) &&
    nome.trim() !== "" &&
    (canalDeEmail ? assunto.trim() !== "" && texto.trim() !== "" : canal !== "") &&
    // Com mídia, o texto vira legenda: a campanha pode sair sem legenda nenhuma.
    (ehOficial ? modeloPronto : texto.trim() !== "" || midia !== undefined) &&
    !broadcastTravado &&
    temCriterio &&
    (baseLegal !== "legitimate_interest" || liaRef.trim() !== "");

  /**
   * #5649 — abre o MESMO diálogo de Contatos › Importar CSV, com a etiqueta da
   * leva. A etiqueta nasce uma vez por tela: subir uma segunda planilha soma
   * contatos à mesma lista, em vez de trocar o recorte e deixar de fora quem já
   * tinha entrado.
   */
  function abrirPlanilha() {
    setEtiquetaDaLeva((atual) => atual || gerarEtiquetaDaLeva());
    setPlanilhaAberta(true);
  }

  function aoImportarDaLeva(d: {
    importados: number;
    jaExistiam: number;
    entraramNaLista: number;
    etiqueta: string | null;
  }) {
    setLeva({ importados: d.importados, jaExistiam: d.jaExistiam, entraramNaLista: d.entraramNaLista });
    // Even an import with zero inserts can tag existing contacts under the same filter.
    consulta.reset();
    const tag = d.etiqueta ?? etiquetaDaLeva;
    // O público passa a ser a leva; o que a pessoa já tinha digitado continua
    // valendo (a lista é a UNIÃO dos critérios, então a etiqueta só acrescenta).
    if (tag) setComAlgumaTag((atual) => acrescentarEtiqueta(atual, tag));
  }

  async function salvar() {
    let criada: Awaited<ReturnType<typeof criar.mutateAsync>>;
    try {
      criada = await criar.mutateAsync({
        name: nome.trim(),
        // Sem número, o canal é e-mail: `channel_session_id` fica de fora (o
        // esquema recusa número junto com `canal: "email"`), e o conteúdo é
        // assunto + corpo — a mesma conferência que a prévia usa.
        ...(canalDeEmail
          ? {
              canal: "email" as const,
              message_mode: "email" as const,
              email_subject: assunto.trim(),
              message_body: texto.trim(),
              channel_session_ids: [],
            }
          : {
              channel_session_id: canal,
              ...(ehOficial && modelo
                ? {
                    message_mode: "template" as const,
                    provider_template_name: modelo.name,
                    provider_template_language: modelo.language,
                    provider_template_variables: modelo.variables,
                  }
                : { message_body: texto.trim(), ...(midia ? { midia } : {}) }),
              channel_session_ids: ehOficial ? [] : extras,
            }),
        base_legal: baseLegal,
        lia_ref: liaRef.trim() || null,
        audience_filter: filtro,
        // Na rápida o intervalo não vale (a rajada tem o próprio espaçamento); no
        // broadcast a tela não oferece os máximos da campanha: a lista sai inteira,
        // e quem freia é o teto diário do número (`tetoDaTransmissao`).
        intervalo_segundos: intervalo && velocidadeEfetiva === "gradual" ? Number(intervalo) : null,
        intervalo_max_segundos:
          intervalo && intervaloMax && velocidadeEfetiva === "gradual" ? Number(intervaloMax) : null,
        velocidade: velocidadeEfetiva,
        janela_inicio_hora: !canalDeEmail && janela.inicio ? Number(janela.inicio) : null,
        janela_fim_hora: !canalDeEmail && janela.fim ? Number(janela.fim) : null,
        teto_diario: tetoDiario && !emBroadcast ? Number(tetoDiario) : null,
        teto_horario: tetoHorario && !emBroadcast ? Number(tetoHorario) : null,
        pipeline_id: funil || null,
        stage_id: etapa || null,
        agent_id: agente || null,
      });
    } catch {
      // A recusa (ex.: 409 "Este canal não envia campanhas.") já aparece na
      // tela pelo onError do hook; aqui ela só não escapa como rejeição não
      // tratada (#6378).
      return;
    }
    router.push(`/app/campaigns/${criada.id}`);
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{t("Nova campanha")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("Isto cria um rascunho. Nada é enviado antes de você preparar a lista e iniciar.")}
        </p>
      </header>

      <Card className="space-y-4 p-4">
        <h2 className="font-medium">{t("Informações")}</h2>
        <div className="space-y-2">
          <Label htmlFor="nome">{t("Nome da campanha")}</Label>
          <Input
            id="nome"
            value={nome}
            onChange={(e) => setNome(e.target.value)}
            placeholder={t("Ex.: Reativação de clientes parados")}
          />
        </div>
        {/* Doc 305 (A): a escolha do canal só existe com o módulo
            `campanha_por_email` ligado. Desligado, a campanha é de WhatsApp e o
            servidor recusa a de e-mail (`campanha_email_desligada`). */}
        {emailLigado && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t("Por onde a campanha fala")}</legend>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="canal-da-campanha"
              checked={!canalDeEmail}
              onChange={() => setCanalDeEmail(false)}
            />
            {t("WhatsApp (número conectado)")}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="canal-da-campanha"
              checked={canalDeEmail}
              onChange={() => setCanalDeEmail(true)}
            />
            {t("E-mail")}
          </label>
          {canalDeEmail && (
            <p className="text-sm text-muted-foreground">
              {t(
                "O e-mail sai pela conta Resend da organização: sem ela conectada, a campanha é recusada com o motivo.",
              )}
            </p>
          )}
        </fieldset>
        )}

        {!canalDeEmail && (
        <div className="space-y-2">
          <Label htmlFor="canal">{t("Enviar pelo número")}</Label>
          <NativeSelect
            id="canal"
            value={canal}
            onChange={(e) => {
              setCanal(e.target.value);
              // Cada número tem os próprios modelos: o escolhido no outro não vale aqui.
              setModelo(null);
            }}
          >
            <option value="">{t("Escolha um número")}</option>
            {(canais.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {channelLabel(c, t)}
              </option>
            ))}
          </NativeSelect>
          {canais.data?.length === 0 && (
            <p className="text-sm text-warning-fg">
              {t("Nenhum número conectado. Conecte um em Conexões antes de criar a campanha.")}
            </p>
          )}
        </div>
        )}

        {ehOficial && (canais.data ?? []).length > 1 && (
          <p className="text-sm text-muted-foreground">
            {t(
              "Campanha com modelo aprovado sai por um número só: cada número tem os próprios modelos na plataforma.",
            )}
          </p>
        )}
        {!canalDeEmail && !ehOficial && (canais.data ?? []).length > 1 && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t("Falar também por estes números")}</legend>
            <p className="text-sm text-muted-foreground">
              {t(
                "A campanha reveza entre os números marcados, escolhendo a cada envio o que tem mais folga no teto do dia. Quem já conversa com você por um deles recebe por esse mesmo, para não chegar de um número desconhecido.",
              )}
            </p>
            {(canais.data ?? [])
              .filter((c) => c.id !== canal)
              .map((c) => (
                <label key={c.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={extras.includes(c.id)}
                    onChange={(e) =>
                      setExtras((atual) =>
                        e.target.checked ? [...atual, c.id] : atual.filter((id) => id !== c.id),
                      )
                    }
                  />
                  {channelLabel(c, t)}
                </label>
              ))}
            {extras.length > 0 && (
              <p className="text-sm text-muted-foreground">
                {t(
                  "Atenção: o intervalo e os tetos da CAMPANHA somam todos os números. Para o rodízio aumentar o volume, deixe o ritmo da campanha em branco e cada número usa o dele.",
                )}
              </p>
            )}
          </fieldset>
        )}
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t("Base legal do envio")}</legend>
          <p className="text-sm text-muted-foreground">
            {t(
              "Quem recebe pode perguntar por que recebeu, e a resposta precisa existir antes do envio.",
            )}
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="base-legal"
              value="consent"
              checked={baseLegal === "consent"}
              onChange={() => setBaseLegal("consent")}
            />
            {t("Consentimento — estas pessoas pediram para receber")}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="base-legal"
              value="legitimate_interest"
              checked={baseLegal === "legitimate_interest"}
              onChange={() => setBaseLegal("legitimate_interest")}
            />
            {t("Interesse legítimo — com avaliação (LIA) registrada")}
          </label>
          {baseLegal === "legitimate_interest" && (
            <div className="space-y-2">
              <Label htmlFor="lia">{t("Referência da avaliação (LIA)")}</Label>
              <Input
                id="lia"
                value={liaRef}
                onChange={(e) => setLiaRef(e.target.value)}
                placeholder={t("Ex.: LIA-2026-01")}
              />
            </div>
          )}
        </fieldset>
      </Card>

      <Card className="space-y-4 p-4">
        <h2 className="font-medium">{t("Público")}</h2>
        <p className="text-sm text-muted-foreground">
          {t(
            "Escolha pelo menos um critério — uma lista sem recorte ninguém confere antes de apertar.",
          )}
        </p>
        {canalDeEmail && (
          <p className="text-sm text-muted-foreground">
            {t(
              "Só contatos com e-mail recebem esta campanha; quem não tem fica de fora e aparece na contagem.",
            )}
          </p>
        )}
        <div
          className="space-y-2 rounded-md border border-border bg-surface p-3"
          data-testid="planilha-na-campanha"
        >
          <p className="text-sm font-medium">{t("Lista de fora? Suba a planilha aqui")}</p>
          <p className="text-sm text-muted-foreground">
            {t(
              "O CSV entra pela mesma importação de Contatos — mesma validação, telefone normalizado, sem repetir quem já existe — e estes contatos passam a ser a lista desta campanha.",
            )}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" onClick={abrirPlanilha}>
              {t("Carregar planilha CSV")}
            </Button>
            {etiquetaDaLeva && (
              <span className="text-xs text-muted-foreground">
                {t("Etiqueta desta lista:")}{" "}
                <code className="rounded-sm bg-bg px-1 py-0.5 font-mono text-xs">
                  {etiquetaDaLeva}
                </code>
              </span>
            )}
          </div>
          {leva && (
            <p className="text-sm" data-testid="resumo-da-planilha">
              <strong>{leva.entraramNaLista}</strong>{" "}
              {t("contatos desta planilha entraram nesta lista")}
              {leva.jaExistiam > 0
                ? ` · ${leva.jaExistiam} ${t("já existiam no CRM e não entraram por esta lista")}`
                : ""}
            </p>
          )}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="com-tags">{t("Com alguma destas etiquetas")}</Label>
            <EtiquetasDoPublico
              id="com-tags"
              value={comAlgumaTag}
              onChange={setComAlgumaTag}
              onPendente={setPendenteComAlgumaTag}
              rotulo={t("Com alguma destas etiquetas")}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="sem-tags">{t("Sem nenhuma destas etiquetas")}</Label>
            <EtiquetasDoPublico
              id="sem-tags"
              value={semTags}
              onChange={setSemTags}
              onPendente={setPendenteSemTags}
              rotulo={t("Sem nenhuma destas etiquetas")}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="silencio">{t("Sem falar com a gente há (dias)")}</Label>
            <Input
              id="silencio"
              type="number"
              min={1}
              value={semInteracao}
              onChange={(e) => setSemInteracao(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="pub-funil">{t("Com negócio no funil")}</Label>
            <NativeSelect
              id="pub-funil"
              value={funilDoPublico}
              onChange={(e) => {
                setFunilDoPublico(e.target.value);
                setEtapaDoPublico("");
              }}
            >
              <option value="">{t("Qualquer um")}</option>
              {(funis.data ?? []).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-2">
            <Label htmlFor="pub-etapa">{t("Na etapa")}</Label>
            <NativeSelect
              id="pub-etapa"
              value={etapaDoPublico}
              onChange={(e) => setEtapaDoPublico(e.target.value)}
              disabled={!funilDoPublico}
            >
              <option value="">{t("Qualquer etapa")}</option>
              {(etapasDoPublico.data ?? []).map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-2">
            <Label htmlFor="limite">{t("Máximo de contatos nesta campanha")}</Label>
            <Input
              id="limite"
              type="number"
              min={1}
              max={5000}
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
            onClick={() => consulta.mutate(pedidoDaPrevia)}
          >
            {previa.isPending ? t("Contando…") : t("Ver quantas pessoas")}
          </Button>
          {previa.data && (
            <p className="text-sm">
              <strong>{previa.data.elegiveis}</strong> {t("podem receber")}
              {previa.data.excluidos > 0 ? ` · ${previa.data.excluidos} ${t("ficam de fora")}` : ""}
            </p>
          )}
        </div>
        {previa.data && previa.data.excluidos > 0 && (
          <ul className="space-y-1 text-sm text-muted-foreground">
            {Object.entries(previa.data.motivos).map(([motivo, quantos]) => (
              <li key={motivo}>
                {quantos} — {t(previa.data!.legenda[motivo] ?? motivo)}
              </li>
            ))}
          </ul>
        )}
        {previa.data?.truncado && (
          <p className="text-sm text-amber-600">
            {t(
              "O recorte bateu o teto de 20.000 negócios desta prévia — a lista pode estar incompleta. Refine o filtro para ver o todo.",
            )}
          </p>
        )}
      </Card>

      <Card className="space-y-4 p-4">
        <h2 className="font-medium">{t("Mensagem")}</h2>
        {canalDeEmail ? (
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
              placeholder={t("Escreva como você falaria com uma pessoa só.")}
              aria-label={t("Texto da mensagem")}
            />
            {!canalDeEmail && <ArquivoDaCampanha valor={midia} onChange={setMidia} />}
            <PreviaComValores texto={texto} fonte="campanha" />
            <div className="space-y-1 text-sm text-muted-foreground">
              <div className="flex items-center gap-2">
                <p>{t("Você pode usar:")}</p>
                <SeletorDeVariavel
                  fonte="campanha"
                  onInserir={(token) => setTexto((atual) => `${atual}${token}`)}
                />
              </div>
              <p>{t('Para não depender do dado, ponha um texto de reserva: {{primeiro_nome|"aluno"}}.')}</p>
              <p>
                {t(
                  "Quem não tiver o dado que a mensagem usa fica de fora, com o motivo na lista — mensagem com buraco não sai.",
                )}
              </p>
            </div>
          </>
        )}
      </Card>

      {/* E-mail não abre conversa: nada nasce no funil por causa dela. */}
      {!canalDeEmail && (
      <Card className="space-y-4 p-4">
        <h2 className="font-medium">{t("Quem responder")}</h2>
        <p className="text-sm text-muted-foreground">
          {t(
            "Em branco, tudo segue como hoje: o card nasce no funil do número e quem atende é o agente publicado nele.",
          )}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="funil">{t("Vira card no funil")}</Label>
            <NativeSelect
              id="funil"
              value={funil}
              onChange={(e) => {
                setFunil(e.target.value);
                setEtapa("");
              }}
            >
              <option value="">{t("Funil do número (padrão)")}</option>
              {(funis.data ?? []).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-2">
            <Label htmlFor="etapa">{t("Na etapa")}</Label>
            <NativeSelect
              id="etapa"
              value={etapa}
              onChange={(e) => setEtapa(e.target.value)}
              disabled={!funil}
            >
              <option value="">{t("Primeira etapa do funil")}</option>
              {(etapas.data ?? [])
                .filter((e) => !e.is_won && !e.is_lost)
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
            </NativeSelect>
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor="agente">{t("Quem atende a resposta")}</Label>
          <NativeSelect
            id="agente"
            value={agente}
            onChange={(e) => setAgente(e.target.value)}
          >
            <option value="">{t("Agente publicado no número (padrão)")}</option>
            {(agentes.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </NativeSelect>
          <p className="text-sm text-muted-foreground">
            {t(
              "Vale só para conversas que nascem desta campanha: quem já falava com você continua com quem o atendia. Quem aborda precisa saber dizer de onde veio o contato — essa resposta tem de estar no material do agente escolhido.",
            )}
          </p>
        </div>
      </Card>
      )}

      {/* O ritmo é do número (janela de 24h, teto por conexão): no e-mail não há
          número, e o envio é a fatia seguinte — não se promete aqui um controle
          que o despacho do e-mail ainda não obedece. */}
      {!canalDeEmail && (
      <Card className="space-y-4 p-4">
        <h2 className="font-medium">{t("Ritmo desta campanha")}</h2>
        {canal && (
          <VelocidadeDaCampanha
            valor={velocidadeEfetiva}
            onChange={setVelocidade}
            ehOficial={ehOficial}
            transmissao={transmissaoNoNumero ? { variaveis: variaveisDoBroadcast } : null}
          />
        )}
        <p className="text-sm text-muted-foreground">
          {t(
            "Em branco, vale o ritmo do número (Conexões › Proteção de envio). O que você puser aqui só pode deixar mais devagar.",
          )}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          {velocidadeEfetiva === "gradual" && (
            <div className="space-y-2">
              <Label htmlFor="intervalo">{t("Intervalo mínimo entre mensagens (segundos)")}</Label>
              <Input
                id="intervalo"
                type="number"
                min={1}
                value={intervalo}
                onChange={(e) => setIntervalo(e.target.value)}
              />
            </div>
          )}
          {velocidadeEfetiva === "gradual" && (
            <div className="space-y-2">
              <Label htmlFor="intervalo-max">{t("Intervalo máximo (segundos, opcional)")}</Label>
              <Input
                id="intervalo-max"
                type="number"
                min={1}
                value={intervaloMax}
                onChange={(e) => setIntervaloMax(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {t("Com o máximo, cada envio espera um tempo entre o mínimo e o máximo, para a lista não sair em ritmo de metrônomo. Em branco, a espera é sempre o mínimo.")}
              </p>
            </div>
          )}
          {!emBroadcast && (
            <div className="space-y-2">
              <Label htmlFor="teto">{t("Máximo por dia")}</Label>
              <Input
                id="teto"
                type="number"
                min={1}
                value={tetoDiario}
                onChange={(e) => setTetoDiario(e.target.value)}
              />
            </div>
          )}
          {!emBroadcast && (
            <div className="space-y-2">
              <Label htmlFor="teto-hora">{t("Máximo por hora")}</Label>
              <Input
                id="teto-hora"
                type="number"
                min={1}
                value={tetoHorario}
                onChange={(e) => setTetoHorario(e.target.value)}
              />
            </div>
          )}
          <JanelaDeEnvio prefixo="janela" valor={janela} onChange={setJanela} />
        </div>
      </Card>
      )}

      <ImportContactsDialog
        open={planilhaAberta}
        onOpenChange={setPlanilhaAberta}
        etiquetaDaLeva={etiquetaDaLeva || undefined}
        aoImportar={aoImportarDaLeva}
      />

      <div className="flex items-center justify-end gap-2">
        <Button variant="outline" onClick={() => router.push("/app/campaigns")}>
          {t("Cancelar")}
        </Button>
        <Button disabled={!podeSalvar || criar.isPending} onClick={() => void salvar()}>
          {criar.isPending ? t("Salvando…") : t("Salvar rascunho")}
        </Button>
      </div>
    </div>
  );
}
