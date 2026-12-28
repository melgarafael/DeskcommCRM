import "server-only";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { configDaListaDeEsperaSchema } from "@/lib/agenda/lista-de-espera";
import {
  base,
  validar,
  contatoUnico,
  recibo,
  requisicaoInterna as req,
  type Acao,
} from "./internas-base";
import type { Sessao } from "./acesso";

type Fila = Acao<"entrar_na_espera" | "sair_da_espera">;
type Hotel = Acao<"horarios_do_hotel">;
type Manifestacao = Acao<"situacao_da_ouvidoria">;
async function vinculos(c: Sessao, q: Fila) {
  const db = await createClient();
  const contato = await contatoUnico(c, q.contato);
  const { data } = await db
    .from("calendar_event_types")
    .select("id")
    .eq("organization_id", c.org)
    .eq("name", q.servico)
    .eq("is_active", true)
    .limit(2)
    .throwOnError();
  validar(data.length === 1 && data[0], "Escolha um tipo de agendamento ativo sem homônimos.");
  return { contact_id: contato, event_type_id: data[0].id };
}
async function fila(c: Sessao, q: Fila) {
  const db = await createClient();
  const v = await vinculos(c, q);
  const { data } = await db
    .from("calendar_waitlist")
    .select("id,status,oferta_appointment_id,owner_user_id")
    .eq("organization_id", c.org)
    .eq("event_type_id", v.event_type_id)
    .eq("contact_id", v.contact_id)
    .in("status", ["waiting", "offered"])
    .limit(2)
    .throwOnError();
  return { v, data };
}
export async function prepararFila(c: Sessao, q: Fila) {
  const { v, data } = await fila(c, q);
  if (q.acao === "entrar_na_espera") {
    const db = await createClient();
    const org = await db
      .from("organizations")
      .select("settings")
      .eq("id", c.org)
      .single()
      .throwOnError();
    const config = z
      .object({ lista_de_espera: configDaListaDeEsperaSchema })
      .safeParse(org.data.settings);
    validar(
      config.success && config.data.lista_de_espera.ativa,
      "Ative a lista de espera da empresa antes de inscrever.",
    );
    validar(!data.length, "A pessoa já está aguardando ou recebeu uma oferta.");
    return base(v.contact_id, { v, config: config.data.lista_de_espera });
  }
  const a = data[0];
  validar(
    data.length === 1 && a?.status === "waiting" && !a.oferta_appointment_id,
    "Confira a inscrição na agenda. Uma oferta em andamento exige revisão na tela.",
  );
  return base(a.id, { v, a });
}
export async function salvarFila(c: Sessao, q: Fila, alvo: string) {
  if (q.acao === "sair_da_espera") {
    const { POST } = await import("@/app/api/v1/agenda/lista-de-espera/[id]/route");
    const id = await recibo(
      await POST(req(c, "agenda/lista-de-espera/" + alvo, { acao: "sair" }), {
        params: Promise.resolve({ id: alvo }),
      }),
    );
    validar(id === alvo);
    return id;
  }
  const v = await vinculos(c, q);
  validar(v.contact_id === alvo);
  const { POST } = await import("@/app/api/v1/agenda/lista-de-espera/route");
  return recibo(await POST(req(c, "agenda/lista-de-espera", { ...v, consentimento: true })));
}
export async function conferirFila(c: Sessao, q: Fila, alvo: string, id: string) {
  const v = await vinculos(c, q);
  const db = await createClient();
  const { data } = await db
    .from("calendar_waitlist")
    .select("id,status,oferta_appointment_id,created_by_user_id,owner_user_id,consentimento_em")
    .eq("organization_id", c.org)
    .eq("id", id)
    .eq("contact_id", v.contact_id)
    .eq("event_type_id", v.event_type_id)
    .single()
    .throwOnError();
  validar(
    !data.oferta_appointment_id &&
      (q.acao === "entrar_na_espera"
        ? alvo === v.contact_id &&
          data.created_by_user_id === c.usuario &&
          data.status === "waiting" &&
          !data.owner_user_id &&
          data.consentimento_em
        : alvo === id && data.status === "cancelled"),
  );
  return { v, data };
}
async function hotel(c: Sessao, q: Hotel) {
  const db = await createClient();
  const { data } = await db
    .from("hotelaria_propriedades")
    .select("id,nome,fuso,horario_checkin,horario_checkout,updated_at")
    .eq("organization_id", c.org)
    .eq("nome", q.hotel)
    .limit(2)
    .throwOnError();
  validar(data.length === 1 && data[0], "Indique o nome exato de um único hotel.");
  return data[0];
}
const igual = (q: Hotel, x: { horario_checkin: string | null; horario_checkout: string | null }) =>
  x.horario_checkin?.slice(0, 5) === q.entrada && x.horario_checkout?.slice(0, 5) === q.saida;
export async function prepararHotel(c: Sessao, q: Hotel) {
  const x = await hotel(c, q);
  validar(!igual(q, x), "O hotel já usa esses horários.");
  return {
    ...base(x.id, x),
    valor_anterior: [x.horario_checkin, x.horario_checkout]
      .map((s) => s?.slice(0, 5) ?? "—")
      .join(" / "),
  };
}
export async function salvarHotel(c: Sessao, q: Hotel, id: string) {
  const { PATCH } = await import("@/app/api/v1/hotelaria/propriedades/[id]/route");
  validar(
    (
      await PATCH(
        req(
          c,
          "hotelaria/propriedades/" + id,
          { horario_checkin: q.entrada, horario_checkout: q.saida },
          "PATCH",
        ),
        { params: Promise.resolve({ id }) },
      )
    ).ok,
  );
  return id;
}
export async function conferirHotel(c: Sessao, q: Hotel, id: string) {
  const a = await hotel(c, q);
  validar(a.id === id && igual(q, a));
  return a;
}
async function manifestacao(c: Sessao, q: Manifestacao) {
  const db = await createClient();
  const { data } = await db
    .from("ouvidoria_manifestacoes")
    .select("id,status,updated_at")
    .eq("organization_id", c.org)
    .eq("protocolo", q.protocolo)
    .maybeSingle()
    .throwOnError();
  validar(data, "Confira o protocolo da ouvidoria.");
  return data;
}
export async function prepararManifestacao(c: Sessao, q: Manifestacao) {
  const x = await manifestacao(c, q);
  validar(
    x.status !== "concluida" && x.status !== q.situacao,
    "Confira a situação atual. Para reabrir, registre o motivo na ouvidoria.",
  );
  return base(x.id, x);
}
export async function salvarManifestacao(q: Manifestacao, id: string) {
  const { mudarStatusDaManifestacao } =
    await import("@/app/actions/ouvidoria/mudar-status-manifestacao");
  const r = await mudarStatusDaManifestacao({ id, status: q.situacao });
  validar(r.ok && r.para === q.situacao);
  return id;
}
export async function conferirManifestacao(c: Sessao, q: Manifestacao, id: string) {
  const a = await manifestacao(c, q);
  validar(a.id === id && a.status === q.situacao);
  return a;
}
