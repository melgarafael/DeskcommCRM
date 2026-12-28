import "server-only";
import { randomUUID } from "node:crypto";
import { canonicalPhoneBR, phoneLookupVariants } from "@/lib/channels/phone-variants";
import { contactCreateSchemaDoPais } from "@/lib/schemas/contacts";
import { perfilDaOrganizacao } from "@/lib/legal/perfil-do-pais";
import { createContactHandler } from "@/app/api/v1/contacts/_handler";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { ApiError } from "@/lib/api/types";
import type { Passo, PessoaDoPedido } from "./plano";
import {
  acesso,
  Impedimento,
  mudou,
  semDisparo,
  termo,
  type ContextoPlano,
} from "./preparar-plano";

export type Ficha = Extract<Passo, { tipo: "ficha" }>;
type Chaves = Pick<Ficha, "nome" | "email" | "telefone">;
const escolher =
  "Os dados não identificam a mesma ficha. Confira o nome e escolha o telefone ou o e-mail da pessoa certa.";
const normal = (s: string) => s.trim().normalize("NFKC").toLocaleLowerCase("pt-BR");

function busca(c: ContextoPlano) {
  return c.db
    .from("contacts")
    .select("id,name,updated_at,created_by_user_id")
    .eq("organization_id", c.org)
    .eq("is_personal", false)
    .eq("is_anonymized", false)
    .is("is_merged_into", null);
}

// As chaves são consultadas separadamente para nunca eleger o primeiro resultado de um OR.
async function identificar(c: ContextoPlano, p: Chaves) {
  await acesso(c, "contacts");
  if (!p.telefone && !p.email) {
    const { data } = await busca(c).ilike("name", termo(p.nome)).limit(2).throwOnError();
    if (data.length !== 1)
      throw new Impedimento(`Qual é o telefone com código do país ou o e-mail de ${p.nome}?`);
    return data[0]!;
  }
  const email = p.email
    ? (await busca(c).eq("email_normalized", p.email).limit(2).throwOnError()).data
    : [];
  const telefone = p.telefone
    ? (await busca(c).in("phone_number", phoneLookupVariants(p.telefone)).limit(2).throwOnError())
        .data
    : [];
  if (
    email.length > 1 ||
    telefone.length > 1 ||
    (p.email && p.telefone && email[0]?.id !== telefone[0]?.id)
  )
    throw new Impedimento(escolher);
  const atual = email[0] ?? telefone[0];
  if (atual && normal(atual.name ?? "") !== normal(p.nome)) throw new Impedimento(escolher);
  return atual;
}

async function dadosNovos(c: ContextoPlano, p: Chaves) {
  const perfil = await perfilDaOrganizacao(c.db, c.org);
  const dados = contactCreateSchemaDoPais(perfil).safeParse({
    name: p.nome,
    email: p.email ?? undefined,
    phone_number: p.telefone ?? undefined,
    source: "assistente",
  });
  if (!dados.success || (!dados.data.phone_number && !dados.data.email))
    throw new Impedimento(
      "Confira o telefone com código do país ou o e-mail para cadastrar a pessoa.",
    );
  await semDisparo(c, ["contact.created"]);
  return dados.data;
}

export async function prepararFicha(c: ContextoPlano, entrada: PessoaDoPedido): Promise<Ficha> {
  const chaves = {
    nome: entrada.nome,
    email: entrada.email?.toLowerCase() ?? null,
    telefone: entrada.telefone ? canonicalPhoneBR(entrada.telefone) : null,
  };
  // O pedido de uma ficha nova não pode desviar para um homônimo só porque o nome bateu.
  if (entrada.se_ausente === "cadastrar" && !chaves.email && !chaves.telefone)
    throw new Impedimento(`Qual é o telefone com código do país ou o e-mail de ${entrada.nome}?`);
  const atual = await identificar(c, chaves);
  if (atual) return { tipo: "ficha", ...chaves, id: atual.id, versao: atual.updated_at };
  if (entrada.se_ausente !== "cadastrar")
    throw new Impedimento(
      `Não encontrei a ficha de ${entrada.nome}. Quer conferir os dados ou fazer um novo cadastro?`,
    );
  await dadosNovos(c, chaves);
  return { tipo: "ficha", ...chaves, id: randomUUID(), versao: null };
}

export async function revisarFicha(c: ContextoPlano, p: Ficha) {
  const atual = await identificar(c, p);
  if (p.versao !== null) {
    if (atual?.id !== p.id || atual.updated_at !== p.versao) throw new Impedimento(mudou);
    return;
  }
  if (atual) throw new Impedimento(mudou);
  return dadosNovos(c, p);
}

export async function conferirFicha(c: ContextoPlano, p: Ficha) {
  const atual = await identificar(c, p);
  if (!atual || atual.id !== p.id || (p.versao === null && atual.created_by_user_id !== c.usuario))
    throw new Impedimento(
      "Não consegui confirmar a ficha revisada. Confira os contatos antes de repetir.",
    );
  return { id: atual.id, versao: atual.updated_at };
}

export async function executarFicha(c: ContextoPlano, p: Ficha, antes: () => Promise<void>) {
  const dados = await revisarFicha(c, p);
  if (!dados) return;
  if (await requireSupportWrite()) throw new Impedimento("Sem permissão para esta operação.");
  const auth = await acesso(c, "contacts");
  await antes();
  try {
    const { contact, conversa } = await createContactHandler(
      c.db,
      {
        organization_id: c.org,
        actor: { type: "user", id: c.usuario, role: auth.org.role },
        requestId: c.requestId,
        idioma: auth.user.idioma,
      },
      dados,
      undefined,
      { porta: "prospeccao", idRevisado: p.id },
    );
    if (contact.id !== p.id || conversa.aberta) throw new Impedimento(mudou);
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) throw new Impedimento(mudou);
    throw e;
  }
}
