import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { OcultarGuiaDeInicio } from "@/components/shell/FaixaDaGuiaDeInicio";
import { Button } from "@/components/ui/button";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { roleAtLeast } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import {
  faixaDaGuiaCabe,
  lerFatosDaGuia,
  montarGuia,
  progressoDaGuia,
  type PassoDaGuia,
} from "@/lib/onboarding/guia-de-inicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Primeiros passos" };

export default async function PrimeirosPassosPage() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (!roleAtLeast(org.role, "admin")) redirect("/403");
  const t = (texto: string) => traduzir(texto, user.idioma);

  const admin = createAdminClient();
  const [fatos, empresa] = await Promise.all([
    lerFatosDaGuia(admin, org.orgId),
    admin.from("organizations").select("onboarded_at, settings").eq("id", org.orgId).maybeSingle(),
  ]);
  if (!fatos) {
    return (
      <div className="mx-auto w-full max-w-2xl p-4 md:p-6">
        <p role="alert" className="text-sm">
          {t("Não foi possível ler o estado da sua empresa agora. Recarregue a página.")}
        </p>
      </div>
    );
  }
  const passos = montarGuia(fatos);
  const { feitos, total, completa } = progressoDaGuia(passos);
  const proximo = passos.find((p) => !p.opcional && !p.feito)?.id;

  const linha = (p: PassoDaGuia, i: number) => (
    <li
      key={p.id}
      data-passo={p.id}
      data-feito={p.feito}
      className={`flex flex-wrap items-start gap-3 rounded-lg border p-4 ${p.id === proximo ? "border-primary bg-primary/5" : "bg-background"}`}
    >
      <span
        aria-hidden
        className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium ${p.feito ? "border-primary bg-primary text-primary-foreground" : ""}`}
      >
        {p.feito ? "✓" : i + 1}
      </span>
      <div className="min-w-0 flex-1 basis-56">
        <p className="text-sm font-medium">
          {t(p.titulo)}
          {p.feito && (
            <span className="ml-2 text-xs font-normal text-muted-foreground">{t("Feito")}</span>
          )}
        </p>
        {!p.feito && <p className="mt-1 text-sm text-muted-foreground">{t(p.porQue)}</p>}
      </div>
      {!p.feito && (
        <Button
          asChild
          size="sm"
          variant={p.id === proximo ? "default" : "outline"}
          className="max-md:min-h-11"
        >
          <Link href={p.href}>{t(p.botao)}</Link>
        </Button>
      )}
    </li>
  );

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6 p-4 md:p-6">
      <header className="space-y-3">
        <h1 className="text-2xl font-semibold tracking-tight">{t("Primeiros passos")}</h1>
        <p className="text-sm text-muted-foreground">
          {completa
            ? t("Tudo pronto: seu agente já está atendendo.")
            : t(
                "Isto é o que falta para o seu agente atender. Cada passo se marca sozinho quando fica pronto.",
              )}
        </p>
        <div className="flex items-center gap-3">
          <div
            role="progressbar"
            aria-label={t("Primeiros passos")}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={feitos}
            className="h-2 flex-1 overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${Math.round((feitos / total) * 100)}%` }}
            />
          </div>
          <span className="text-sm tabular-nums" data-testid="progresso-da-guia">
            {t("{feitos} de {total}")
              .replace("{feitos}", String(feitos))
              .replace("{total}", String(total))}
          </span>
        </div>
      </header>
      <ol className="space-y-3">{passos.filter((p) => !p.opcional).map(linha)}</ol>
      <section className="space-y-3">
        <h2 className="text-sm font-medium">{t("Depois, quando quiser")}</h2>
        <ol className="space-y-3">
          {passos.filter((p) => p.opcional).map((p, i) => linha(p, total + i))}
        </ol>
      </section>
      {!completa && empresa.data && faixaDaGuiaCabe(empresa.data, new Date()) && (
        <OcultarGuiaDeInicio porExtenso />
      )}
    </div>
  );
}
