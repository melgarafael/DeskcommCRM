"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { apiClient } from "@/lib/api/client";
import { useUser } from "@/hooks/auth/AuthProvider";
import { LABELS } from "@/lib/cadence/constants";
import type { CadenceActivityType } from "@/lib/cadence/types";
import {
  CalendarCheck,
  Clock,
  EnvelopeSimple,
  Globe,
  ListChecks,
  MagnifyingGlass,
  Phone,
  WhatsappLogo,
} from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

import { SdrProgressBar } from "./_components/SdrProgressBar";
import { ActivityCard } from "./_components/ActivityCard";
import { ExecutePanel } from "./_components/ExecutePanel";

// ---- Types (exported for child components) ----

export interface SdrActivity {
  id: string;
  organization_id: string;
  enrollment_id: string;
  step_id: string;
  assigned_to: string | null;
  status: string;
  scheduled_for: string;
  completed_at: string | null;
  result: string | null;
  retry_count: number;
  error_message: string | null;
  created_at: string;
  cadence_steps: {
    day_number: number;
    activity_type: CadenceActivityType;
    is_automatic: boolean;
    instructions: string | null;
    notes: string | null;
    cadences: {
      id: string;
      name: string;
      type: string;
      priority: string;
    };
    activity_templates: {
      name: string;
      body: string;
      instructions: string | null;
      subject: string | null;
    } | null;
  };
  cadence_enrollments: {
    lead_id: string;
    contact_id: string | null;
    status: string;
  };
  lead: {
    id: string;
    name: string;
    company_name: string | null;
  } | null;
  contact: {
    id: string;
    name: string | null;
    display_name: string | null;
    email: string | null;
    phone_number: string | null;
  } | null;
}

interface ActivitiesResponse {
  data: SdrActivity[];
  total: number;
  labels: Record<string, string>;
}

// ---- Constants ----

const QUERY_KEY = ["sdr-activities"];

type FilterType = CadenceActivityType | "all";

const FILTERS: { key: FilterType; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { key: "all", label: "Todas", icon: ListChecks },
  { key: "email", label: "E-mail", icon: EnvelopeSimple },
  { key: "phone_call", label: "Ligacao", icon: Phone },
  { key: "whatsapp", label: "WhatsApp", icon: WhatsappLogo },
  { key: "linkedin_connection", label: "LinkedIn", icon: Globe },
  { key: "research", label: "Pesquisa", icon: MagnifyingGlass },
];

// ---- Helpers ----

function todayRange() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return {
    dateFrom: start.toISOString(),
    dateTo: end.toISOString(),
  };
}

