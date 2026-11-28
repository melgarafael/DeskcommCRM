import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { MapaSessaoProvider } from "@/components/assistente-gerencial/mapa/MapaSessao";

export default async function StudioLayout({ children }: { children: ReactNode }) {
  if (!(await moduloLigado(createAdminClient(), "studio"))) notFound();
  return <MapaSessaoProvider>{children}</MapaSessaoProvider>;
}
