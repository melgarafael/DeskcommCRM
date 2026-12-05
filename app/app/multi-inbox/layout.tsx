import { notFound } from "next/navigation";

import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * O Multi-inbox é módulo opcional da instalação, desligado por padrão. Desligado,
 * a tela não existe para ninguém: quem liga é quem administra o servidor, em
 * `/admin/sistema`.
 */
export default async function Layout({ children }: { children: React.ReactNode }) {
  if (!(await moduloLigado(createAdminClient(), "multi_inbox"))) notFound();
  return children;
}
