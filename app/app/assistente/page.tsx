import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { roleAtLeast } from "@/lib/auth/types";
import Link from "next/link";
import { createAdminClient } from "@/lib/supabase/admin";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ExcluirEspaco } from "@/components/assistente-gerencial/mapa/ExcluirEspaco";
import { Plus } from "@/lib/ui/icons";

export async function generateMetadata(): Promise<Metadata> {
  const user = await requireAuth();
  return { title: traduzir("Studio visual — Seu espaço de trabalho inteligente", user.idioma) };
}
export const dynamic = "force-dynamic";

export default async function AssistenteGerencialPage() {
  const user = await requireAuth();
  const t = (texto: string) => traduzir(texto, user.idioma);
  const org = await resolveActiveOrg(user);
  if (!org || !roleAtLeast(org.role, "manager")) redirect("/403");
  if (!(await assistenteHabilitado(org.orgId))) notFound();
  const db = createAdminClient();
  const { data: espacos, error } = await db
    .from("studio_spaces")
    .select("id,name,updated_at")
    .eq("organization_id", org.orgId)
    .order("updated_at", { ascending: false });
  if (error) throw new Error("Não foi possível carregar os espaços do Studio visual.");

  return (
    <div className="flex h-full flex-col gap-6 p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{t("Studio visual")}</h1>
          <p className="text-sm text-text-muted">{t("Seu espaço de trabalho inteligente.")}</p>
        </div>
        <Button asChild>
          <Link href="/app/assistente/novo">
            <Plus aria-hidden />
            {t("Novo espaço")}
          </Link>
        </Button>
      </header>
      {!espacos?.length && (
        <p className="text-text-muted">
          {t("Crie seu primeiro espaço para organizar ideias e conectar blocos.")}
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {espacos?.map((espaco) => (
          <Card key={espaco.id}>
            <CardHeader>
              <CardTitle className="truncate text-base">{espaco.name}</CardTitle>
            </CardHeader>
            <CardContent className="flex items-center justify-between gap-2">
              <span className="text-xs text-text-muted">
                {t("Atualizado em {data}").replace(
                  "{data}",
                  new Date(espaco.updated_at).toLocaleDateString(user.idioma),
                )}
              </span>
              <ExcluirEspaco
                id={espaco.id}
                versao={espaco.updated_at}
                sessao={{ organizacao: org.orgId, usuario: user.id }}
              />
              <Button asChild variant="outline" size="sm">
                <Link href={`/app/assistente/${espaco.id}`}>{t("Abrir")}</Link>
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
