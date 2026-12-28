import "server-only";
import { NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { editarCadenciaSchema } from "@/lib/cadencias/schemas";
import { Impedimento, mudou, termo } from "../preparar-plano";
import type { Sessao } from "./acesso";
import type { TarefaNativa } from "./operacoes-schema";
type Cadencia = Extract<TarefaNativa, { acao: "criar_cadencia" }>;
const rota = "http://localhost/api/v1/cadencias";
export function documentoDaCadencia(q: Cadencia, operacao: string) {
  const passos = q.passos.map((p, i) => {
    const id = operacao + "-" + (i + 1);
    switch (p.tipo) {
      case "espera":
        return { id, tipo: p.tipo, diasUteis: p.dias_uteis };
      case "email":
        return {
          id,
          tipo: p.tipo,
          assunto: p.assunto,
          corpo: p.corpo,
          mesmaConversa: p.mesma_conversa,
        };
      case "tarefa":
        return { id, tipo: p.tipo, titulo: p.titulo, prazoDias: p.prazo_dias };
    }
  });
  if (
    !q.passos.some((x) => x.tipo === "email") ||
    q.passos.find((x) => x.tipo === "email")?.mesma_conversa
  )
    throw new Impedimento("Inclua um primeiro e-mail com assunto e texto próprios.");
  return editarCadenciaSchema.parse({ passos }).passos!;
}
export async function prepararCadencia(c: Sessao, q: Cadencia) {
  documentoDaCadencia(q, "previa");
  const db = await createClient();
  const { data } = await db
    .from("email_cadences")
    .select("id")
    .eq("organization_id", c.org)
    .ilike("name", termo(q.nome))
    .limit(1)
    .throwOnError();
  if (data.length)
    throw new Impedimento(
      "Já existe uma cadência com esse nome. Confira os rascunhos antes de criar outra.",
    );
  return { alvo: c.org, anterior: null, base: hashDoCorpo(q) };
}
const ler = async (c: Sessao, q: Cadencia, id: string) => {
  const { GET } = await import("@/app/api/v1/cadencias/[id]/route");
  const r = await GET(
    new NextRequest(rota + "/" + id, { headers: { "X-Expected-Organization-Id": c.org } }),
    { params: Promise.resolve({ id }) },
  );
  if (!r.ok) throw new Impedimento(mudou);
  const dados = z
    .object({
      id: z.uuid(),
      status: z.literal("rascunho"),
      name: z.string(),
      created_by: z.uuid(),
      passos: z.array(z.unknown()),
      versao: z.number(),
    })
    .parse((await r.json()).data);
  if (dados.id !== id || dados.name !== q.nome || dados.created_by !== c.usuario)
    throw new Impedimento(mudou);
  return dados;
};
export async function salvarCadencia(c: Sessao, q: Cadencia, op: string) {
  const { POST } = await import("@/app/api/v1/cadencias/route");
  const { PATCH } = await import("@/app/api/v1/cadencias/[id]/route");
  const headers = { "Content-Type": "application/json", "X-Expected-Organization-Id": c.org };
  const passos = documentoDaCadencia(q, op);
  const criada = await POST(
    new NextRequest(rota, { method: "POST", headers, body: JSON.stringify({ name: q.nome }) }),
  );
  if (!criada.ok) throw new Impedimento("Confira se o rascunho foi criado na tela de cadências.");
  const id = z.uuid().parse((await criada.json()).data.id);
  const atual = await ler(c, q, id);
  if (atual.passos.length) throw new Impedimento(mudou);
  const resposta = await PATCH(
    new NextRequest(rota + "/" + id, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ passos }),
    }),
    { params: Promise.resolve({ id }) },
  );
  if (!resposta.ok)
    throw new Impedimento(
      "A cadência foi criada, mas os passos não foram confirmados. Confira o rascunho antes de continuar.",
    );
  return id;
}
export async function conferirCadencia(c: Sessao, q: Cadencia, op: string, id: string) {
  const atual = await ler(c, q, id);
  if (hashDoCorpo(atual.passos) !== hashDoCorpo(documentoDaCadencia(q, op)))
    throw new Impedimento(mudou);
  return atual;
}
