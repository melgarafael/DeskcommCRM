import { assistenteHabilitado } from "@/lib/assistente-gerencial/studio/modulo";
import { notFound, redirect } from "next/navigation";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { roleAtLeast } from "@/lib/auth/types";
import { AssistenteEspacoVisual } from "@/components/assistente-gerencial/mapa/AssistenteEspacoVisual";
import { CanvasPageFrame } from "@/components/visual/CanvasPageFrame";

export default async function NovoEspacoPage() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org || !roleAtLeast(org.role, "manager")) redirect("/403");
  if (!(await assistenteHabilitado(org.orgId))) notFound();
  return (
    <CanvasPageFrame>
      <AssistenteEspacoVisual espaco={null} />
    </CanvasPageFrame>
  );
}
