/**
 * A PRÉVIA DA IMPORTAÇÃO NÃO PODE MONTAR UMA CONSULTA MAIOR QUE A URL AGUENTA.
 *
 * `carregarExistentes` confere o arquivo contra a base com `.in(coluna, lote)`. O
 * PostgREST recebe esse filtro na URL, e o Kong da instalação recusa URL acima de
 * 8.192 B (a nota de `lib/supabase/em-lotes.ts` mede e explica). O lote fixo de 200
 * valores só cabia para valor curto: com e-mail de empresa (~40 caracteres) ele
 * passava de 9 KB, e a prévia de uma planilha grande caía com "URI too long".
 *
 * O teste usa o cliente REAL do supabase-js, com um `fetch` que só anota a URL: o
 * tamanho medido é o que sairia pela rede (o `.in` só põe aspas quando o valor tem
 * vírgula ou parêntese, e isso muda a conta; um dublê de consulta erraria o peso).
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { carregarExistentes, type LinhaParaClassificar } from "@/lib/crm-b2b/import-previa";

const ORG = "11111111-1111-4111-8111-111111111111";
/** O teto de URL do Kong 2.8.1 (a mesma medida de `lib/supabase/em-lotes.ts`). */
const TETO_DA_URL = 8192;

function clienteQueAnotaAsUrls(): { sb: SupabaseClient; urls: URL[] } {
  const urls: URL[] = [];
  // `as unknown as`: o cliente de teste vem com `any` nos genéricos; a prévia pede o `SupabaseClient` padrão.
  const sb = createClient("http://127.0.0.1:54321", "chave-so-para-o-teste", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (entrada: RequestInfo | URL) => {
        urls.push(new URL(typeof entrada === "string" ? entrada : entrada instanceof URL ? entrada.href : entrada.url));
        return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
      },
    },
  }) as unknown as SupabaseClient;
  return { sb, urls };
}

/** CNPJ com os dois dígitos verificadores certos (a prévia descarta o que não fecha). */
function cnpjValido(i: number): string {
  const base = String(10000000 + i).padStart(8, "0") + "0001";
  const digito = (txt: string) => {
    let peso = txt.length - 7;
    let soma = 0;
    for (const c of txt) {
      soma += Number(c) * peso;
      peso = peso === 2 ? 9 : peso - 1;
    }
    const r = soma % 11;
    return r < 2 ? 0 : 11 - r;
  };
  const d1 = digito(base);
  const d2 = digito(base + d1);
  return `${base}${d1}${d2}`;
}

/** O que a planilha mandou na coluna: e-mail de empresa, celular de SP e CNPJ de 14 dígitos. */
function planilha(quantas: number): LinhaParaClassificar[] {
  return Array.from({ length: quantas }, (_, i) => ({
    rowNumber: i + 2,
    mapped: {
      name: `Pessoa ${i}`,
      email: `nome.sobrenome${String(i).padStart(4, "0")}@empresaexemplo.com.br`,
      phone: `(11) 9${String(80000000 + i)}`,
      cnpj: cnpjValido(i),
    } as unknown as LinhaParaClassificar["mapped"],
  }));
}

/** Os valores de um filtro `coluna=in.(a,b,c)` de uma URL. */
function valoresDe(url: URL, coluna: string): string[] {
  const filtro = url.searchParams.get(coluna);
  if (!filtro?.startsWith("in.(")) return [];
  return filtro
    .slice(4, -1)
    .split(",")
    .map((v) => v.replace(/^"|"$/g, ""));
}

describe("prévia da importação: cada consulta cabe na URL", () => {
  it("2.000 linhas com e-mail de empresa: nenhuma URL passa do teto e nenhum valor se perde", async () => {
    const { sb, urls } = clienteQueAnotaAsUrls();
    const linhas = planilha(2000);

    await carregarExistentes(sb, ORG, linhas);

    expect(urls.length).toBeGreaterThan(0);
    const maior = Math.max(...urls.map((u) => u.pathname.length + u.search.length));
    // Medido por `pathname + search`: é o que vai na linha do pedido, e a que o gateway conta.
    expect(maior).toBeLessThanOrEqual(TETO_DA_URL);

    // Nenhum lote se perde: todo e-mail e todo CNPJ da planilha foi perguntado ao banco.
    const emailsPerguntados = new Set(urls.flatMap((u) => valoresDe(u, "email")));
    for (const l of linhas) expect(emailsPerguntados.has(l.mapped.email)).toBe(true);
    const cnpjsPerguntados = new Set(urls.flatMap((u) => valoresDe(u, "normalized_cnpj")));
    expect(cnpjsPerguntados.size).toBe(linhas.length);
    const celularesPerguntados = new Set(urls.flatMap((u) => valoresDe(u, "phone_number")));
    expect(celularesPerguntados.size).toBeGreaterThanOrEqual(linhas.length);
  });
});
