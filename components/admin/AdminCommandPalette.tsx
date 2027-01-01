"use client";
import { useDeferredValue, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { PaletaDeDestinos, type DestinoDaPaleta } from "@/components/shell/PaletaDeDestinos";
import type { AdminTenantRow } from "@/hooks/useAdminTenants";
import { useT } from "@/hooks/i18n/useT";
import {
  ABAS_DO_ADMIN,
  ADMIN_GROUPS,
  destinosDoAdmin,
  recursosNaBusca,
  type RecursoNaBusca,
} from "@/lib/admin/navegacao";
import { apiClient } from "@/lib/api/client";
import type { ModuloOpcional } from "@/lib/instalacao/modulos";
import { Buildings } from "@/lib/ui/icons";

/**
 * Paleta de navegação (⌘K) do PAINEL DO ADMINISTRADOR.
 *
 * Irmã de `components/shell/CommandPalette.tsx`: mesma UI, mesma tecla, outra
 * fonte. Aqui não existe `useAuth()` — o admin roda numa árvore sem
 * `AuthProvider` (`app/admin/(protected)/layout.tsx`) e a lista vem do
 * servidor/estado local da instalação, não da empresa ativa.
 *
 * Aberta, mostra as telas. Digitando, acha também o que mora DENTRO delas (abas
 * e recursos opcionais) e as EMPRESAS pelo nome.
 */
export function AdminCommandPalette({
  open,
  onOpenChange,
  modulosLigados = [],
  recursos = [],
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Entradas com `modulo` só aparecem com ele ligado. Padrão: nenhum. */
  modulosLigados?: readonly ModuloOpcional[];
  /** Recursos opcionais, montados no layout do painel. */
  recursos?: readonly RecursoNaBusca[];
}) {
  const t = useT();
  const [termo, setTermo] = useState("");
  const destinos = useMemo(() => destinosDoAdmin(modulosLigados), [modulosLigados]);
  const empresas = useEmpresas(open ? termo : "");
  const soNaBusca = useMemo(
    () => [...recursosNaBusca(recursos), ...ABAS_DO_ADMIN, ...empresas],
    [recursos, empresas],
  );

  return (
    <PaletaDeDestinos
      open={open}
      onOpenChange={onOpenChange}
      destinos={destinos}
      soNaBusca={soNaBusca}
      aoBuscar={setTermo}
      grupos={ADMIN_GROUPS}
      titulo={t("Buscar telas da instalação")}
      rotuloLista={t("Telas da instalação")}
      placeholder={t("Buscar telas, recursos e empresas (ex: smtp, telefonia, credenciais)…")}
    />
  );
}

/** Empresas cujo nome, slug ou CNPJ casa com o termo. Nada é pedido com menos de duas letras. */
function useEmpresas(termo: string): DestinoDaPaleta[] {
  const q = useDeferredValue(termo.trim());
  const { data } = useQuery({
    queryKey: ["admin", "busca", "empresas", q] as const,
    queryFn: ({ signal }) =>
      apiClient.get<{ data: AdminTenantRow[] }>(
        `/api/v1/admin/tenants?${new URLSearchParams({ q, limit: "6" }).toString()}`,
        { signal },
      ),
    enabled: q.length >= 2,
    staleTime: 30_000,
  });
  return useMemo(
    () =>
      (data?.data ?? []).map((empresa) => ({
        href: `/admin/tenants/${empresa.id}`,
        label: empresa.display_name,
        description: [empresa.legal_name, empresa.cnpj, empresa.slug].filter(Boolean).join(" · "),
        group: "clientes",
        icon: Buildings,
      })),
    [data],
  );
}
