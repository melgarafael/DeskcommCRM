import "server-only";
import { z } from "zod";
import { NextRequest } from "next/server";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { normalizeCnpj } from "@/lib/crm-b2b/normalize";
import { createClient } from "@/lib/supabase/server";
import { Impedimento, mudou, unico } from "../preparar-plano";
import type { Sessao } from "./acesso";
import type { TarefaNativa } from "./operacoes-schema";
type Importar = Extract<TarefaNativa, { acao: "importar_empresas" }>;
type Lote = Importar | Extract<TarefaNativa, { acao: "desfazer_importacao" }>;
const arquivo = (q: Lote) => "empresas-" + q.lote + ".csv";
const url = "http://localhost/api/v1/imports";
function exigir(ok: unknown, mensagem = mudou): asserts ok {
  if (!ok) throw new Impedimento(mensagem);
}
export function gerarArquivo(q: Importar) {
  const identificadores = new Set<string>();
  const linhas = q.empresas.map(({ nome, cnpj }) => {
    exigir(
      normalizeCnpj(cnpj) === cnpj && !identificadores.has(cnpj),
      "Confira os CNPJs. Cada empresa precisa de um identificador válido e único.",
    );
    identificadores.add(cnpj);
    exigir(!/^[=+@-]/.test(nome.trim()), "Confira o nome da empresa.");
    return '"' + nome.replaceAll('"', '""') + '",' + cnpj;
  });
  return ["Empresa,CNPJ", ...linhas].join("\r\n");
}
async function importar(c: Sessao, q: Importar, previa: boolean) {
  const { POST } = await import("@/app/api/v1/imports/route");
  const corpo = new FormData();
  corpo.set("file", new File([gerarArquivo(q)], arquivo(q), { type: "text/csv" }));
  corpo.set("mapping", JSON.stringify({ company_name: "Empresa", cnpj: "CNPJ" }));
  corpo.set("enrich", "false");
  corpo.set("previa", String(previa));
  const r = await POST(
    new NextRequest(url, {
      method: "POST",
      body: corpo,
      headers: { "x-expected-organization-id": c.org },
    }),
  );
  exigir(
    r.ok,
    "O CRM não confirmou a importação. Confira o histórico de lotes antes de tentar novamente.",
  );
  return (await r.json()).data;
}
async function lotes(c: Sessao, q: Lote) {
  const db = await createClient();
  const { data } = await db
    .from("import_batches")
    .select("id,filename,status,successful_rows,total_rows,undone_at,undone_by")
    .eq("organization_id", c.org)
    .eq("created_by", c.usuario)
    .eq("filename", arquivo(q))
    .limit(2)
    .throwOnError();
  return data;
}
async function linhasDoLote(c: Sessao, id: string) {
  const db = await createClient();
  const { data } = await db
    .from("import_rows")
    .select("company_id,contact_id,person_id,status,row_number")
    .eq("organization_id", c.org)
    .eq("batch_id", id)
    .order("row_number")
    .limit(26)
    .throwOnError();
  exigir(
    data.length > 0 &&
      data.length <= 25 &&
      data.every((x) => x.status === "success" && x.company_id && !x.contact_id && !x.person_id),
    "Para este lote, consulte a prévia na tela de importações.",
  );
  const ids = data.map((x) => z.uuid().parse(x.company_id));
  exigir(new Set(ids).size === ids.length);
  return ids;
}
async function desfazer(c: Sessao, id: string, confirmar: boolean) {
  const { GET, POST } = await import("@/app/api/v1/imports/[id]/undo/route");
  const metodo = confirmar ? POST : GET;
  const res = await metodo(
    new NextRequest(url + "/" + id + "/undo", {
      method: confirmar ? "POST" : "GET",
      headers: { "x-expected-organization-id": c.org },
    }),
    { params: Promise.resolve({ id }) },
  );
  exigir(res.ok, "Não foi possível confirmar a reversão. Confira o lote na tela de importações.");
  return (await res.json()).data;
}
export async function previaDoLote(c: Sessao, q: Lote) {
  const lotesDoUsuario = await lotes(c, q);
  if (q.acao === "importar_empresas") {
    exigir(!lotesDoUsuario.length, "Já há uma importação sua com esse nome. Confira o histórico.");
    const totais = z
      .object({ novas: z.number().int(), total: z.number().int(), ja_existem: z.number().int() })
      .parse((await importar(c, q, true)).previa);
    exigir(
      totais.total === q.empresas.length && totais.novas === totais.total,
      "Há CNPJ já cadastrado ou linha inválida. Nenhuma linha foi gravada. Confira a lista.",
    );
    return {
      alvo: c.org,
      anterior: null,
      base: hashDoCorpo({ q, totais }),
      quantidade: totais.novas,
    };
  }
  const lote = unico(
    lotesDoUsuario,
    "Informe o nome exato de um lote de empresas que você importou.",
  );
  exigir(
    !lote.undone_at && lote.status === "completed" && lote.total_rows === lote.successful_rows,
  );
  const ids = await linhasDoLote(c, lote.id);
  const db = await createClient();
  const { data } = await db
    .from("companies")
    .select("id,trade_name,updated_at")
    .eq("organization_id", c.org)
    .eq("created_by", c.usuario)
    .in("id", ids)
    .order("id")
    .throwOnError();
  const resumo = await desfazer(c, lote.id, false);
  exigir(
    data.length === lote.total_rows &&
      resumo.apagaria?.empresas === data.length &&
      resumo.apagaria?.pessoas === 0 &&
      resumo.apagaria?.contatos === 0 &&
      resumo.mantidos?.length === 0,
    "O lote tem registros em uso ou alterados. Abra a prévia na tela de importações.",
  );
  return {
    alvo: lote.id,
    anterior: null,
    base: hashDoCorpo({ lote, ids, data }),
    quantidade: data.length,
    afetadas: data.map((x) => x.trade_name),
  };
}
export async function aplicarLote(c: Sessao, q: Lote, id: string, quantidade?: number) {
  if (q.acao === "importar_empresas") return z.uuid().parse((await importar(c, q, false)).batch_id);
  exigir(quantidade && quantidade > 0);
  conferirReversao(await desfazer(c, id, true), quantidade);
  return id;
}

export function conferirReversao(resultado: unknown, quantidade: number) {
  const validacao = z
    .object({
      mantidos: z.array(z.unknown()).length(0),
      apagados: z.object({
        contatos: z.literal(0),
        pessoas: z.literal(0),
        empresas: z.number().int().positive(),
      }),
    })
    .safeParse(resultado);
  exigir(validacao.success && validacao.data.apagados.empresas === quantidade);
}
export async function conferirImportacao(c: Sessao, q: Lote, id: string, quantidade?: number) {
  const lote = unico(await lotes(c, q), mudou);
  exigir(
    lote.id === id &&
      lote.status === "completed" &&
      lote.total_rows === quantidade &&
      lote.successful_rows === quantidade,
  );
  if (q.acao === "desfazer_importacao") {
    exigir(lote.undone_at && lote.undone_by === c.usuario);
    return lote;
  }
  exigir(!lote.undone_at);
  const ids = await linhasDoLote(c, id);
  const db = await createClient();
  const { data } = await db
    .from("companies")
    .select("id,trade_name,normalized_cnpj")
    .eq("organization_id", c.org)
    .eq("created_by", c.usuario)
    .in("id", ids)
    .order("id")
    .throwOnError();
  exigir(
    data.length === quantidade &&
      q.empresas.every((e) =>
        data.some((x) => x.trade_name === e.nome && x.normalized_cnpj === e.cnpj),
      ),
  );
  return { lote, data };
}
