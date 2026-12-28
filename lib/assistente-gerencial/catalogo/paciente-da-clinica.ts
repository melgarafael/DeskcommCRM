import "server-only";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { executeAmigo } from "@/lib/amigo/service";
import { amigoResponseSchemas } from "@/lib/amigo/contracts";
import { normalizeAttendance } from "@/lib/amigo/projection";
import { acesso, Impedimento, termo, unico, type ContextoPlano } from "./preparar-plano";
import { chaveDoPasso } from "../assinatura-do-plano";
import type { abrirAmigo } from "./agenda-clinica";

export type OrigemAmigo = Awaited<ReturnType<typeof abrirAmigo>>;
export const negado = "Confira as permissões da integração na clínica.";
export const identificar =
  "Confira o nome e o vínculo na recepção. É necessário identificar um único paciente.";
export const normal = (s: string) => s.trim().toLocaleLowerCase("pt-BR");
export async function fichaClinica(c: ContextoPlano, nome: string) {
  await acesso(c, "contacts");
  const { data } = await c.db
    .from("contacts")
    .select("id,name,phone_number,birthdate")
    .eq("organization_id", c.org)
    .eq("is_personal", false)
    .eq("is_anonymized", false)
    .eq("kind", "person")
    .is("is_merged_into", null)
    .ilike("name", termo(nome))
    .limit(2)
    .throwOnError();
  const f = unico(data, identificar);
  if (!f.name || normal(f.name) !== normal(nome)) throw new Impedimento(identificar);
  return { ...f, name: f.name };
}
export function telefoneClinico(valor: string | null) {
  const telefone = valor?.replace(/\D/g, "");
  if (!telefone || !/^55\d{10,11}$/.test(telefone))
    throw new Impedimento("Confira o telefone brasileiro na ficha do contato.");
  return telefone.slice(2);
}
export async function buscarAmigo(
  origem: OrigemAmigo,
  f: Awaited<ReturnType<typeof fichaClinica>>,
  paciente: string,
) {
  if (!origem.permite("patient_search")) throw new Impedimento(negado);
  const r = await executeAmigo({ ...origem.contexto, contactId: f.id }, "patient_search", {
    contact_cellphone: telefoneClinico(f.phone_number),
  });
  const resposta = amigoResponseSchemas.patient_search.parse(r.data);
  const lista = Array.isArray(resposta) ? resposta : [resposta];
  if (lista.some((x) => !x.name?.trim())) throw new Impedimento(identificar);
  const encontrados = lista.filter((x) => normal(x.name!) === normal(paciente));
  if (encontrados.length > 1) throw new Impedimento(identificar);
  return encontrados[0]?.id ?? null;
}
export async function pacienteVinculado(
  c: ContextoPlano,
  o: OrigemAmigo,
  contato: string,
  nome: string,
) {
  if (!o.permite("patient_get")) throw new Impedimento(negado);
  const { data } = await createAdminClient()
    .from("amigo_patient_links")
    .select("patient_id")
    .eq("organization_id", c.org)
    .eq("connection_id", o.conexao)
    .eq("contact_id", contato)
    .limit(2)
    .throwOnError();
  const id = z.int().positive().parse(unico(data, identificar).patient_id);
  const r = await executeAmigo({ ...o.contexto, contactId: contato }, "patient_get", {
    patientId: id,
  });
  const paciente = amigoResponseSchemas.patient_get.parse(r.data);
  if (paciente.id !== id || !paciente.name || normal(paciente.name) !== normal(nome))
    throw new Impedimento(identificar);
  return { id, nome: paciente.name };
}
export async function historicoAmigo(
  o: OrigemAmigo,
  contato: string,
  paciente: number,
  inicio: string,
  fim: string,
) {
  if (!o.permite("patient_attendances")) throw new Impedimento(negado);
  const r = await executeAmigo(
    { ...o.contexto, contactId: contato, semProjecao: true },
    "patient_attendances",
    { patient_id: paciente, start_date: inicio, end_date: fim },
  );
  return amigoResponseSchemas.patient_attendances.parse(r.data).map((x) => {
    if (x.patient_id !== paciente || (x.patient && x.patient.id !== paciente))
      throw new Impedimento(identificar);
    return normalizeAttendance(x, o.fuso);
  });
}
export type Atendimento = Awaited<ReturnType<typeof historicoAmigo>>[number];
export const assinaturaConsulta = (org: string, a: Atendimento) =>
  chaveDoPasso(org, "consulta-amigo", [
    a.remoteId,
    a.patientId,
    a.eventId,
    a.doctorId,
    a.placeId,
    a.startsAt,
    a.endsAt,
    a.remoteStatus,
    a.arrivalOrder,
    a.doctorName,
    a.placeName,
  ]);
export type ConsultasAmigo = Map<
  string,
  {
    org: string;
    usuario: string;
    conexao: string;
    ficha: string;
    contato: string;
    paciente: string;
    atendimento: Atendimento;
  }
>;
