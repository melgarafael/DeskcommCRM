"use client";
import { senderRoutesSchema, type SenderRoute } from "@/lib/ai/agents/sender-routes";
import * as React from "react";
import Link from "next/link";
import { useRouter as useNextRouter } from "next/navigation";
import { useTelefoneExemplo } from "@/hooks/contacts/useTelefoneExemplo";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { InputAction } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { ArrowRight, CaretLeft, Info, Plus, Trash, Warning } from "@/lib/ui/icons";
import { randomId } from "@/lib/random-id";
import { useAuth, usePermission } from "@/hooks/auth/AuthProvider";
import {
  useRouter as useRouterData,
  useUpdateRouter,
  useDeleteRouter,
  useSaveMembers,
  useTestRouter,
  useEstagiosDoFunil,
  type RouterDetailState,
  type RouterMemberInput,
  type RouterTestResult,
} from "@/hooks/ai/useRouters";
import type { ClassifierModelOption } from "@/lib/ai/classifier-models";
import type { ChannelSessionLite } from "../../agents/[id]/_components/AgentForm";
import { useFollowupFlows } from "@/hooks/followup/useFollowupFlows";
// #2155 — funil/etapa de DESTINO da intenção: o card vai para o funil do produto.
import { usePipelines } from "@/hooks/webhooks/useWebhookSources";
import { useT } from "@/hooks/i18n/useT";
import type { NumeroSemRoteador } from "../estado-dos-numeros";

interface AgentLite {
  id: string;
  name: string;
}

interface Props {
  routerId: string;
  initialState: RouterDetailState;
  agents: AgentLite[];
  channelSessions: ChannelSessionLite[];
  /** Só os modelos que esta organização consegue usar — ver lib/ai/classifier-models. */
  classifierModels: ClassifierModelOption[];
  /**
   * #4340 — o `channel_session` deste roteador saiu da lista de canais
   * oferecíveis (arquivado/removido). O selo passa a dizer "inativo" e a tela
   * diz o motivo. O `is_active` do formulário continua o GRAVADO: salvar outra
   * coisa não pode desativar o roteador sem o operador ter escolhido.
   */
  numeroRemovido?: boolean;
  /**
   * #4340 — números vivos desta empresa que ainda não têm roteador: os destinos
   * possíveis da ação "mover o roteador para o número novo". Vazio = nenhum
   * número livre (a tela mantém só o aviso).
   */
  numerosLivres?: NumeroSemRoteador[];
}

interface DraftMember extends RouterMemberInput {
  key: string;
}

const NONE = "__none__";
/** "deixa o sistema escolher" — grava null nos dois campos e volta ao padrão. */
const AUTO = "__auto__";

/**
 * A chave do seletor carrega provedor E modelo (`provider::model_id`) porque os
 * dois precisam ser gravados juntos: `resolveOrgLlmConfig` decide o provedor pela
 * config da ORGANIZAÇÃO, então um id de modelo salvo sozinho viaja para o
 * provedor errado e a classificação falha em toda mensagem.
 */
function classifierKeyFrom(config: Record<string, unknown> | null | undefined): string {
  const cfg = config ?? {};
  const model = cfg["classifier_model"];
  const provider = cfg["classifier_provider"];
  if (typeof model !== "string" || model.trim() === "") return AUTO;
  if (typeof provider !== "string" || provider.trim() === "") return AUTO;
  return `${provider}::${model}`;
}

/**
 * #2415 — o recorte que o baseline, o `currentMembers` (payload do PUT) e a
 * reidratação comparam: os mesmos campos de entrada/saída do membro. `?? null`
 * nos de destino porque o SSR legado chega sem `pipeline_id`/`stage_id` e
 * `undefined` não pode virar "tem destino" na comparação nem no salvamento.
 */
function camposDoMembro(m: {
  agent_id: string;
  intent_name: string;
  intent_description: string;
  examples: string[];
  flow_pointer_id?: string | null;
  pipeline_id?: string | null;
  stage_id?: string | null;
}): RouterMemberInput {
  return {
    agent_id: m.agent_id,
    intent_name: m.intent_name,
    intent_description: m.intent_description,
    examples: m.examples,
    flow_pointer_id: m.flow_pointer_id ?? null,
    pipeline_id: m.pipeline_id ?? null,
    stage_id: m.stage_id ?? null,
  };
}

