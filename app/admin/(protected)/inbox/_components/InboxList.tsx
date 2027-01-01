"use client";

import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";

import type { Locale } from "date-fns";
import { useState, useCallback, useMemo, useEffect, useRef } from "react";
import { useRouter, useParams } from "next/navigation";
import { useAdminInbox, type AdminConversationRow } from "@/hooks/useAdminInbox";
import { useAdminInboxRealtime } from "@/hooks/useAdminInboxRealtime";
import { TenantBadge } from "@/components/admin/inbox/TenantBadge";
import { Input } from "@/components/ui/input";
import { Aviso } from "@/components/ui/aviso";
import { BarraDeFiltros, FiltroDeLista } from "@/components/ui/barra-de-filtros";
import { Button } from "@/components/ui/button";
import { useAdminTenantsTodos } from "@/hooks/useAdminTenants";
import { Badge } from "@/components/ui/badge";
import { CircleNotch } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";
import { format, formatDistanceToNowStrict } from "date-fns";
import { useT } from "@/hooks/i18n/useT";

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState<T>(value);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setDebounced(value), delay);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [value, delay]);
  return debounced;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function relativeTime(iso: string | null, locale: Locale): string {
  if (!iso) return "";
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return format(d, "HH:mm");
  const diff = (now.getTime() - d.getTime()) / (1000 * 60 * 60 * 24);
  if (diff < 7) return formatDistanceToNowStrict(d, { addSuffix: false, locale: locale });
  return format(d, "dd/MM");
}

function contactName(row: AdminConversationRow, t: (texto: string) => string): string {
  return row.contacts?.name?.trim() || row.contacts?.phone_number || t("Sem nome");
}

// ---------------------------------------------------------------------------
// Status filter options
// ---------------------------------------------------------------------------

const STATUS_OPTIONS = [
  { value: "pending", label: "Pendente" },
  { value: "open", label: "Aberto" },
  { value: "resolved", label: "Resolvido" },
] as const;

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function InboxList() {
  const localeDaData = useLocaleDeData();
  const t = useT();
  const router = useRouter();
  const params = useParams();
  const selectedId = params?.conversationId as string | undefined;

  const [rawSearch, setRawSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"pending" | "open" | "resolved" | undefined>();
  const [tenantFilter, setTenantFilter] = useState<string | undefined>(undefined);

  const debouncedSearch = useDebounced(rawSearch, 300);

  const { data: tenants = [] } = useAdminTenantsTodos();

  const filters = useMemo(
    () => ({
      q: debouncedSearch || undefined,
      status: statusFilter,
      tenant_id: tenantFilter,
    }),
    [debouncedSearch, statusFilter, tenantFilter],
  );

  useAdminInboxRealtime(filters, selectedId);

  const { data, fetchNextPage, hasNextPage, isFetchingNextPage, isLoading, isError } =
    useAdminInbox(filters);

  const rows = useMemo(() => data?.pages.flatMap((p) => p.data) ?? [], [data]);

  const handleSelect = useCallback(
    (id: string) => {
      router.push(`/admin/inbox/${id}`);
    },
    [router],
  );

  return (
    <div className="flex h-full flex-col">
      {/* ── Filters ── */}
      <div className="border-b border-border p-3">
        <BarraDeFiltros
          empilhada
          onLimpar={
            Boolean(rawSearch || statusFilter || tenantFilter) &&
            (() => {
              setRawSearch("");
              setStatusFilter(undefined);
              setTenantFilter(undefined);
            })
          }
        >
          <Input
            value={rawSearch}
            onChange={(e) => setRawSearch(e.target.value)}
            placeholder={t("Buscar nome, telefone ou mensagem")}
            aria-label={t("Buscar conversas")}
            maxLength={120}
          />
          <FiltroDeLista
            className="sm:w-full"
            rotulo={t("Filtrar por tenant")}
            todos={t("Todos os tenants")}
            valor={tenantFilter}
            opcoes={tenants.map((tenant) => ({ valor: tenant.id, rotulo: tenant.display_name }))}
            onTrocar={setTenantFilter}
          />
          <FiltroDeLista
            className="sm:w-full"
            rotulo={t("Filtrar por status")}
            todos={t("Todos os status")}
            valor={statusFilter}
            opcoes={STATUS_OPTIONS.map((o) => ({ valor: o.value, rotulo: t(o.label) }))}
            onTrocar={setStatusFilter}
          />
        </BarraDeFiltros>
      </div>

      {/* ── List ── */}
      <div className="flex-1 overflow-y-auto">
        {isLoading && (
          <div className="flex items-center justify-center py-8 text-muted-foreground">
            <CircleNotch size={20} className="animate-spin" aria-label={t("Carregando")} />
          </div>
        )}

        {isError && (
          <div className="p-3">
            <Aviso tom="erro">{t("Falha ao carregar conversas.")}</Aviso>
          </div>
        )}

        {!isLoading && !isError && rows.length === 0 && (
          <p className="px-4 py-8 text-center text-sm text-text-muted">
            {t("Nenhuma conversa encontrada.")}
          </p>
        )}

        {rows.map((row) => {
          const isSelected = selectedId === row.id;
          const name = contactName(row, t);
          const org = row.organizations;
          const unread = row.unread_count_for_assignee ?? 0;
          const preview = row.last_message_preview?.trim() || t("Sem mensagens");
          const time = relativeTime(row.last_message_at, localeDaData);

          return (
            <button
              key={row.id}
              type="button"
              onClick={() => handleSelect(row.id)}
              className={cn(
                // Lista comprida: o navegador só desenha a linha que está perto da vista.
                "group flex w-full flex-col gap-1 border-b border-border px-3 py-2.5 text-left transition-colors [contain-intrinsic-size:auto_84px] [content-visibility:auto] hover:bg-surface-elevated",
                isSelected && "bg-accent-soft",
              )}
              aria-current={isSelected ? "true" : undefined}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-sm font-medium">{name}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{time}</span>
              </div>

              {org && (
                <div className="flex items-center gap-1">
                  <TenantBadge name={org.display_name} slug={org.slug} size="sm" />
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <p className="truncate text-xs text-muted-foreground">
                  {preview.length > 55 ? `${preview.slice(0, 55)}…` : preview}
                </p>
                {unread > 0 && (
                  <Badge className="h-4 min-w-4 shrink-0 px-1.5 text-[10px]">{unread}</Badge>
                )}
              </div>
            </button>
          );
        })}

        {hasNextPage && (
          <div className="flex justify-center p-3">
            <Button
              type="button"
              variant="ghost"
              onClick={() => void fetchNextPage()}
              disabled={isFetchingNextPage}
            >
              {isFetchingNextPage ? t("Carregando…") : t("Carregar mais")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
