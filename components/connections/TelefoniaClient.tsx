"use client";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery } from "@tanstack/react-query";

import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { Phone, Plus } from "@/lib/ui/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { useTelefoneExemplo } from "@/hooks/contacts/useTelefoneExemplo";
import {
  useCreatePhoneNumber,
  usePhoneNumbers,
  useUpdatePhoneNumber,
  type PhoneNumberRow,
} from "@/hooks/telefonia/usePhoneNumbers";
import type { RoutingMode } from "@/lib/schemas/phone-numbers";

/** Sentinela do Select — Radix rejeita `value=""` num SelectItem. */
const SEM_AGENTE = "__none__";

interface VoiceAgentOption {
  agent_id: string;
  name: string;
}

function useVoiceAgents() {
  return useQuery({
    queryKey: ["ai-agents-assignable", "voice"],
    queryFn: async () => {
      const res = await apiClient.get<{ data: VoiceAgentOption[] }>(
        "/api/v1/ai/agents/assignable?channel=voice",
      );
      return res.data;
    },
  });
}

const ROUTING_LABELS: Record<RoutingMode, string> = {
  ai: "IA responde",
  human: "Time humano",
  ai_then_human: "IA, depois time humano",
};

/**
 * Cadastro de números de voz (DID) da organização — a contraparte de
 * ConnectionsClient (QR) e CanalOficialClient (Meta), mesmo padrão: uma lista
 * do que já existe + um diálogo pra adicionar. O troncal SIP (host/usuário/
 * senha do provedor) NÃO aparece aqui — mora em Configurações › Trunk SIP
 * (`/app/settings/voip-trunk`), e a instalação pode fornecer um de reserva em
 * `VOIP_TRUNK_ENDPOINT`; aqui a organização escolhe o número, o modo de
 * atendimento e qual agente de voz atende.
 */