export function RouterEditorClient({
  routerId,
  initialState,
  agents,
  channelSessions,
  classifierModels,
  numeroRemovido = false,
  numerosLivres = [],
}: Props) {
  const t = useT();
  const nextRouter = useNextRouter();
  const canManage = usePermission("ai.routers.manage");
  const canTest = usePermission("ai.routers.view");
  const { data } = useRouterData(routerId, initialState);
  const router = data?.router ?? initialState.router;
  const members = data?.members ?? initialState.members;

  const channel = channelSessions.find((c) => c.id === router.channel_session_id);
  const telefoneExemplo = useTelefoneExemplo();

  const [senderRoutes, setSenderRoutes] = React.useState<SenderRoute[]>(() => {
    const parsed = senderRoutesSchema.safeParse(router.config?.sender_routes ?? []);
    return parsed.success ? parsed.data : [];
  });
  const routesDirty =
    JSON.stringify(senderRoutes) !== JSON.stringify(router.config?.sender_routes ?? []);
  const [name, setName] = React.useState(router.name);
  const [isActive, setIsActive] = React.useState(router.is_active);
  // #4363 — a frase que o CLIENTE lê quando o classificador troca quem atende.
  // `""` = desligada (o padrão): a tela não precisa de um switch só para isto —
  // campo vazio é a ausência da frase, e o PATCH grava `null`.
  const [passagemAoCliente, setPassagemAoCliente] = React.useState(
    router.passagem_ao_cliente ?? "",
  );
  // #4750 — o TERCEIRO modo: a troca automática SILENCIOSA. Mora no `config`
  // (jsonb livre, sem coluna nem migration), ao lado da frase que ele desliga.
  // Ausente/não-booleana = desligado, que é o comportamento de antes.
  const [passagemSilenciosa, setPassagemSilenciosa] = React.useState(
    router.config?.passagem_silenciosa === true,
  );
  const [fallbackAgentId, setFallbackAgentId] = React.useState(router.fallback_agent_id ?? "");
  // Uma chave só para os dois campos: escolher modelo sem levar o provedor junto
  // manda o id para o provedor da ORG, e a classificação falha sempre.
  const [classifier, setClassifier] = React.useState(() => classifierKeyFrom(router.config));
  const [contextMessageCount, setContextMessageCount] = React.useState(() =>
    typeof router.config?.context_message_count === "number"
      ? router.config.context_message_count
      : 4,
  );
  const [draftMembers, setDraftMembers] = React.useState<DraftMember[]>(() =>
    members.map((m) => ({ ...m, key: m.id })),
  );
  // #2415 — o estado inicial do SSR e a resposta do React Query podem divergir
  // (o SELECT do page.tsx não trazia pipeline_id/stage_id; a API devolve os
  // dois). Sem esta reidratação, o draft ficava preso ao estado incompleto e o
  // destino do funil/etapa voltava para "Sem destino" a cada recarga. Só
  // reidrata quando o draft ainda reflete o estado ANTERIOR: edição local
  // pendente não é sobrescrita pelo refetch.
  // #2569 — esta reidratação só existe se a BUSCA existir: ela dispara quando
  // `members` muda, e `members` só muda se o detalhe ser buscado. Foi o que
  // faltou depois do #2415 — `useRouter` recebia o snapshot do SSR como
  // `initialData`, o React Query o tratava como dado fresco (staleTime de 30 s,
  // sem refetch em foco) e o GET nunca acontecia ao abrir a tela: o seletor
  // ficava em "Sem destino" mesmo com a API devolvendo o funil gravado. Por
  // isso o hook agora usa `placeholderData` (hooks/ai/useRouters.ts). O segundo
  // pedaço do #2569 — o DESENHO não esperar as listas para mostrar o destino que
  // já está no draft — está em `DestinoDoCard`.
  const prevMembers = React.useRef(members);
  React.useEffect(() => {
    const anterior = prevMembers.current;
    if (anterior === members) return;
    prevMembers.current = members;
    setDraftMembers((prev) => {
      const aindaRefleteOAnterior =
        JSON.stringify(prev.map(camposDoMembro)) === JSON.stringify(anterior.map(camposDoMembro));
      if (!aindaRefleteOAnterior) return prev;
      return members.map((m) => ({ ...m, key: m.id }));
    });
  }, [members]);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [testMessage, setTestMessage] = React.useState("");
  // #4340 — destino da ação de mover. Com um número só livre, ele já vem
  // escolhido: o caso comum (o número novo ÚNICO) vira um clique.
  const [novoNumero, setNovoNumero] = React.useState(
    numerosLivres.length === 1 ? numerosLivres[0]!.id : "",
  );
  const [movendoNumero, setMovendoNumero] = React.useState(false);

  const updateRouter = useUpdateRouter(routerId);
  const deleteRouter = useDeleteRouter();
  const saveMembers = useSaveMembers(routerId);
  const testRouter = useTestRouter(routerId);
  // Fluxos de atendimento disponíveis para amarrar a uma intenção (surface=atendimento).
  // Com o módulo desligado o seletor não existe: amarrar a um roteiro que não roda
  // seria prometer um comportamento que a instalação não tem.
  const { activeOrg } = useAuth();
  const roteirosLigados = activeOrg?.modulos_ligados?.includes("fluxos_atendimento") === true;
  const { data: atendimentoFlows } = useFollowupFlows({
    surface: "atendimento",
    enabled: roteirosLigados,
  });

  const baseline = React.useMemo(
    () => ({
      name: router.name,
      isActive: router.is_active,
      fallbackAgentId: router.fallback_agent_id ?? "",
      classifier: classifierKeyFrom(router.config),
      contextMessageCount:
        typeof router.config?.context_message_count === "number"
          ? router.config.context_message_count
          : 4,
      passagemAoCliente: router.passagem_ao_cliente ?? "",
      passagemSilenciosa: router.config?.passagem_silenciosa === true,
      members: members.map(camposDoMembro),
    }),
    [router, members],
  );

  const currentMembers = draftMembers.map(camposDoMembro);

  const dirty =
    routesDirty ||
    name !== baseline.name ||
    isActive !== baseline.isActive ||
    fallbackAgentId !== baseline.fallbackAgentId ||
    classifier !== baseline.classifier ||
    contextMessageCount !== baseline.contextMessageCount ||
    passagemAoCliente !== baseline.passagemAoCliente ||
    passagemSilenciosa !== baseline.passagemSilenciosa ||
    JSON.stringify(currentMembers) !== JSON.stringify(baseline.members);

  const memberErrors = draftMembers.map((m) => {
    if (!m.agent_id) return t("Escolha o agente que atende esta intenção.");
    if (m.intent_name.trim().length === 0) return t("Dê um nome curto para a intenção.");
    if (m.intent_description.trim().length === 0)
      return t("Descreva quando a IA deve escolher esta intenção.");
    return null;
  });
  const duplicateNames = new Set(
    draftMembers
      .map((m) => m.intent_name.trim().toLowerCase())
      .filter((n, i, arr) => n.length > 0 && arr.indexOf(n) !== i),
  );
  const isValid =
    senderRoutesSchema.safeParse(senderRoutes).success &&
    (!senderRoutes.length ||
      (!!fallbackAgentId && !senderRoutes.some((r) => r.agent_id === fallbackAgentId))) &&
    name.trim().length > 0 &&
    memberErrors.every((e) => e === null) &&
    draftMembers.every((m) => !duplicateNames.has(m.intent_name.trim().toLowerCase()));

  const saving = updateRouter.isPending || saveMembers.isPending;

  function patchMember(key: string, patch: Partial<DraftMember>) {
    setDraftMembers((prev) => prev.map((m) => (m.key === key ? { ...m, ...patch } : m)));
  }

  function addMember() {
    setDraftMembers((prev) => [
      ...prev,
      {
        key: randomId(),
        agent_id: "",
        intent_name: "",
        intent_description: "",
        examples: [],
        flow_pointer_id: null,
        pipeline_id: null,
        stage_id: null,
      },
    ]);
  }

  function removeMember(key: string) {
    setDraftMembers((prev) => prev.filter((m) => m.key !== key));
  }

  async function handleSave() {
    if (!isValid) {
      toast.error(t("Resolva os campos destacados antes de salvar."));
      return;
    }
    try {
      if (
        routesDirty ||
        name !== baseline.name ||
        isActive !== baseline.isActive ||
        fallbackAgentId !== baseline.fallbackAgentId ||
        classifier !== baseline.classifier ||
        contextMessageCount !== baseline.contextMessageCount ||
        passagemAoCliente !== baseline.passagemAoCliente ||
        passagemSilenciosa !== baseline.passagemSilenciosa
      ) {
        const [provider, modelId] = classifier.split("::");
        await updateRouter.mutateAsync({
          name,
          is_active: isActive,
          fallback_agent_id: fallbackAgentId || null,
          // #4363 — campo vazio DESLIGA a frase (o PATCH grava `null`), que é o
          // padrão do produto e o comportamento de antes desta mudança.
          passagem_ao_cliente: passagemAoCliente.trim() === "" ? null : passagemAoCliente.trim(),
          // O PATCH mescla `config` com a existente, então mandar só estes dois
          // campos preserva sticky/min_confidence.
          config: {
            ...(classifier === AUTO
              ? { classifier_model: null, classifier_provider: null }
              : { classifier_model: modelId, classifier_provider: provider }),
            context_message_count: contextMessageCount,
            // #4750 — o terceiro modo. Vai SEMPRE explícito (true/false), e o
            // PATCH mescla o `config`, então as outras chaves ficam intactas.
            passagem_silenciosa: passagemSilenciosa,
            sender_routes: senderRoutes,
          },
        });
      }
      if (JSON.stringify(currentMembers) !== JSON.stringify(baseline.members)) {
        await saveMembers.mutateAsync(currentMembers);
      }
      toast.success(t("Roteador salvo."));
    } catch (err) {
      showApiError(err);
    }
  }

  /**
   * #4340 — o gesto que faz o roteador acompanhar a troca de número. O PATCH
   * leva `channel_session_id` e a rota aplica a régua (só sai de número
   * removido / só entra em número vivo e sem roteador) e a auditoria "de X
   * para Y". Aqui não há regra: só o pedido e o desfecho.
   */
  async function handleMoverParaNumero() {
    if (!novoNumero) return;
    setMovendoNumero(true);
    try {
      await updateRouter.mutateAsync({ channel_session_id: novoNumero });
      toast.success(t("Roteador movido para o número novo."));
      setNovoNumero("");
      // O aviso de número removido e os números livres vêm do SSR (page.tsx);
      // invalidar o React Query não os recalcula.
      nextRouter.refresh();
    } catch (err) {
      showApiError(err);
    } finally {
      setMovendoNumero(false);
    }
  }

  function handleDelete() {
    deleteRouter.mutate(routerId, {
      onSuccess: () => {
        toast.success(t("Roteador removido."));
        nextRouter.push("/app/ai/routers");
      },
      onError: showApiError,
    });
  }

  function handleTest() {
    if (!testMessage.trim()) return;
    testRouter.mutate(testMessage, { onError: showApiError });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <Link
            href="/app/ai/routers"
            className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <CaretLeft size={14} aria-hidden /> {t("Roteadores")}
          </Link>
          {/* Estado EFETIVO: número removido não roteia, diga o que disser a linha. */}
          <Badge
            variant={router.is_active && !numeroRemovido ? "success" : "neutral"}
            className="text-xs"
            data-testid="estado-do-roteador"
          >
            {router.is_active && !numeroRemovido ? t("ativo") : t("inativo")}
          </Badge>
        </div>
        {canManage && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setDeleteOpen(true)}
            className="text-destructive"
          >
            <Trash /> {t("Excluir roteador")}
          </Button>
        )}
      </div>

      {numeroRemovido && (
        <Card
          className="flex flex-col gap-1 border-amber-500/40 bg-amber-500/5 p-4"
          data-testid="numero-removido"
        >
          <p className="flex items-center gap-2 text-sm font-medium text-amber-700 dark:text-amber-400">
            <Warning size={16} aria-hidden /> {t("Este roteador aponta para um número removido")}
          </p>
          <p className="text-xs text-muted-foreground">
            {t(
              "Nenhuma conversa chega neste roteador: o número foi removido do WhatsApp. Mova o roteador para o número novo para as conversas voltarem a ser classificadas — sem isso, elas caem no agente principal do número, sem decisão de intenção.",
            )}
          </p>
          {canManage && numerosLivres.length > 0 ? (
            <InputAction
              id="router-novo-numero"
              className="mt-2 sm:max-w-xl"
              label={t("Número novo")}
              action={
                <Button
                  type="button"
                  onClick={handleMoverParaNumero}
                  disabled={!novoNumero || movendoNumero || updateRouter.isPending}
                  data-testid="mover-roteador-de-numero"
                >
                  <ArrowRight /> {t("Mover roteador para este número")}
                </Button>
              }
            >
              {({ id }) => (
                <Select value={novoNumero || undefined} onValueChange={setNovoNumero}>
                  <SelectTrigger id={id}>
                    <SelectValue placeholder={t("Selecione um número")} />
                  </SelectTrigger>
                  <SelectContent>
                    {numerosLivres.map((numero) => (
                      <SelectItem key={numero.id} value={numero.id}>
                        {numero.rotulo}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </InputAction>
          ) : null}
          {canManage && numerosLivres.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t("Nenhum número livre para mover: conecte o número novo em Canais.")}
            </p>
          ) : null}
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <Card className="space-y-3 p-4">
            <h3 className="text-sm font-medium">{t("Identificação")}</h3>
            <div className="space-y-1">
              <Label htmlFor="router-name">{t("Nome")}</Label>
              <Input
                id="router-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={!canManage}
                maxLength={120}
              />
            </div>
            <div className="space-y-1">
              <Label>{t("Número de WhatsApp")}</Label>
              <p className="rounded-md border border-border/60 px-3 py-2 text-sm text-muted-foreground">
                {channel
                  ? `${channel.display_name}${channel.phone_number ? ` · ${channel.phone_number}` : ""}`
                  : t("Número removido")}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(
                  "O número não pode ser trocado depois de criado — crie outro roteador para um número diferente.",
                )}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Switch
                id="router-active"
                checked={isActive}
                onCheckedChange={setIsActive}
                disabled={!canManage}
              />
              <Label htmlFor="router-active">
                {isActive
                  ? t("Ativo — está roteando as conversas deste número")
                  : t("Inativo — não roteia nada")}
              </Label>
            </div>
          </Card>

          <Card className="space-y-3 p-4">
            <h3 className="text-sm font-medium">{t("Mensagem de passagem ao cliente")}</h3>
            <p className="text-xs text-muted-foreground">
              {t(
                "Sai uma vez, para o cliente, quando a intenção da mensagem dele leva a conversa para outro agente do roteador. Escreva no idioma em que vocês atendem.",
              )}
            </p>
            {/* #4750 — o TERCEIRO modo, na MESMA área da frase: é ele que a
                desliga. Ligado, nada vai ao cliente e o agente novo continua
                sem se apresentar. */}
            <div className="flex items-start gap-2 rounded-md border p-2">
              <Switch
                id="router-passagem-silenciosa"
                data-testid="passagem-silenciosa"
                checked={passagemSilenciosa}
                onCheckedChange={setPassagemSilenciosa}
                disabled={!canManage}
              />
              <div className="space-y-1">
                <Label htmlFor="router-passagem-silenciosa">
                  {t("Troca automática silenciosa")}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {passagemSilenciosa
                    ? t(
                        "Ligada: nada é enviado ao cliente e o agente novo continua a conversa sem se apresentar nem anunciar a troca.",
                      )
                    : t(
                        "Desligada: com frase abaixo, o cliente é avisado da troca; sem frase, o agente novo se apresenta com as palavras dele.",
                      )}
                </p>
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="router-passagem">{t("Frase enviada na troca")}</Label>
              <Textarea
                id="router-passagem"
                value={passagemAoCliente}
                onChange={(e) => setPassagemAoCliente(e.target.value)}
                disabled={!canManage}
                maxLength={1200}
                rows={3}
                placeholder={t("Ex.: Você está falando agora com o time de suporte. Já passei o seu caso para eles.")}
              />
              <p className="text-xs text-muted-foreground">
                {passagemSilenciosa
                  ? t("Com a troca silenciosa ligada, esta frase NÃO é enviada ao cliente.")
                  : passagemAoCliente.trim() === ""
                    ? t("Desligada: o agente novo se apresenta com as palavras dele.")
                    : t("Ligada: o cliente recebe esta frase uma vez, antes da resposta do agente novo.")}
              </p>
            </div>
          </Card>

          <Card className="space-y-3 p-4">
            <h3 className="text-sm font-medium">{t("Agente por número do remetente")}</h3>
            <p className="text-xs text-muted-foreground">
              {t(
                "Com regras nesta lista, o telefone vinculado à conversa escolhe o agente antes da IA. Os demais números usam o fallback público. Intenções, campanhas e o agente anterior não mudam essa escolha.",
              )}
            </p>
            {senderRoutes.map((route, index) => (
              <div key={index} className="space-y-2 rounded-md border p-2">
                <Label htmlFor={`sender-phone-${index}`}>{t("Telefone com DDI")}</Label>
                <Input
                  id={`sender-phone-${index}`}
                  value={route.phone ?? ""}
                  placeholder={telefoneExemplo}
                  disabled={!canManage}
                  onChange={(e) =>
                    setSenderRoutes((prev) =>
                      prev.map((r, i) => (i === index ? { ...r, phone: e.target.value } : r)),
                    )
                  }
                />
                <Label htmlFor={`sender-agent-${index}`}>{t("Agente reservado")}</Label>
                <Select
                  value={route.agent_id || NONE}
                  disabled={!canManage}
                  onValueChange={(value) =>
                    setSenderRoutes((prev) =>
                      prev.map((r, i) => (i === index ? { ...r, agent_id: value } : r)),
                    )
                  }
                >
                  <SelectTrigger id={`sender-agent-${index}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>{t("Escolha um agente")}</SelectItem>
                    {agents.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  variant="outline"
                  disabled={!canManage}
                  onClick={() => setSenderRoutes((prev) => prev.filter((_, i) => i !== index))}
                >
                  {t("Remover regra de remetente")}
                </Button>
              </div>
            ))}
            <Button
              variant="outline"
              disabled={!canManage || senderRoutes.length >= 100}
              onClick={() => setSenderRoutes((prev) => [...prev, { phone: "", agent_id: "" }])}
            >
              {t("Adicionar número do remetente")}
            </Button>
            {senderRoutes.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {t(
                  "Escolha abaixo um fallback público diferente dos agentes reservados. Salve antes de testar. O teste de classificação de texto não simula o número de origem.",
                )}
              </p>
            )}
          </Card>

          <Card className="space-y-3 p-4">
            <h3 className="text-sm font-medium">{t("Modelo que identifica a intenção")}</h3>
            <div className="space-y-1">
              <Label htmlFor="router-classifier">{t("Modelo do classificador")}</Label>
              <Select
                value={classifier}
                onValueChange={setClassifier}
                disabled={!canManage || classifierModels.length === 0}
              >
                <SelectTrigger id="router-classifier">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={AUTO}>
                    {t("Automático — usa o provedor da organização")}
                  </SelectItem>
                  {classifierModels.map((m) => (
                    <SelectItem
                      key={`${m.provider}::${m.model_id}`}
                      value={`${m.provider}::${m.model_id}`}
                    >
                      {m.display_name} · {m.provider}
                      {m.origem === "plataforma" ? ` (${t("chave desta instalação")})` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {classifierModels.length === 0
                  ? t(
                      "Nenhuma chave de IA utilizável nesta organização — cadastre uma em Agentes IA › Credenciais para poder escolher o modelo.",
                    )
                  : t(
                      "Só aparecem modelos de provedores com chave cadastrada aqui. Se a conta do provedor estiver sem crédito, a identificação falha e tudo cai no fallback.",
                    )}
              </p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="router-context-count">
                {t("Mensagens anteriores para o roteamento")}
              </Label>
              <Input
                id="router-context-count"
                type="number"
                min={0}
                max={16}
                step={1}
                value={contextMessageCount}
                disabled={!canManage}
                onChange={(e) =>
                  setContextMessageCount(Math.max(0, Math.min(16, Number(e.target.value) || 0)))
                }
              />
              <p className="text-xs text-muted-foreground">
                {t("Além da mensagem atual; inclui cliente e atendente.")}
              </p>
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">{t("Como funciona")}</summary>
                {t(
                  "Vale para a sua IA de sempre, que classifica com estas mensagens anteriores. O Jev recebe só a mensagem atual. Mais mensagens podem aumentar custo e demora.",
                )}
              </details>
            </div>
          </Card>

          <Card className="space-y-3 p-4">
            <h3 className="text-sm font-medium">{t("Se nenhuma intenção casar")}</h3>
            <div className="space-y-1">
              <Label htmlFor="router-fallback">{t("Agente de fallback")}</Label>
              <Select
                value={fallbackAgentId || NONE}
                onValueChange={(v) => setFallbackAgentId(v === NONE ? "" : v)}
                disabled={!canManage}
              >
                <SelectTrigger id="router-fallback">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>
                    {t("Nenhum — responde com o atendimento padrão")}
                  </SelectItem>
                  {agents.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Quando a IA não tem certeza do que o cliente quer, ela chama este agente em vez de travar a conversa.",
                )}
              </p>
            </div>
          </Card>

          <TestPanel
            isActive={router.is_active}
            canTest={canTest}
            message={testMessage}
            onMessageChange={setTestMessage}
            onTest={handleTest}
            result={testRouter.data}
            pending={testRouter.isPending}
          />
        </div>

        <div className="space-y-4">
          <Card className="space-y-3 p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-medium">{t("Intenções")}</h3>
                <p className="text-xs text-muted-foreground">
                  {t(
                    "Cada intenção descreve uma situação e diz qual agente deve assumir a conversa quando o cliente quer aquilo.",
                  )}
                </p>
              </div>
              {canManage && (
                <Button variant="outline" size="sm" onClick={addMember} className="shrink-0">
                  <Plus /> {t("Intenção")}
                </Button>
              )}
            </div>

            {draftMembers.length === 0 ? (
              <p className="rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
                {t(
                  "Nenhuma intenção ainda. Sem intenções, toda conversa cai direto no agente de fallback (ou fica sem resposta automática, se você não escolher um).",
                )}
              </p>
            ) : (
              <ul className="flex flex-col gap-3">
                {draftMembers.map((m, i) => (
                  <li key={m.key} className="rounded-md border border-border/60 p-3">
                    <IntentRow
                      member={m}
                      agents={agents}
                      flows={roteirosLigados ? (atendimentoFlows ?? []) : null}
                      disabled={!canManage}
                      error={memberErrors[i] ?? null}
                      duplicate={duplicateNames.has(m.intent_name.trim().toLowerCase())}
                      onChange={(patch) => patchMember(m.key, patch)}
                      onRemove={() => removeMember(m.key)}
                    />
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {canManage && (
            <div className="flex sm:justify-end">
              <Button
                onClick={handleSave}
                disabled={!dirty || !isValid || saving}
                className="w-full sm:w-auto"
              >
                {saving ? t("Salvando…") : t("Salvar")}
              </Button>
            </div>
          )}
        </div>
      </div>

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("Excluir")} &ldquo;{router.name}&rdquo;?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                "O número volta a ser atendido pelos gatilhos normais dos agentes (sem roteamento por intenção). As intenções deste roteador são apagadas junto. Não é possível desfazer.",
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete}>{t("Excluir")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/**
 * #2155 — para onde o CARD vai quando a intenção casa. Sem destino, o agente é
 * escolhido e o negócio fica no funil de entrada (o defeito da issue): o agente
 * do produto não escreve num funil que não é o dele. `pipeline_id` sozinho vale —
 * a etapa vira a primeira aberta do funil.
 */
function DestinoDoCard({
  pipelineId,
  stageId,
  disabled,
  onChange,
}: {
  pipelineId: string | null;
  stageId: string | null;
  disabled: boolean;
  onChange: (patch: Partial<DraftMember>) => void;
}) {
  const t = useT();
  const { data: pipelinesRes } = usePipelines();
  const pipelines = pipelinesRes?.data ?? [];
  // #2569 — as etapas vêm da rota LEVE do funil, não do quadro inteiro: o seletor
  // de etapa é uma pergunta de configuração e não pode esperar (nem depender)
  // do payload de leads/anexos/tarefas do Kanban.
  const { data: estagiosDoFunil } = useEstagiosDoFunil(pipelineId);
  const stages = estagiosDoFunil ?? [];
  /**
   * #2569 — o id gravado manda; o NOME é o que a lista de funis/etapas traz
   * depois. Enquanto ela não volta (ou se o funil gravado já foi arquivado e
   * saiu da lista), o gatilho NÃO pode ficar vazio nem cair no "Sem destino":
   * as duas leituras dizem que a intenção não tem destino, que é exatamente o
   * relato da issue. O gatilho diz que há destino e o nome chega no lugar
   * quando a lista chega.
   */
  const rotuloDoFunil =
    pipelineId === null
      ? undefined
      : (pipelines.find((pl) => pl.id === pipelineId)?.name ?? t("Funil selecionado"));
  const rotuloDaEtapa =
    stageId === null
      ? t("Primeira etapa aberta")
      : (stages.find((st) => st.id === stageId)?.name ?? t("Etapa selecionada"));
  return (
    <div className="flex flex-wrap items-end gap-2" data-testid="seletor-de-destino">
      <div className="min-w-48 flex-1 space-y-1">
        <Label>{t("Funil de destino (opcional)")}</Label>
        <Select
          value={pipelineId ?? NONE}
          onValueChange={(v) =>
            // trocar de funil invalida a etapa: ela não pertence ao funil novo.
            onChange(
              v === NONE
                ? { pipeline_id: null, stage_id: null }
                : { pipeline_id: v, stage_id: null },
            )
          }
          disabled={disabled}
        >
          <SelectTrigger aria-label={t("Funil de destino (opcional)")}>
            <SelectValue placeholder={t("Sem destino — só escolher o agente")}>{rotuloDoFunil}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>{t("Sem destino — só escolher o agente")}</SelectItem>
            {pipelines.map((pl) => (
              <SelectItem key={pl.id} value={pl.id}>
                {pl.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {pipelineId !== null && (
        <div className="min-w-40 flex-1 space-y-1">
          <Label>{t("Etapa de destino")}</Label>
          <Select
            value={stageId ?? AUTO}
            onValueChange={(v) => onChange({ stage_id: v === AUTO ? null : v })}
            disabled={disabled}
          >
            <SelectTrigger aria-label={t("Etapa de destino")}>
              <SelectValue placeholder={t("Primeira etapa aberta")}>{rotuloDaEtapa}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={AUTO}>{t("Primeira etapa aberta")}</SelectItem>
              {stages.map((st) => (
                <SelectItem key={st.id} value={st.id}>
                  {st.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );
}

function IntentRow({
  member,
  agents,
  flows,
  disabled,
  error,
  duplicate,
  onChange,
  onRemove,
}: {
  member: DraftMember;
  agents: AgentLite[];
  /** `null` = módulo de roteiros desligado: o seletor não aparece. */
  flows: Array<{ id: string; name: string }> | null;
  disabled: boolean;
  error: string | null;
  duplicate: boolean;
  onChange: (patch: Partial<DraftMember>) => void;
  onRemove: () => void;
}) {
  const t = useT();
  const idDoNome = React.useId();
  const idDaDescricao = React.useId();
  const idDoAgente = React.useId();
  const idDoFluxo = React.useId();
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <div className="flex-1 space-y-1">
          <Label htmlFor={idDoNome}>{t("Nome da intenção")}</Label>
          <Input
            id={idDoNome}
            value={member.intent_name}
            onChange={(e) => onChange({ intent_name: e.target.value })}
            placeholder={t("Ex.: quer comprar")}
            disabled={disabled}
            maxLength={120}
            aria-invalid={duplicate}
          />
        </div>
        <div className="flex-1 space-y-1">
          <Label htmlFor={idDoAgente}>{t("Agente que atende")}</Label>
          <Select
            value={member.agent_id || undefined}
            onValueChange={(v) => onChange({ agent_id: v })}
            disabled={disabled}
          >
            <SelectTrigger id={idDoAgente}>
              <SelectValue placeholder={t("Selecione o agente")} />
            </SelectTrigger>
            <SelectContent>
              {agents.map((a) => (
                <SelectItem key={a.id} value={a.id}>
                  {a.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {!disabled && (
          <Button
            variant="ghost"
            size="icon"
            className="mt-5 shrink-0"
            onClick={onRemove}
            aria-label={t("Remover intenção")}
          >
            <Trash />
          </Button>
        )}
      </div>
      <div className="space-y-1">
        <Label htmlFor={idDaDescricao}>{t("Quando escolher esta intenção")}</Label>
        <Textarea
          id={idDaDescricao}
          value={member.intent_description}
          onChange={(e) => onChange({ intent_description: e.target.value })}
          placeholder={t(
            "Escreva como explicaria para um atendente novo: em que situação o cliente cai aqui.",
          )}
          disabled={disabled}
          rows={2}
          maxLength={2000}
        />
      </div>
      {flows !== null && (
        <div className="space-y-1" data-testid="seletor-de-roteiro">
          <Label htmlFor={idDoFluxo}>{t("Fluxo de atendimento (opcional)")}</Label>
          <Select
            value={member.flow_pointer_id ?? NONE}
            onValueChange={(v) => onChange({ flow_pointer_id: v === NONE ? null : v })}
            disabled={disabled}
          >
            <SelectTrigger id={idDoFluxo}>
              <SelectValue placeholder={t("Nenhum — só roteia o agente")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>{t("Nenhum — só roteia o agente")}</SelectItem>
              {flows.map((f) => (
                <SelectItem key={f.id} value={f.id}>
                  {f.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            {t(
              "Quando a intenção casar, este fluxo começa e as perguntas dele guiam o atendimento até o cliente completar.",
            )}
          </p>
        </div>
      )}
      <DestinoDoCard
        pipelineId={member.pipeline_id ?? null}
        stageId={member.stage_id ?? null}
        disabled={disabled}
        onChange={onChange}
      />
      <ExamplesInput
        value={member.examples}
        onChange={(examples) => onChange({ examples })}
        disabled={disabled}
      />
      {duplicate ? (
        <p className="text-xs text-destructive">{t("Já existe outra intenção com este nome.")}</p>
      ) : error ? (
        <p className="text-xs text-destructive">{error}</p>
      ) : null}
    </div>
  );
}

function ExamplesInput({
  value,
  onChange,
  disabled,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const [draft, setDraft] = React.useState("");

  function add(ex: string) {
    const trimmed = ex.trim();
    if (!trimmed || value.includes(trimmed) || value.length >= 10) return;
    onChange([...value, trimmed]);
    setDraft("");
  }

  function remove(ex: string) {
    onChange(value.filter((x) => x !== ex));
  }

  return (
    <div className="space-y-1">
      <Label>{t("Frases de exemplo (opcional)")}</Label>
      <div className="flex flex-wrap gap-1 rounded-md border border-border/60 p-2">
        {value.map((ex) => (
          <button
            key={ex}
            type="button"
            onClick={() => !disabled && remove(ex)}
            className="group flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs hover:bg-destructive/15"
            disabled={disabled}
            aria-label={`${t("Remover exemplo")} ${ex}`}
          >
            {ex}
            <span className="text-muted-foreground group-hover:text-destructive">×</span>
          </button>
        ))}
        {value.length === 0 ? (
          <span className="text-xs text-muted-foreground">{t("Sem frases de exemplo.")}</span>
        ) : null}
      </div>
      {!disabled && (
        <div className="flex gap-2">
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add(draft);
              }
            }}
            placeholder={t("Ex.: quanto custa? (Enter)")}
            disabled={value.length >= 10}
            maxLength={200}
          />
          <button
            type="button"
            className="rounded-md border border-border/60 px-3 text-xs hover:bg-muted"
            onClick={() => add(draft)}
            disabled={draft.trim() === ""}
          >
            {t("Adicionar")}
          </button>
        </div>
      )}
    </div>
  );
}

function TestPanel({
  isActive,
  canTest,
  message,
  onMessageChange,
  onTest,
  result,
  pending,
}: {
  isActive: boolean;
  canTest: boolean;
  message: string;
  onMessageChange: (v: string) => void;
  onTest: () => void;
  /**
   * O tipo vem do hook, não é redeclarado aqui. Enquanto eram duas declarações
   * do mesmo contrato, a próxima mudança acertava uma só — foi assim que a rota
   * passou a poder devolver ausência e este lado continuou prometendo número.
   */
  result: RouterTestResult | undefined;
  pending: boolean;
}) {
  const t = useT();
  // A guarda é sobre a CONFIANÇA, não sobre o campo vizinho. Antes, os três
  // renders checavam `intent_name` e por acaso concordavam — ninguém havia
  // escrito que um vale só com o outro. Bastaria um quarto render sem a guarda
  // para o valor ausente aparecer na tela.
  // O valor sai para um const ANTES do JSX para que o TypeScript o estreite lá
  // dentro. Sem ele, o render precisava de `(result.confidence ?? 0)` — e um
  // `?? 0` sobre confiança, dentro do PR que existe para extingui-lo, é a
  // definição de padrão que volta pela porta dos fundos. A cerca em
  // `tests/unit/confianca-do-handoff-nao-e-similaridade.test.ts` passou a cobrir
  // `app/app/ai` por causa desta linha.
  //
  // Decidindo (e com a IA de sempre respondendo), em produção vale a escolha do
  // Jev — e este bloco diz o que ACONTECERIA, então lê inteiro o lado que vale.
  // Lendo a intenção e a confiança da IA ao lado do agente do Jev, ele dizia
  // "cairia no atendimento padrão" com o agente do Jev logo abaixo.
  const vale = result?.jev?.decide ? result.jev : result;
  const confianca = vale?.confidence ?? null;
  const abaixoDoMinimo =
    confianca !== null && result !== undefined && confianca < result.min_confidence;
  return (
    <Card className="space-y-3 p-4">
      <CardHeader className="p-0">
        <CardTitle className="text-sm">{t("Testar classificação")}</CardTitle>
        <CardDescription>
          {t(
            "Escreva uma frase como um cliente escreveria e veja qual intenção e qual agente o roteador escolheria — sem afetar nenhuma conversa real.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 p-0">
        {!isActive && (
          <div className="flex items-start gap-2 rounded-md bg-accent-soft p-3 text-xs text-text-muted">
            <Info className="mt-0.5 shrink-0" aria-hidden />
            <p>{t("Ative o roteador para poder testar a classificação.")}</p>
          </div>
        )}
        <Textarea
          value={message}
          onChange={(e) => onMessageChange(e.target.value)}
          placeholder={t("Ex.: oi, quero saber o preço do plano premium")}
          rows={2}
          maxLength={4000}
          disabled={!canTest || !isActive}
        />
        <Button
          variant="outline"
          size="sm"
          onClick={onTest}
          disabled={!canTest || !isActive || pending || !message.trim()}
        >
          {pending ? t("Testando…") : t("Testar classificação")}
          {!pending && <ArrowRight />}
        </Button>
        {result && (
          <div
            className="rounded-md border border-border/60 p-3 text-sm"
            data-testid="teste-resultado"
          >
            <p>
              {t("Intenção")}:{" "}
              <span className="font-medium">{vale?.intent_name ?? t("nenhuma casou")}</span>
              {confianca !== null && (
                <span className="ml-2 text-xs text-muted-foreground">
                  {t("confiança")} {(confianca * 100).toFixed(0)}%
                </span>
              )}
            </p>
            {abaixoDoMinimo && confianca !== null && (
              <p className="text-xs text-amber-600">
                {t("Confiança")} {(confianca * 100).toFixed(0)}% — {t("abaixo do mínimo de")}{" "}
                {(result.min_confidence * 100).toFixed(0)}%,{" "}
                {t("cairia no atendimento padrão em produção.")}
              </p>
            )}
            <p>
              {t("Agente que atenderia")}:{" "}
              <span className="font-medium" data-testid="teste-agente-que-atenderia">
                {vale?.agent_name ?? t("nenhum (sem fallback)")}
              </span>
            </p>
          </div>
        )}
        {result?.jev && <EscolhasLadoALado result={result} jev={result.jev} />}
      </CardContent>
    </Card>
  );
}

/**
 * A escolha da IA de sempre e a do Jev, lado a lado, na mesma frase — é aqui que
 * quem configura vê se os dois levariam o cliente ao MESMO agente antes de
 * deixar o Jev decidir. Nada disto é gravado como comparação (só o atendimento
 * de verdade conta no cartão do Jev).
 */
function EscolhasLadoALado({
  result,
  jev,
}: {
  result: RouterTestResult;
  jev: NonNullable<RouterTestResult["jev"]>;
}) {
  const t = useT();
  const porcento = (n: number) => `${(n * 100).toFixed(0)}%`;
  const jevAbaixoDoMinimo =
    jev.intent_name !== null && jev.confidence !== null && jev.confidence < result.min_confidence;
  // A mesma marca dos dois lados: decidindo, o bloco de cima lê só o Jev, e a
  // escolha da IA abaixo do mínimo (que leva ao de reserva) ficava sem motivo.
  const iaAbaixoDoMinimo =
    result.intent_name !== null &&
    result.confidence !== null &&
    result.confidence < result.min_confidence;
  return (
    <div className="grid gap-2 sm:grid-cols-2" data-testid="teste-com-o-jev">
      <div
        className="rounded-md border border-border/60 p-3 text-sm"
        data-testid="teste-escolha-da-ia"
      >
        <p className="text-xs text-muted-foreground">{t("Sua IA escolheu")}</p>
        <p className="font-medium">
          {result.ia_consultada === false
            ? t("Não foi necessário consultar a IA de sempre.")
            : result.confidence === null
              ? t("não respondeu")
              : (result.agent_name ?? t("nenhum (sem fallback)"))}
        </p>
        {result.confidence !== null && (
          <p className="text-xs text-muted-foreground">
            {result.intent_name ?? t("nenhuma intenção")} · {porcento(result.confidence)}
            {iaAbaixoDoMinimo && ` — ${t("abaixo do mínimo")}`}
          </p>
        )}
      </div>
      <div
        className="rounded-md border border-border/60 p-3 text-sm"
        data-testid="teste-escolha-do-jev"
      >
        <p className="text-xs text-muted-foreground">{t("O Jev escolheu")}</p>
        <p className="font-medium">
          {jev.respondeu ? (jev.agent_name ?? t("nenhum (sem fallback)")) : t("não respondeu")}
        </p>
        {/* Sem motivo, "não respondeu" não levava a lugar nenhum: o porquê (a
            chave, o crédito, o roteador sem intenções) está no cartão dele. */}
        {!jev.respondeu && (
          <Link className="text-xs underline underline-offset-4" href="/app/ai/providers">
            {t("Ver o motivo no cartão do Jev")}
          </Link>
        )}
        {jev.respondeu && jev.confidence !== null && (
          <p className="text-xs text-muted-foreground">
            {jev.intent_name ?? t("nenhuma intenção")} · {porcento(jev.confidence)}
            {jevAbaixoDoMinimo && ` — ${t("abaixo do mínimo")}`}
          </p>
        )}
      </div>
      <p className="text-xs text-muted-foreground sm:col-span-2" data-testid="teste-quem-decide">
        {result.modo_roteador === "sob_demanda" && jev.estado === "decidindo"
          ? jev.decide
            ? t("O Jev decidiu sozinho; a IA de sempre não foi chamada.")
            : t(
                "O Jev precisou de reserva. A IA de sempre foi consultada; sem resposta válida, valem as regras de fallback do roteador.",
              )
          : jev.decide
            ? t(
                "O Jev decide esta tarefa: em produção, vale a escolha dele, e a sua IA fica de reserva.",
              )
            : jev.estado === "observando"
              ? // Sem a resposta da IA não há "escolha da sua IA": vale a regra de sempre.
                result.confidence === null
                ? t(
                    "O Jev só observa esta tarefa. Sem a resposta da sua IA, em produção vale a regra de sempre: o agente que já atendia a conversa ou o “Agente de fallback” do roteador.",
                  )
                : t("O Jev só observa esta tarefa: em produção, vale a escolha da sua IA.")
              : // Sem a resposta da IA, vale a regra de sempre, tenha o Jev respondido ou não (R2).
                result.confidence === null
                ? t(
                    "O Jev decide esta tarefa, mas sem a resposta da sua IA vale a regra de sempre — nunca só o Jev.",
                  )
                : t(
                    "O Jev decide esta tarefa, mas não respondeu: em produção, a sua IA decidiria no lugar dele.",
                  )}
      </p>
    </div>
  );
}
