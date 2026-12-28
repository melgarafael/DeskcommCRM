import "server-only";
import type { PassoNativo } from "./operacoes-schema";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { hashDoCorpo } from "@/lib/api/idempotency";
import {
  base,
  validar,
  contatoUnico,
  recibo,
  requisicaoInterna as req,
  type Acao,
} from "./internas-base";
import type { Sessao } from "./acesso";
import { valorDaComanda } from "./internas-schema";
type Comanda = Acao<"abrir_comanda">;
type Contrato = Acao<"contrato_fixo" | "parcelas_de_honorarios">;

async function abertas(c: Sessao, contato: string) {
  const db = await createClient();
  return (
    await db
      .from("sales")
      .select("id,currency,created_by_user_id")
      .eq("organization_id", c.org)
      .eq("contact_id", contato)
      .eq("status", "open")
      .limit(2)
      .throwOnError()
  ).data;
}
export async function prepararComanda(c: Sessao, q: Comanda) {
  const id = await contatoUnico(c, q.contato);
  if (q.retomar) {
    const { comanda, quantidade } = await progressoComanda(c, q, id);
    validar(quantidade < q.itens.length, "Todos os itens já estão salvos.");
    return { ...base(id, { q, comanda, quantidade }), valor_anterior: String(quantidade) };
  }
  validar(
    !(await abertas(c, id)).length,
    "Já há uma comanda aberta. Para completar, informe a lista inteira na ordem original.",
  );
  return base(id, q);
}
const itens = (q: Comanda) =>
  q.itens.map((i) => ({
    description: i.descricao,
    quantity: i.quantidade,
    unit_price_cents: i.unitario_centavos,
    discount_cents: 0,
    total_cents: i.quantidade * i.unitario_centavos,
  }));
