import { assistenteHabilitado } from "@/lib/assistente-gerencial/studio/modulo";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { roleAtLeast } from "@/lib/auth/types";
import { createClient } from "@/lib/supabase/server";
import { AssistenteEspacoVisual } from "@/components/assistente-gerencial/mapa/AssistenteEspacoVisual";
import { CanvasPageFrame } from "@/components/visual/CanvasPageFrame";
import { espacoStudioSchema } from "@/lib/assistente-gerencial/studio/espaco-salvo";

export default async function EspacoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org || !roleAtLeast(org.role, "manager")) redirect("/403");
  if (!(await assistenteHabilitado(org.orgId))) notFound();
  const db = await createClient();
  const { data } = await db
    .from("studio_spaces")
    .select("id,name,graph,viewport,connection_style,updated_at")
    .eq("organization_id", org.orgId)
    .eq("id", id)
    .maybeSingle();
  if (!data) notFound();
  const { id: idSalvo, updated_at, ...conteudo } = data;
  const validado = espacoStudioSchema.safeParse(conteudo);
  if (!validado.success) throw new Error("O espaço salvo contém dados inválidos.");
  return (
    <CanvasPageFrame>
      <AssistenteEspacoVisual espaco={{ id: idSalvo, updated_at, ...validado.data }} />
    </CanvasPageFrame>
  );
}
