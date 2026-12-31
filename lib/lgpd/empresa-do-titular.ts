import { hashCpf } from "@/lib/contacts/cpf";
import { isValidCpf } from "@/lib/legal/perfil-do-pais";

interface EmpresaCadastrada {
  legal_name: string | null;
  legal_nature: string | null;
  normalized_cnpj: string | null;
}

interface Titular {
  cpf_hash: string | null;
}

const NATUREZA_DE_PESSOA =
  /^(?:individual|sole_proprietor)$|empresario \(?individual|empresa individual imobiliaria|contribuinte individual|pessoa fisica|segurado especial|leiloeiro/;

export const CPF_NO_TEXTO = /(?<!\d)\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?!\d)/g;

function simplificado(texto: string | null): string {
  return (texto ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function documentoDePessoa(empresa: EmpresaCadastrada): string | null {
  if (empresa.normalized_cnpj?.length === 10) return empresa.normalized_cnpj;
  const cpf = empresa.legal_name?.match(CPF_NO_TEXTO)?.find(isValidCpf);
  return cpf ?? null;
}

// O nome nunca basta: um homônimo receberia CNPJ, endereço e telefone de
// outra pessoa. Só o documento de pessoa da empresa, igual ao da ficha, prova.
export function empresaEhDoTitular(empresa: EmpresaCadastrada, titular: Titular): boolean {
  const documento = documentoDePessoa(empresa);
  if (documento === null || titular.cpf_hash === null) return false;
  if (empresa.legal_nature && !NATUREZA_DE_PESSOA.test(simplificado(empresa.legal_nature))) {
    return false;
  }
  return hashCpf(documento) === titular.cpf_hash;
}