async function lerItens(c: Sessao, id: string) {
  const db = await createClient();
  const { data } = await db
    .from("sale_items")
    .select("description,quantity,unit_price_cents,discount_cents,total_cents")
    .eq("organization_id", c.org)
    .eq("sale_id", id)
    .limit(13)
    .throwOnError();
  const linhas = z
    .array(
      z.object({
        description: z.string(),
        quantity: z.number(),
        unit_price_cents: z.number(),
        discount_cents: z.number(),
        total_cents: z.number(),
      }),
    )
    .parse(data);
  return linhas;
}
type Linha = ReturnType<typeof itens>[number];
function assinatura(a: Linha[]) {
  return a
    .map((x) => hashDoCorpo(x))
    .sort()
    .join(",");
}
export function saldoDaComanda(q: Comanda, linhas: Linha[]) {
  validar(
    linhas.length <= q.itens.length &&
      assinatura(linhas) === assinatura(itens(q).slice(0, linhas.length)),
    "Os itens já salvos divergem da lista. Confira a comanda na tela.",
  );
  return linhas.length;
}
async function progressoComanda(c: Sessao, q: Comanda, contato: string) {
  const lista = await abertas(c, contato),
    a = lista[0];
  validar(
    lista.length === 1 && a && a.currency === q.moeda && a.created_by_user_id === c.usuario,
    "Confira se foi você que abriu uma única comanda para esse contato.",
  );
  const linhas = await lerItens(c, a.id);
  return { comanda: a.id, quantidade: saldoDaComanda(q, linhas), linhas };
}
export async function conferirComanda(c: Sessao, q: Comanda, contato: string, id: string) {
  validar((await contatoUnico(c, q.contato)) === contato);
  const { comanda, quantidade, linhas } = await progressoComanda(c, q, contato);
  validar(
    comanda === id &&
      quantidade === q.itens.length &&
      linhas.reduce((s, x) => s + x.total_cents, 0) === valorDaComanda(q.itens),
  );
  return { id, contato, moeda: q.moeda, itens: assinatura(linhas) };
}
async function abrirComanda(c: Sessao, q: Comanda, contato: string, desde: number) {
  const { POST } = await import("@/app/api/v1/financeiro/comandas/route");
  const { POST: incluir } = await import("@/app/api/v1/financeiro/comandas/[id]/itens/route");
  const id = q.retomar
    ? (await progressoComanda(c, q, contato)).comanda
    : await recibo(await POST(req(c, "financeiro/comandas", { contact_id: contato })));
  const lista = itens(q);
  for (let i = desde; i < lista.length; i++) {
    const x = lista[i]!;
    const atual = await progressoComanda(c, q, contato);
    validar(atual.comanda === id && atual.quantidade === i);
    const r = await incluir(
      req(c, "financeiro/comandas/" + id + "/itens", {
        description: x.description,
        quantity: x.quantity,
        unit_price_cents: x.unit_price_cents,
      }),
      { params: Promise.resolve({ id }) },
    );
    validar(
      r.ok,
      "A comanda foi aberta. Peça para completar com a lista inteira na ordem original.",
    );
  }
  return id;
}
async function localizar(c: Sessao, q: Contrato) {
  const db = await createClient();
  const { data } = await db
    .from("crm_leads")
    .select("id,contacts!inner(id)")
    .eq("organization_id", c.org)
    .eq("contacts.organization_id", c.org)
    .eq("contacts.is_personal", false)
    .eq("contacts.is_anonymized", false)
    .eq("title", q.negocio)
    .limit(2)
    .throwOnError();
  validar(data.length === 1 && data[0], "Informe o título de um único negócio com contato.");
  const negocio = data[0].id;
  const contratos = (
    await db
      .from("honorarios_contratos")
      .select("id,modelo,valor_fixo_cents")
      .eq("organization_id", c.org)
      .eq("lead_id", negocio)
      .limit(2)
      .throwOnError()
  ).data;
  return { negocio, contratos };
}
async function parcelas(c: Sessao, id: string) {
  const db = await createClient();
  return (
    await db
      .from("honorarios_parcelas")
      .select("numero,valor_cents,vencimento,currency,financial_entry_id,status")
      .eq("organization_id", c.org)
      .eq("contrato_id", id)
      .order("numero")
      .limit(25)
      .throwOnError()
  ).data;
}
export function saldoDasParcelas(
  q: Acao<"parcelas_de_honorarios">,
  linhas: Awaited<ReturnType<typeof parcelas>>,
) {
  validar(
    linhas.length <= q.parcelas.length &&
      linhas.every((x, i) => {
        const p = q.parcelas[i];
        return (
          p &&
          x.numero === i + 1 &&
          x.valor_cents === p.valor_centavos &&
          x.vencimento === p.vencimento &&
          x.currency === q.moeda &&
          x.financial_entry_id === null &&
          x.status === "pendente"
        );
      }),
    "Há parcelas divergentes, recebidas ou vinculadas a lançamentos. Confira o contrato na tela.",
  );
  return linhas.length;
}
export async function prepararContrato(c: Sessao, q: Contrato) {
  const { negocio, contratos } = await localizar(c, q);
  if (q.acao === "contrato_fixo") {
    validar(!contratos.length, "Esse negócio já tem contrato. Confira o contrato existente.");
    return base(negocio, q);
  }
  const a = contratos[0];
  validar(
    contratos.length === 1 && a?.modelo === "fixo",
    "Indique um negócio com um único contrato fixo.",
  );
  validar(
    q.parcelas.reduce((s, x) => s + x.valor_centavos, 0) === a.valor_fixo_cents,
    "A soma das parcelas precisa coincidir com o valor do contrato.",
  );
  const linhas = await parcelas(c, a.id);
  if (q.retomar) {
    const feitas = saldoDasParcelas(q, linhas);
    validar(
      feitas > 0 && feitas < q.parcelas.length,
      "Não há um conjunto incompleto para retomar.",
    );
    return { ...base(a.id, { negocio, a, q, linhas }), valor_anterior: String(feitas) };
  }
  validar(
    !linhas.length,
    "Já existem parcelas. Para completar, informe a lista inteira com vencimentos e valores.",
  );
  return base(a.id, { negocio, a, q });
}
async function salvarContrato(c: Sessao, q: Contrato, alvo: string, desde: number) {
  if (q.acao === "contrato_fixo") {
    const { POST } = await import("@/app/api/v1/honorarios/contratos/route");
    return recibo(
      await POST(
        req(c, "honorarios/contratos", {
          modelo: "fixo",
          lead_id: alvo,
          valor_fixo_cents: q.valor_centavos,
        }),
      ),
    );
  }
  const { POST } = await import("@/app/api/v1/honorarios/contratos/[id]/parcelas/route");
  for (const [i, p] of q.parcelas.entries()) {
    if (i < desde) continue;
    validar(saldoDasParcelas(q, await parcelas(c, alvo)) === i);
    const res = await POST(
      req(c, "honorarios/contratos/" + alvo + "/parcelas", {
        numero: i + 1,
        vencimento: p.vencimento,
        valor_cents: p.valor_centavos,
      }),
      { params: Promise.resolve({ id: alvo }) },
    );
    validar(
      res.ok,
      "Confira o saldo. Peça para completar as parcelas com a lista inteira na ordem original.",
    );
  }
  return alvo;
}
export async function conferirContrato(c: Sessao, q: Contrato, alvo: string, id: string) {
  const { negocio, contratos } = await localizar(c, q);
  const a = contratos[0];
  validar(contratos.length === 1 && a?.modelo === "fixo" && a.id === id);
  if (q.acao === "contrato_fixo") {
    validar(negocio === alvo && a.valor_fixo_cents === q.valor_centavos);
    return { negocio, a };
  }
  const linhas = await parcelas(c, id);
  validar(
    id === alvo &&
      linhas.length === q.parcelas.length &&
      q.parcelas.reduce((s, x) => s + x.valor_centavos, 0) === a.valor_fixo_cents &&
      q.parcelas.every((p, i) => {
        const x = linhas[i];
        return (
          x &&
          x.numero === i + 1 &&
          x.valor_cents === p.valor_centavos &&
          x.vencimento === p.vencimento &&
          x.currency === q.moeda &&
          x.financial_entry_id === null &&
          x.status === "pendente"
        );
      }),
  );
  return { negocio, a, linhas };
}

