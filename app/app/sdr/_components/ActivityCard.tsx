"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ArrowRight,
  Clock,
  EnvelopeSimple,
  Globe,
  MagnifyingGlass,
  Phone,
  WhatsappLogo,
} from "@/lib/ui/icons";
import { cn } from "@/lib/utils";
import type { CadenceActivityType } from "@/lib/cadence/types";
import type { SdrActivity } from "../_client";

const ACTIVITY_ICONS: Record<CadenceActivityType, React.ComponentType<{ className?: string; weight?: string }>> = {
  email: EnvelopeSimple,
  phone_call: Phone,
  whatsapp: WhatsappLogo,
  linkedin_connection: Globe,
  linkedin_message: Globe,
  instagram: Globe,
  social_point: Globe,
  research: MagnifyingGlass,
};

const ACTIVITY_COLORS: Record<CadenceActivityType, string> = {
  email: "bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300",
  phone_call: "bg-green-100 text-green-700 dark:bg-green-950 dark:text-green-300",
  whatsapp: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
  linkedin_connection: "bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300",
  linkedin_message: "bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300",
  instagram: "bg-pink-100 text-pink-700 dark:bg-pink-950 dark:text-pink-300",
  social_point: "bg-purple-100 text-purple-700 dark:bg-purple-950 dark:text-purple-300",
  research: "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
};

const PRIORITY_VARIANT: Record<string, "destructive" | "default" | "secondary"> = {
  alta: "destructive",
  media: "default",
  baixa: "secondary",
};

interface ActivityCardProps {
  activity: SdrActivity;
  labels: Record<string, string>;
  onExecute: (activity: SdrActivity) => void;
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

export function ActivityCard({ activity, labels, onExecute }: ActivityCardProps) {
  const step = activity.cadence_steps;
  const cadence = step?.cadences;
  const activityType = step?.activity_type as CadenceActivityType;
  const Icon = ACTIVITY_ICONS[activityType] ?? Globe;
  const colorClasses = ACTIVITY_COLORS[activityType] ?? "bg-gray-100 text-gray-700";
  const isAutomatic = step?.is_automatic;

  const leadName = activity.lead?.name ?? "Lead sem nome";
  const companyName = activity.lead?.company_name;
  const contactName = activity.contact?.display_name ?? activity.contact?.name;
  const contactPhone = activity.contact?.phone_number;
  const contactEmail = activity.contact?.email;

  return (
    <div
      className="group flex cursor-pointer items-center gap-4 rounded-lg border bg-card p-4 transition-colors hover:bg-accent/50"
      onClick={() => onExecute(activity)}
    >
      <div className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-lg", colorClasses)}>
        <Icon className="h-5 w-5" />
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-semibold">{leadName}</span>
          {companyName && (
            <span className="hidden truncate text-xs text-muted-foreground sm:inline">
              {companyName}
            </span>
          )}
        </div>

        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
          <span>{labels[activityType] ?? activityType}</span>
          <span className="hidden sm:inline">-</span>
          <span className="hidden truncate sm:inline">{cadence?.name ?? "Cadencia"}</span>
          {contactPhone && <span>{contactPhone}</span>}
          {contactEmail && <span className="hidden lg:inline">{contactEmail}</span>}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {isAutomatic && (
          <Badge variant="outline" className="hidden text-[10px] sm:inline-flex">
            Auto
          </Badge>
        )}
        {cadence?.priority && (
          <Badge variant={PRIORITY_VARIANT[cadence.priority] ?? "secondary"} className="hidden text-[10px] sm:inline-flex">
            {cadence.priority}
          </Badge>
        )}
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <Clock className="h-3.5 w-3.5" />
          {formatTime(activity.scheduled_for)}
        </div>
        <Button
          size="sm"
          variant="ghost"
          className="h-8 w-8 p-0 opacity-0 transition-opacity group-hover:opacity-100"
          onClick={(e) => {
            e.stopPropagation();
            onExecute(activity);
          }}
        >
          <ArrowRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
