import type { Lead } from "@/lib/types/leads";

/** As colunas de `contacts` que esta regra usa. */
export interface ContatoComEmpresa {
  id: string;
  person_id: string | null;
  company_id: string | null;
  is_anonymized: boolean | null;
}

/** Uma linha de `company_people`: o vínculo pessoa ↔ empresa. */
export interface VinculoDaPessoa {
  id: string;
  person_id: string;
  company_id: string;
  is_primary: boolean | null;
  created_at: string;
}

export interface EmpresaDoQuadro {
  id: string;
  trade_name: string | null;
  legal_name: string | null;
}

/** `trade_name || legal_name` (a mesma régua de `lib/crm-b2b/empresa-da-prospeccao.ts`). */
export function nomeDaEmpresa(empresa: EmpresaDoQuadro | undefined): string | null {
  if (!empresa) return null;
  const fantasia = (empresa.trade_name ?? "").trim();
  if (fantasia !== "") return fantasia;
  const razao = (empresa.legal_name ?? "").trim();
  return razao !== "" ? razao : null;
}

/** `is_primary` na frente, depois o vínculo mais antigo, `id` como desempate. */
function porPrincipalDepoisAntigo(a: VinculoDaPessoa, b: VinculoDaPessoa): number {
  const pa = a.is_primary ? 0 : 1;
  const pb = b.is_primary ? 0 : 1;
  if (pa !== pb) return pa - pb;
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Anexa `contact_company_name` aos leads do quadro — UMA empresa por card.
 *
 * Ordem: `contacts.company_id` (vínculo direto, prospecção); senão os vínculos da pessoa
 * (`company_people`) por `is_primary` desc, `created_at` asc, `id` asc — a primeira com nome.
 * Ordena AQUI: não confia na ordem de chegada das leituras em lote.
 *
 * Contato anonimizado (LGPD) é PULADO: o vínculo pessoa ↔ empresa fica no banco depois da
 * anonimização, então o card tem de recusar explicitamente. Sem empresa com nome, o lead passa
 * intacto; se nenhum lead muda, devolve a MESMA lista.
 *
 * PURA: recebe o que a rota já leu (em lote, por quadro). Não consulta o banco.
 */
export function anexarEmpresaDoContato(
  leads: Lead[],
  contatos: ContatoComEmpresa[],
  vinculos: VinculoDaPessoa[],
  empresas: EmpresaDoQuadro[],
): Lead[] {
  const empresaPorId = new Map(empresas.map((e) => [e.id, e]));

  const vinculosPorPessoa = new Map<string, VinculoDaPessoa[]>();
  for (const v of vinculos) {
    const lista = vinculosPorPessoa.get(v.person_id);
    if (lista) lista.push(v);
    else vinculosPorPessoa.set(v.person_id, [v]);
  }

  const nomePorContato = new Map<string, string>();
  for (const contato of contatos) {
    if (contato.is_anonymized) continue;

    let nome = contato.company_id ? nomeDaEmpresa(empresaPorId.get(contato.company_id)) : null;
    if (!nome && contato.person_id) {
      const deles = [...(vinculosPorPessoa.get(contato.person_id) ?? [])].sort(
        porPrincipalDepoisAntigo,
      );
      for (const v of deles) {
        nome = nomeDaEmpresa(empresaPorId.get(v.company_id));
        if (nome) break;
      }
    }
    if (nome) nomePorContato.set(contato.id, nome);
  }
  if (nomePorContato.size === 0) return leads;

  return leads.map((lead) => {
    const nome = lead.contact_id ? nomePorContato.get(lead.contact_id) : undefined;
    return nome ? { ...lead, contact_company_name: nome } : lead;
  });
}