// A trava serializa revisões do mesmo alvo. As rotas nativas gravam fora da transação
// da trava. Uma interrupção mantém os recibos e exige nova conferência do saldo.
export async function gravarFinanceiro(c: Sessao, q: Contrato | Comanda, p: PassoNativo) {
  const cliente = await getRequestPool().connect();
  let descartar = true;
  try {
    await cliente.query("begin");
    const trava = await cliente.query<{ livre: boolean }>(
      "select pg_try_advisory_xact_lock(hashtextextended($1::text,0)) as livre",
      ["operador:" + c.org + ":" + p.alvo],
    );
    validar(
      trava.rows[0]?.livre,
      "Outra revisão deste registro está em execução. Aguarde a conferência.",
    );
    const atual =
      q.acao === "abrir_comanda" ? await prepararComanda(c, q) : await prepararContrato(c, q);
    validar(atual.alvo === p.alvo && atual.base === p.base);
    const inicio = "valor_anterior" in atual ? atual.valor_anterior : undefined;
    validar(inicio === p.valor_anterior);
    const desde = Number(inicio ?? 0);
    return q.acao === "abrir_comanda"
      ? await abrirComanda(c, q, p.alvo, desde)
      : await salvarContrato(c, q, p.alvo, desde);
  } finally {
    try {
      await cliente.query("rollback");
      descartar = false;
    } finally {
      cliente.release(descartar);
    }
  }
}