export function TelefoniaClient({ podeCriarAgente }: { podeCriarAgente: boolean }) {
  const t = useT();
  const router = useRouter();
  const telefoneExemplo = useTelefoneExemplo();
  const { data: numbers, isLoading } = usePhoneNumbers();
  const { data: voiceAgents, isSuccess: agentesCarregados } = useVoiceAgents();
  const createMut = useCreatePhoneNumber();
  const updateMut = useUpdatePhoneNumber();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogoDeAgenteAberto, setDialogoDeAgenteAberto] = useState(false);
  const [nomeDoAgente, setNomeDoAgente] = useState("");
  const criarAgente = useMutation({
    mutationFn: (name: string) =>
      apiClient.post<{ data: { id: string } }>("/api/v1/ai/agents", { name, channel: "voice" }),
    onSuccess: ({ data }) => {
      router.push(`/app/ai/agents/${data.id}`);
    },
  });

  const criandoOuAbrindoEditor = criarAgente.isPending || criarAgente.isSuccess;

  function abrirCriacaoDeAgente() {
    setDialogOpen(false);
    setDialogoDeAgenteAberto(true);
  }

  function aoMudarDialogoDeAgente(aberto: boolean) {
    if (criandoOuAbrindoEditor) return;
    setDialogoDeAgenteAberto(aberto);
    if (!aberto) {
      setNomeDoAgente("");
      criarAgente.reset();
    }
  }

  function salvarAgente(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    const nome = nomeDoAgente.trim();
    if (nome.length < 2 || criandoOuAbrindoEditor) return;
    criarAgente.mutate(nome);
  }

  const [form, setForm] = useState({
    number: "",
    label: "",
    routing_mode: "ai" as RoutingMode,
    default_ai_agent_id: SEM_AGENTE,
  });

  async function handleCreate() {
    const number = form.number.trim();
    if (number === "") return;
    try {
      await createMut.mutateAsync({
        number,
        label: form.label.trim() === "" ? null : form.label.trim(),
        routing_mode: form.routing_mode,
        default_ai_agent_id: form.default_ai_agent_id === SEM_AGENTE ? null : form.default_ai_agent_id,
        is_active: true,
      });
    } catch {
      // A recusa já foi mostrada pelo `onError` do hook (showApiError); aqui só
      // evitamos que a promessa rejeitada escape como erro não tratado.
      return;
    }
    setDialogOpen(false);
    setForm({ number: "", label: "", routing_mode: "ai", default_ai_agent_id: SEM_AGENTE });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="text-sm text-muted-foreground">
          {t(
            "Números que recebem ligações. Cada número aponta pra um agente de voz e um modo de atendimento.",
          )}
        </p>
        <div className="flex flex-wrap gap-2">
          {podeCriarAgente && (
            <Button variant="outline" onClick={abrirCriacaoDeAgente}>
              {t("Novo agente de voz")}
            </Button>
          )}
          <Button onClick={() => setDialogOpen(true)}>
            <Plus size={16} className="mr-1" />
            {t("Novo número")}
          </Button>
        </div>
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>
      ) : (numbers ?? []).length === 0 ? (
        <Card className="p-6 text-center text-sm text-muted-foreground">
          {t("Nenhum número cadastrado ainda.")}
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {(numbers ?? []).map((row) => (
            <PhoneNumberCard
              key={row.id}
              row={row}
              voiceAgents={voiceAgents ?? []}
              onUpdate={(patch) => updateMut.mutate({ id: row.id, ...patch })}
            />
          ))}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Novo número")}</DialogTitle>
            <DialogDescription>
              {t(
                "Cadastre o número (DID) que vai receber ligações. Ele usa o trunk SIP cadastrado em Configurações › Trunk SIP.",
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-3">
            <div className="space-y-1">
              <Label htmlFor="novo-numero-telefone">{t("Número (E.164)")}</Label>
              <Input
                id="novo-numero-telefone"
                placeholder={telefoneExemplo}
                value={form.number}
                onChange={(e) => setForm((f) => ({ ...f, number: e.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="novo-numero-rotulo">{t("Rótulo (opcional)")}</Label>
              <Input
                id="novo-numero-rotulo"
                placeholder={t("Ex.: Linha principal")}
                value={form.label}
                onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="novo-numero-modo">{t("Modo de atendimento")}</Label>
              <Select
                value={form.routing_mode}
                onValueChange={(v) => setForm((f) => ({ ...f, routing_mode: v as RoutingMode }))}
              >
                <SelectTrigger id="novo-numero-modo">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(ROUTING_LABELS) as RoutingMode[]).map((v) => (
                    <SelectItem key={v} value={v}>
                      {t(ROUTING_LABELS[v])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="novo-numero-agente">{t("Agente de voz")}</Label>
              <Select
                value={form.default_ai_agent_id}
                onValueChange={(v) => setForm((f) => ({ ...f, default_ai_agent_id: v }))}
              >
                <SelectTrigger id="novo-numero-agente">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={SEM_AGENTE}>{t("Nenhum agente")}</SelectItem>
                  {(voiceAgents ?? []).map((a) => (
                    <SelectItem key={a.agent_id} value={a.agent_id}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {agentesCarregados && voiceAgents?.length === 0 && (
                <div className="text-xs text-muted-foreground">
                  <p>{t("Ative um agente de voz para selecioná-lo aqui.")}</p>
                  {podeCriarAgente && (
                    <Button variant="link" className="h-auto p-0" onClick={abrirCriacaoDeAgente}>
                      {t("Novo agente de voz")}
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              {t("Cancelar")}
            </Button>
            <Button onClick={handleCreate} disabled={createMut.isPending || form.number.trim() === ""}>
              {createMut.isPending ? t("Salvando…") : t("Cadastrar")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialogoDeAgenteAberto} onOpenChange={aoMudarDialogoDeAgente}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Novo agente de voz")}</DialogTitle>
            <DialogDescription>
              {t("Depois de criar, configure e ative o agente no editor de voz.")}
            </DialogDescription>
          </DialogHeader>
          <form className="flex flex-col gap-4" onSubmit={salvarAgente}>
            <div className="space-y-2">
              <Label htmlFor="nome-agente-voz">{t("Nome")}</Label>
              <Input
                id="nome-agente-voz"
                required
                minLength={2}
                maxLength={120}
                value={nomeDoAgente}
                disabled={criandoOuAbrindoEditor}
                onChange={(e) => {
                  setNomeDoAgente(e.target.value);
                  if (criarAgente.isError) criarAgente.reset();
                }}
              />
              {criarAgente.isError && (
                <p role="alert" className="text-sm text-destructive">
                  {criarAgente.error instanceof ApiError && criarAgente.error.status < 500
                    ? criarAgente.error.message
                    : t("Não foi possível criar o agente.")}
                </p>
              )}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={criandoOuAbrindoEditor}
                onClick={() => aoMudarDialogoDeAgente(false)}
              >
                {t("Cancelar")}
              </Button>
              <Button type="submit" disabled={nomeDoAgente.trim().length < 2 || criandoOuAbrindoEditor}>
                {criandoOuAbrindoEditor ? t("Salvando…") : t("Criar agente de voz")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PhoneNumberCard({
  row,
  voiceAgents,
  onUpdate,
}: {
  row: PhoneNumberRow;
  voiceAgents: VoiceAgentOption[];
  onUpdate: (patch: {
    label?: string | null;
    routing_mode?: RoutingMode;
    default_ai_agent_id?: string | null;
    is_active?: boolean;
  }) => void;
}) {
  const t = useT();

  return (
    <Card className="flex flex-col gap-3 p-4 md:flex-row md:items-center md:justify-between">
      <div className="flex items-center gap-3">
        <Phone size={20} className="text-muted-foreground" />
        <div>
          <p className="font-medium">{row.number}</p>
          <p className="text-xs text-muted-foreground">{row.label ?? t("Sem rótulo")}</p>
        </div>
        <Badge variant={row.is_active ? "default" : "outline"}>
          {row.is_active ? t("Ativo") : t("Inativo")}
        </Badge>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Select
          value={row.routing_mode}
          onValueChange={(v) => onUpdate({ routing_mode: v as RoutingMode })}
        >
          <SelectTrigger className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(ROUTING_LABELS) as RoutingMode[]).map((v) => (
              <SelectItem key={v} value={v}>
                {t(ROUTING_LABELS[v])}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={row.default_ai_agent_id ?? SEM_AGENTE}
          onValueChange={(v) => onUpdate({ default_ai_agent_id: v === SEM_AGENTE ? null : v })}
        >
          <SelectTrigger className="w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={SEM_AGENTE}>{t("Nenhum agente")}</SelectItem>
            {voiceAgents.map((a) => (
              <SelectItem key={a.agent_id} value={a.agent_id}>
                {a.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className="flex items-center gap-2">
          <Switch
            checked={row.is_active}
            onCheckedChange={(v) => onUpdate({ is_active: v })}
            id={`ativo-${row.id}`}
          />
          <Label htmlFor={`ativo-${row.id}`} className="text-xs">
            {t("Ativo")}
          </Label>
        </div>
      </div>
    </Card>
  );
}
