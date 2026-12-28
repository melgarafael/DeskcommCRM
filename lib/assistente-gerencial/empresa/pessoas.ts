import "server-only";
import { createClient } from "@/lib/supabase/server";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { normalizePersonName } from "@/lib/crm-b2b/normalize";
import { Impedimento, mudou, termo, unico } from "../preparar-plano";
import type { Sessao } from "./acesso";
import type { TarefaNativa } from "./operacoes-schema";
type Pessoa = Extract<TarefaNativa, { acao: "cadastrar_pessoa" }>;
export async function prepararPessoa(c: Sessao, q: Pessoa) {
  const db = await createClient();
  const normal = normalizePersonName(q.nome);
  if (!normal) throw new Impedimento("Confira o nome da pessoa.");
  const { data: pessoas } = await db
    .from("people")
    .select("id")
    .eq("organization_id", c.org)
    .eq("normalized_name", normal)
    .limit(1)
    .throwOnError();
  if (pessoas.length)
    throw new Impedimento(
      "Já existe uma pessoa com esse nome. Confira a ficha antes de criar outra.",
    );
  const { data } = await db
    .from("companies")
    .select("id,trade_name,updated_at")
    .eq("organization_id", c.org)
    .ilike("trade_name", termo(q.empresa))
    .limit(2)
    .throwOnError();
  const registro = unico(data, "Informe o nome exato de uma única empresa cadastrada.");
  return { alvo: registro.id, anterior: null, base: hashDoCorpo(registro) };
}
export async function conferirPessoa(c: Sessao, q: Pessoa, id: string, empresa: string) {
  const db = await createClient();
  const { data: pessoa } = await db
    .from("people")
    .select("id,full_name,created_by,updated_at")
    .eq("organization_id", c.org)
    .eq("id", id)
    .single()
    .throwOnError();
  const { data: ligacao } = await db
    .from("company_people")
    .select("company_id,job_title,department,is_decision_maker,is_primary")
    .eq("organization_id", c.org)
    .eq("person_id", id)
    .single()
    .throwOnError();
  if (
    !pessoa ||
    pessoa.full_name !== q.nome ||
    pessoa.created_by !== c.usuario ||
    !ligacao ||
    ligacao.company_id !== empresa ||
    ligacao.job_title !== q.cargo ||
    ligacao.department !== q.departamento ||
    ligacao.is_decision_maker !== q.decide ||
    ligacao.is_primary !== false
  )
    throw new Impedimento(mudou);
  return { pessoa, ligacao };
}
