import { assistenteHabilitado } from "@/lib/assistente-gerencial/habilitado";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { roleAtLeast } from "@/lib/auth/types";
import { createAdminClient } from "@/lib/supabase/admin";
import { AssistenteEspacoVisual } from "@/components/assistente-gerencial/mapa/AssistenteEspacoVisual";
import { CanvasPageFrame } from "@/components/visual/CanvasPageFrame";
import { espacoStudioSchema } from "@/lib/assistente-gerencial/studio/espaco-salvo";

export default async function EspacoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.union([z.literal("novo"), z.uuid()]).safeParse(id).success) notFound();
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org || !roleAtLeast(org.role, "manager")) redirect("/403");
  if (!(await assistenteHabilitado(org.orgId))) notFound();
  if (id === "novo")
    return (
      <CanvasPageFrame>
        <AssistenteEspacoVisual
          podePlanejar={user.support?.access_mode !== "support_readonly"}
          sessao={{ organizacao: org.orgId, usuario: user.id }}
          espaco={null}
        />
      </CanvasPageFrame>
    );
  const db = createAdminClient();
  const { data, error } = await db
    .from("studio_spaces")
    .select("id,name,graph,viewport,connection_style,updated_at")
    .eq("organization_id", org.orgId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error("Não foi possível abrir o espaço.");
  if (!data) notFound();
  const { id: idSalvo, updated_at, ...conteudo } = data;
  const validado = espacoStudioSchema.safeParse(conteudo);
  if (!validado.success) throw new Error("O espaço salvo contém dados inválidos.");
  return (
    <CanvasPageFrame>
      <AssistenteEspacoVisual
        podePlanejar={user.support?.access_mode !== "support_readonly"}
        sessao={{ organizacao: org.orgId, usuario: user.id }}
        espaco={{ id: idSalvo, updated_at, ...validado.data }}
      />
    </CanvasPageFrame>
  );
}
