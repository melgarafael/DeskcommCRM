import type { ReactNode } from "react";

import { MapaSessaoProvider } from "@/components/assistente-gerencial/mapa/MapaSessao";

export default function StudioLayout({ children }: { children: ReactNode }) {
  return <MapaSessaoProvider>{children}</MapaSessaoProvider>;
}
