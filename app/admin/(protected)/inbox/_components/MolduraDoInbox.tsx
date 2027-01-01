"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { CabecalhoDaTela } from "@/components/ui/cabecalho-da-tela";
import { useT } from "@/hooks/i18n/useT";
import { ArrowLeft } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

import { InboxList } from "./InboxList";

/**
 * Lista | conversa. Abaixo de `md` só cabe uma: a lista, ou a conversa aberta com o
 * caminho de volta. A lista fica montada nos dois casos, para a busca, o filtro e a
 * rolagem sobreviverem à ida e volta.
 */
export function MolduraDoInbox({ children }: { children: ReactNode }) {
  const t = useT();
  const aberta = Boolean(useParams()?.conversationId);

  return (
    <div className="flex h-[calc(100dvh-9rem)] min-h-96 flex-col gap-4">
      <CabecalhoDaTela
        titulo={t("Inbox")}
        descricao={t("Conversas de todas as empresas, só para leitura.")}
        className={cn(aberta && "max-md:hidden")}
      />
      <div className="flex min-h-0 flex-1 overflow-hidden rounded-lg border border-border bg-surface">
        <aside
          className={cn(
            "flex h-full w-full shrink-0 flex-col border-border md:w-80 md:border-r xl:w-96",
            aberta && "max-md:hidden",
          )}
        >
          <InboxList />
        </aside>
        <div
          className={cn("flex min-w-0 flex-1 flex-col overflow-hidden", !aberta && "max-md:hidden")}
        >
          <Button asChild variant="ghost" className="self-start md:hidden">
            <Link href="/admin/inbox">
              <ArrowLeft size={16} aria-hidden />
              {t("Voltar às conversas")}
            </Link>
          </Button>
          <div className="flex min-h-0 flex-1 overflow-hidden">{children}</div>
        </div>
      </div>
    </div>
  );
}