function formatDate(): string {
  return new Date().toLocaleDateString("pt-BR", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

function firstName(user: { full_name: string | null; email: string }): string {
  const name = (user.full_name ?? "").trim() || user.email.split("@")[0]!;
  const first = name.split(/[\s._-]+/)[0]!;
  return first.charAt(0).toUpperCase() + first.slice(1);
}

// ---- Component ----

export function SdrExecucao() {
  const user = useUser();
  const qc = useQueryClient();
  const [activeFilter, setActiveFilter] = useState<FilterType>("all");
  const [selectedActivity, setSelectedActivity] = useState<SdrActivity | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);

  const { dateFrom, dateTo } = useMemo(todayRange, []);

  const { data: pendingData, isLoading: loadingPending } = useQuery({
    queryKey: [...QUERY_KEY, "pending"],
    queryFn: () =>
      apiClient.get<ActivitiesResponse>(
        `/api/v1/cadences/activities?status=pending&date_from=${dateFrom}&date_to=${dateTo}&limit=500`,
      ),
    refetchInterval: 30_000,
  });

  const { data: doneData } = useQuery({
    queryKey: [...QUERY_KEY, "done"],
    queryFn: () =>
      apiClient.get<ActivitiesResponse>(
        `/api/v1/cadences/activities?status=done&date_from=${dateFrom}&date_to=${dateTo}&limit=500`,
      ),
    refetchInterval: 30_000,
  });

  const activities: SdrActivity[] = pendingData?.data ?? [];
  const labels: Record<string, string> = pendingData?.labels ?? LABELS;
  const doneCount = doneData?.total ?? 0;
  const totalCount = (pendingData?.total ?? 0) + doneCount;

  const filtered = useMemo(() => {
    if (activeFilter === "all") return activities;
    return activities.filter(
      (a: SdrActivity) => a.cadence_steps?.activity_type === activeFilter,
    );
  }, [activities, activeFilter]);

  const typeCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of activities) {
      const t = a.cadence_steps?.activity_type ?? "other";
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return counts;
  }, [activities]);

  const executeMutation = useMutation({
    mutationFn: async (params: {
      activityId: string;
      action: string;
      result?: string;
      reschedule_to?: string;
    }) =>
      apiClient.post(`/api/v1/cadences/activities/${params.activityId}/execute`, {
        action: params.action,
        result: params.result,
        reschedule_to: params.reschedule_to,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QUERY_KEY });
      setPanelOpen(false);
      setSelectedActivity(null);
      toast.success("Atividade atualizada");
    },
    onError: (err: unknown) => showApiError(err),
  });

  function handleOpenPanel(activity: SdrActivity) {
    setSelectedActivity(activity);
    setPanelOpen(true);
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 md:p-6">
      {/* Banner */}
      <div>
        <div className="flex items-center gap-2">
          <CalendarCheck className="h-6 w-6 text-primary" />
          <h1 className="text-xl font-bold">Execucao Diaria</h1>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          {user ? `Ola, ${firstName(user)}!` : "Ola!"} {formatDate()} -{" "}
          {totalCount > 0
            ? `${pendingData?.total ?? 0} atividades pendentes`
            : "Nenhuma atividade para hoje"}
        </p>
      </div>

      {/* Progress */}
      <SdrProgressBar done={doneCount} total={totalCount} />

      {/* Filters */}
      <div className="flex flex-wrap gap-2">
        {FILTERS.map((f) => {
          const count =
            f.key === "all" ? activities.length : (typeCounts.get(f.key) ?? 0);
          const Icon = f.icon;
          return (
            <Button
              key={f.key}
              size="sm"
              variant={activeFilter === f.key ? "default" : "outline"}
              className="h-8 gap-1.5 text-xs"
              onClick={() => setActiveFilter(f.key)}
            >
              <Icon className="h-3.5 w-3.5" />
              {f.label}
              {count > 0 && (
                <Badge
                  variant={activeFilter === f.key ? "secondary" : "outline"}
                  className="ml-0.5 h-4 min-w-4 px-1 text-[10px]"
                >
                  {count}
                </Badge>
              )}
            </Button>
          );
        })}
      </div>

      {/* Activity list */}
      {loadingPending ? (
        <div className="space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-20 w-full rounded-lg" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed bg-muted/30 py-12 text-center">
          <Clock className="mx-auto mb-2 h-8 w-8 text-muted-foreground" />
          <p className="text-sm font-medium text-muted-foreground">
            {activeFilter === "all"
              ? "Nenhuma atividade pendente para hoje"
              : `Nenhuma atividade de ${labels[activeFilter] ?? activeFilter} pendente`}
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((a: SdrActivity) => (
            <ActivityCard
              key={a.id}
              activity={a}
              labels={labels}
              onExecute={handleOpenPanel}
            />
          ))}
        </div>
      )}

      {/* Execute Panel (Sheet) */}
      <Sheet open={panelOpen} onOpenChange={setPanelOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          <>
            <SheetHeader>
              <SheetTitle>Executar atividade</SheetTitle>
            </SheetHeader>
            {selectedActivity ? (
              <div className="mt-4">
                <ExecutePanel
                  activity={selectedActivity}
                  onExecute={(params) => executeMutation.mutate(params)}
                  isLoading={executeMutation.isPending}
                />
              </div>
            ) : null}
          </>
        </SheetContent>
      </Sheet>
    </div>
  );
}
