import "server-only";
import { NextRequest } from "next/server";
import { z } from "zod";
import { GET as equipe } from "@/app/api/v1/team/assignable/route";
import { seSetoresDesligado } from "@/lib/atendimento/setores-modulo";
import { STATUS_ENCERRADOS } from "@/lib/inbox/comando-da-conversa";
import { acesso, unico, Impedimento, type ContextoPlano } from "./preparar-plano";

export async function conversaDoContato(c: ContextoPlano, contato: string) {
  await acesso(c, "conversations");
  const { data } = await c.db
    .from("conversations")
    .select("id,contact_id,updated_at,status,sector_id,assigned_to_user_id")
    .eq("organization_id", c.org)
    .eq("contact_id", contato)
    .eq("is_group", false)
    .not("status", "in", "(" + [...STATUS_ENCERRADOS].join(",") + ")")
    .limit(2)
    .throwOnError();
  return unico(data, "Confira se há uma única conversa individual aberta para este contato.");
}
export async function membrosDaEquipe(c: ContextoPlano) {
  await acesso(c, "team");
  const res = await equipe(new NextRequest("http://localhost/api/v1/team/assignable"));
  if (!res.ok) throw new Impedimento("Não foi possível consultar os atendentes.");
  return z
    .array(z.object({ user_id: z.uuid(), full_name: z.string().nullable() }))
    .parse((await res.json()).data);
}
export async function setoresAtivos(c: ContextoPlano) {
  await acesso(c, "conversations");
  if (await seSetoresDesligado(c.requestId, c.org)) return [];
  const { data } = await c.db
    .from("attendant_sectors")
    .select("id,name")
    .eq("organization_id", c.org)
    .order("name")
    .throwOnError();
  return data;
}
