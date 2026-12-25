"use client";

import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

import { useAuth } from "@/hooks/auth/AuthProvider";
import { NAV_CATALOG } from "@/lib/navigation/catalogo";
import { canSee } from "@/lib/navigation/interface";

interface Props extends ComponentProps<typeof Link> {
  href: string;
  semAcesso?: ReactNode;
  soPeloPapel?: boolean;
}

export function LinkPorPapel({ href, semAcesso = null, soPeloPapel = false, ...props }: Props) {
  const { user, activeOrg } = useAuth();
  const porta = href.split("?")[0];
  const destino = NAV_CATALOG.find((d) => d.href === porta);
  const plataforma = !soPeloPapel && user.is_platform_admin && !user.support;

  if (!destino || !canSee(destino, plataforma, activeOrg?.role ?? null)) return semAcesso;
  return <Link href={href} {...props} />;
}
