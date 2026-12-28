import "server-only";
import { NextRequest } from "next/server";
import { z } from "zod";
import { catalogoDoOperador } from "./catalogo-do-operador";
import { grupoPorCadastro, type Passo } from "./plano";
import {
  acesso,
  Impedimento,
  mudou,
  selecionar,
  semDisparo,
  type ContextoPlano,
} from "./preparar-plano";

type Tratamento = Extract<Passo, { tipo: "tratamento" }>;

async function lerFicha(c: ContextoPlano, id: string) {
  await acesso(c, "contacts");
  const { data } = await c.db
    .from("contacts")
    .select("id,display_name,updated_at")
    .eq("organization_id", c.org)
    .eq("id", id)
    .eq("is_personal", false)
    .eq("is_anonymized", false)
    .is("is_merged_into", null)
    .maybeSingle()
    .throwOnError();
  if (!data) throw new Impedimento(mudou);
  return data;
}

export const consultaDeTratamento = grupoPorCadastro
  .pick({ nome: true })
  .extend({ email: z.email().max(254).nullable() });

export async function consultarTratamento(
  c: ContextoPlano,
  pedido: z.infer<typeof consultaDeTratamento>,
) {
  if (!(await catalogoDoOperador(c)).some((o) => o.id === "tratamento"))
    throw new Impedimento("Sem permissão para esta operação.");
  const publico = pedido.email
    ? { por: "cadastro" as const, nome: pedido.nome, email: pedido.email }
    : { por: "nomes" as const, nomes: [pedido.nome] };
  const [contato] = await selecionar(c, publico, "UTC");
  if (!contato) throw new Impedimento(mudou);
  const ficha = await lerFicha(c, contato.id);
  if (ficha.updated_at !== contato.versao) throw new Impedimento(mudou);
  return { nome: contato.nome, nome_de_preferencia: ficha.display_name };
}

export async function prepararTratamento(
  c: ContextoPlano,
  contato: Tratamento["contato"],
  depois: string,
): Promise<Tratamento> {
  const ficha = await lerFicha(c, contato.id);
  if (ficha.updated_at !== contato.versao) throw new Impedimento(mudou);
  if (ficha.display_name !== depois) await semDisparo(c, ["contact.updated"]);
  return { tipo: "tratamento", contato, antes: ficha.display_name, depois };
}

export async function conferirTratamento(c: ContextoPlano, p: Tratamento, gravado: boolean) {
  const ficha = await lerFicha(c, p.contato.id);
  if (
    gravado
      ? ficha.display_name !== p.depois
      : ficha.updated_at !== p.contato.versao || ficha.display_name !== p.antes
  )
    throw new Impedimento(mudou);
  return { id: ficha.id, versao: ficha.updated_at };
}

export async function gravarTratamento(
  c: ContextoPlano,
  p: Tratamento,
  origem: string,
  antes: () => Promise<void>,
) {
  await conferirTratamento(c, p, false);
  if (p.antes === p.depois) return;
  await semDisparo(c, ["contact.updated"]);
  const { PATCH } = await import("@/app/api/v1/contacts/[id]/route");
  await antes();
  const req = new NextRequest(new URL("/api/v1/contacts/" + p.contato.id, origem), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ display_name: p.depois }),
  });
  const resposta = await PATCH(req, {
    params: Promise.resolve({ id: p.contato.id }),
    revisao: { empresa: c.org, usuario: c.usuario, versao: p.contato.versao, antes: p.antes },
  });
  if (!resposta.ok)
    throw new Impedimento(
      resposta.status === 409
        ? mudou
        : "O CRM recusou a alteração da ficha. Confira os dados e a permissão.",
    );
}
