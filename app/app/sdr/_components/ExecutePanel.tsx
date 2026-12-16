"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
  Check,
  Clock,
  EnvelopeSimple,
  Globe,
  MagnifyingGlass,
  Phone,
  SkipForward,
  CalendarPlus,
  WhatsappLogo,
  Buildings,
  UserCircle,
} from "@/lib/ui/icons";
import { cn } from "@/lib/utils";
import { LABELS } from "@/lib/cadence/constants";
import type { CadenceActivityType } from "@/lib/cadence/types";
import type { SdrActivity } from "../_client";
import { CallScript } from "./CallScript";

const ACTIVITY_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  email: EnvelopeSimple,
  phone_call: Phone,
  whatsapp: WhatsappLogo,
  linkedin_connection: Globe,
  linkedin_message: Globe,
  instagram: Globe,
  social_point: Globe,
  research: MagnifyingGlass,
};

interface ExecutePanelProps {
  activity: SdrActivity;
  onExecute: (params: {
    activityId: string;
    action: "done" | "skip" | "reschedule";
    result?: string;
    reschedule_to?: string;
  }) => void;
  isLoading: boolean;
}

export function ExecutePanel({ activity, onExecute, isLoading }: ExecutePanelProps) {
  const [result, setResult] = useState("");
  const [rescheduleDate, setRescheduleDate] = useState("");
  const [action, setAction] = useState<"done" | "skip" | "reschedule" | null>(null);

  const step = activity.cadence_steps;
  const cadence = step?.cadences;
  const activityType = step?.activity_type as CadenceActivityType;
  const Icon = ACTIVITY_ICONS[activityType] ?? Globe;
  const isPhoneCall = activityType === "phone_call";

  const leadName = activity.lead?.name ?? "Lead sem nome";
  const companyName = activity.lead?.company_name;
  const contactName = activity.contact?.display_name ?? activity.contact?.name;
  const contactPhone = activity.contact?.phone_number;
  const contactEmail = activity.contact?.email;

  const template = step?.activity_templates;

  function handleDone() {
    onExecute({
      activityId: activity.id,
      action: "done",
      result: result.trim() || undefined,
    });
  }

  function handleSkip() {
    onExecute({ activityId: activity.id, action: "skip" });
  }

  function handleReschedule() {
    if (!rescheduleDate) return;
    onExecute({
      activityId: activity.id,
      action: "reschedule",
      reschedule_to: new Date(rescheduleDate).toISOString(),
    });
  }

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="space-y-3 pb-4">
        <div className="flex items-center gap-2">
          <Icon className="h-5 w-5 text-muted-foreground" />
          <span className="text-sm font-medium text-muted-foreground">
            {LABELS[activityType] ?? activityType}
          </span>
          {step?.is_automatic && (
            <Badge variant="outline" className="text-[10px]">Auto</Badge>
          )}
        </div>
        <div>
          <span className="text-xs text-muted-foreground">
            {cadence?.name ?? "Cadencia"} - Dia {step?.day_number}
          </span>
        </div>
      </div>

      <Separator />

      {/* Lead/Contact info */}
      <div className="space-y-2 py-4">
        <div className="flex items-center gap-2">
          <UserCircle className="h-4 w-4 text-muted-foreground" />
          <span className="text-sm font-semibold">{leadName}</span>
        </div>
        {companyName && (
          <div className="flex items-center gap-2">
            <Buildings className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm text-muted-foreground">{companyName}</span>
          </div>
        )}
        {contactName && contactName !== leadName && (
          <div className="flex items-center gap-2">
            <UserCircle className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm text-muted-foreground">{contactName}</span>
          </div>
        )}
        <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
          {contactPhone && (
            <a href={`tel:${contactPhone}`} className="flex items-center gap-1 hover:text-foreground">
              <Phone className="h-3.5 w-3.5" /> {contactPhone}
            </a>
          )}
          {contactEmail && (
            <a href={`mailto:${contactEmail}`} className="flex items-center gap-1 hover:text-foreground">
              <EnvelopeSimple className="h-3.5 w-3.5" /> {contactEmail}
            </a>
          )}
        </div>
      </div>

      <Separator />

      {/* Call Script (SE-004 Phase 1) */}
      {isPhoneCall && (
        <div className="py-4">
          <CallScript
            instructions={step?.instructions ?? null}
            templateBody={template?.body ?? null}
            templateInstructions={template?.instructions ?? null}
            leadName={leadName}
            companyName={companyName ?? null}
          />
          <Separator className="mt-4" />
        </div>
      )}

      {/* Step notes */}
      {step?.notes && !isPhoneCall && (
        <div className="py-4">
          <p className="mb-1 text-xs font-medium uppercase text-muted-foreground">Instrucoes</p>
          <p className="whitespace-pre-wrap text-sm">{step.notes}</p>
          <Separator className="mt-4" />
        </div>
      )}

      {/* Actions */}
      <div className="mt-auto space-y-4 pt-4">
        {/* Result for "done" */}
        {action === "done" && (
          <div className="space-y-2">
            <label className="text-xs font-medium text-muted-foreground">
              Resultado (opcional)
            </label>
            <Textarea
              placeholder="Descreva o resultado da atividade..."
              value={result}
              onChange={(e) => setResult(e.target.value)}
              rows={3}
              className="resize-none text-sm"
            />
          </div>
        )}

        {/* Date for "reschedule" */}
        {action === "reschedule" && (
          <div className="space-y-2">
            <label className="text-xs font-medium text-muted-foreground">
              Reagendar para
            </label>
            <Input
              type="datetime-local"
              value={rescheduleDate}
              onChange={(e) => setRescheduleDate(e.target.value)}
              className="text-sm"
            />
          </div>
        )}

        <div className="flex gap-2">
          {action === null ? (
            <>
              <Button
                className="flex-1"
                onClick={() => setAction("done")}
              >
                <Check className="mr-1.5 h-4 w-4" />
                Concluir
              </Button>
              <Button
                variant="outline"
                onClick={() => setAction("reschedule")}
              >
                <CalendarPlus className="mr-1.5 h-4 w-4" />
                Reagendar
              </Button>
              <Button
                variant="ghost"
                onClick={handleSkip}
                disabled={isLoading}
              >
                <SkipForward className="mr-1.5 h-4 w-4" />
                Pular
              </Button>
            </>
          ) : action === "done" ? (
            <>
              <Button className="flex-1" onClick={handleDone} disabled={isLoading}>
                <Check className="mr-1.5 h-4 w-4" />
                Confirmar
              </Button>
              <Button variant="ghost" onClick={() => setAction(null)} disabled={isLoading}>
                Voltar
              </Button>
            </>
          ) : (
            <>
              <Button
                className="flex-1"
                onClick={handleReschedule}
                disabled={isLoading || !rescheduleDate}
              >
                <CalendarPlus className="mr-1.5 h-4 w-4" />
                Confirmar
              </Button>
              <Button variant="ghost" onClick={() => setAction(null)} disabled={isLoading}>
                Voltar
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
