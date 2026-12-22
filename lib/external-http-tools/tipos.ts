/**
 * Tipos da ferramenta externa genérica de API HTTP (#2486).
 *
 * A definição é o cadastro por organização (`external_http_tools`). O segredo
 * já chega aqui ABERTO no escopo da chamada (o loader decifra just-in-time), e
 * nunca é logado, auditado nem devolvido ao modelo.
 */
export type MetodoHttp = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type TipoDeParametroHttp = "string" | "number" | "boolean";
export type LocalDoParametroHttp = "path" | "query" | "body";
export type AuthHttp = "none" | "bearer" | "api_key";
export type CategoriaHttp = "read" | "write";

export interface ParametroHttp {
  nome: string;
  tipo: TipoDeParametroHttp;
  obrigatorio: boolean;
  local: LocalDoParametroHttp;
}

export interface DefinicaoFerramentaHttp {
  id: string;
  organizationId: string;
  slug: string;
  description: string;
  method: MetodoHttp;
  urlTemplate: string;
  params: readonly ParametroHttp[];
  authType: AuthHttp;
  authHeader: string | null;
  category: CategoriaHttp;
  timeoutMs: number;
  /** Plaintext só no escopo da chamada; `null` quando `authType === "none"`. */
  segredo: string | null;
}

/** O nome que o modelo vê: prefixo próprio para não colidir com o catálogo compilado. */
export function nomeDaFerramentaHttp(slug: string): string {
  return `crm_ext_${slug}`;
}
