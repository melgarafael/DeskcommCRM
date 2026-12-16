"use client";

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

interface RankingEntry {
  user_id: string;
  leads_finished: number;
  activities: number;
  opportunities: number;
  conversion_rate: number;
}

interface DashboardData {
  opportunities: number;
  leads_finished: number;
  conversion_rate: number;
  activities_today: number;
  activities_total: number;
  avg_daily_activities: number;
  goals: Array<{
    id: string;
    user_id: string;
    opportunity_goal: number;
    conversion_rate_goal: number;
  }>;
  ranking: RankingEntry[];
}

function getMonthRange() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  return {
    period_start: start.toISOString().slice(0, 10),
    period_end: end.toISOString().slice(0, 10),
  };
}

function StatCard({
  title,
  value,
  subtitle,
  variant,
}: {
  title: string;
  value: string | number;
  subtitle?: string;
  variant?: "default" | "success" | "warning";
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <div
          className={cn(
            "text-2xl font-bold",
            variant === "success" && "text-green-600",
            variant === "warning" && "text-amber-600",
          )}
        >
          {value}
        </div>
        {subtitle && <p className="text-xs text-muted-foreground mt-1">{subtitle}</p>}
      </CardContent>
    </Card>
  );
}

export function DashboardClient({
  isManager,
  userId,
}: {
  isManager: boolean;
  userId: string;
}) {
  const qc = useQueryClient();
  const range = getMonthRange();
  const [filterUser, setFilterUser] = useState<string>("");

  const params = new URLSearchParams({
    period_start: range.period_start,
    period_end: range.period_end,
  });
  if (filterUser) params.set("user_id", filterUser);

  const { data, isLoading } = useQuery({
    queryKey: ["sdr-dashboard", range.period_start, filterUser],
    queryFn: async () =>
      (await apiClient.get<{ data: DashboardData }>(`/api/v1/cadences/dashboard?${params}`)).data,
  });

  const [goalOpp, setGoalOpp] = useState("25");
  const [goalConv, setGoalConv] = useState("7.5");

  const setGoal = useMutation({
    mutationFn: async () => {
      const month = new Date().toISOString().slice(0, 7) + "-01";
      await apiClient.post("/api/v1/cadences/goals", {
        user_id: filterUser || userId,
        month,
        opportunity_goal: Number(goalOpp),
        conversion_rate_goal: Number(goalConv),
      });
    },
    onSuccess: () => {
      toast.success("Meta atualizada");
      qc.invalidateQueries({ queryKey: ["sdr-dashboard"] });
    },
    onError: () => toast.error("Erro ao salvar meta"),
  });

  if (isLoading) {
    return (
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 animate-pulse">
        {Array.from({ length: 4 }).map((_, i) => (
          <Card key={i}>
            <CardContent className="pt-6">
              <div className="h-8 bg-muted rounded" />
            </CardContent>
          </Card>
        ))}
      </div>
    );
  }

  if (!data) return null;

  const goal = data.goals?.[0];
  const oppPct = goal ? Math.round((data.opportunities / goal.opportunity_goal) * 100) : null;

  return (
    <div className="space-y-6">
      {isManager && (
        <div className="flex items-center gap-2">
          <Label className="text-sm">Filtrar SDR:</Label>
          <Select value={filterUser} onValueChange={setFilterUser}>
            <SelectTrigger className="w-48">
              <SelectValue placeholder="Todos" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="">Todos</SelectItem>
              {data.ranking.map((r: RankingEntry) => (
                <SelectItem key={r.user_id} value={r.user_id}>
                  {r.user_id.slice(0, 8)}...
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard
          title="Oportunidades"
          value={data.opportunities}
          subtitle={oppPct !== null ? `${oppPct}% da meta` : undefined}
          variant={oppPct !== null && oppPct >= 100 ? "success" : undefined}
        />
        <StatCard
          title="Leads finalizados"
          value={data.leads_finished}
        />
        <StatCard
          title="Taxa de conversao"
          value={`${data.conversion_rate}%`}
          variant={
            goal && data.conversion_rate >= goal.conversion_rate_goal ? "success" : undefined
          }
        />
        <StatCard
          title="Atividades hoje"
          value={data.activities_today}
          subtitle={`Media: ${data.avg_daily_activities}/dia`}
        />
      </div>

      {data.ranking.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Ranking de SDRs</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-muted-foreground">
                    <th className="text-left py-2 pr-4">#</th>
                    <th className="text-left py-2 pr-4">SDR</th>
                    <th className="text-right py-2 pr-4">Atividades</th>
                    <th className="text-right py-2 pr-4">Leads</th>
                    <th className="text-right py-2 pr-4">Oportunidades</th>
                    <th className="text-right py-2">Conversao</th>
                  </tr>
                </thead>
                <tbody>
                  {data.ranking.map((r: RankingEntry, i: number) => (
                    <tr key={r.user_id} className="border-b last:border-0">
                      <td className="py-2 pr-4 font-medium">{i + 1}</td>
                      <td className="py-2 pr-4 font-mono text-xs">
                        {r.user_id.slice(0, 8)}...
                      </td>
                      <td className="text-right py-2 pr-4">{r.activities}</td>
                      <td className="text-right py-2 pr-4">{r.leads_finished}</td>
                      <td className="text-right py-2 pr-4">{r.opportunities}</td>
                      <td className="text-right py-2">{r.conversion_rate.toFixed(1)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {isManager && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Definir meta mensal</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap items-end gap-4">
              <div className="space-y-1">
                <Label className="text-xs">Meta de oportunidades</Label>
                <Input
                  type="number"
                  className="w-32"
                  value={goalOpp}
                  onChange={(e) => setGoalOpp(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Taxa de conversao (%)</Label>
                <Input
                  type="number"
                  step="0.1"
                  className="w-32"
                  value={goalConv}
                  onChange={(e) => setGoalConv(e.target.value)}
                />
              </div>
              <Button
                size="sm"
                onClick={() => setGoal.mutate()}
                disabled={setGoal.isPending}
              >
                {setGoal.isPending ? "Salvando..." : "Salvar meta"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
