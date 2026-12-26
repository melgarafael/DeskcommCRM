/**
 * O roteador HTTP só passa params. Uma chamada interna pode fixar a identidade
 * do novo rascunho para a chave primária impedir a repetição do mesmo efeito.
 * O contexto não é lido do corpo nem dos headers e não substitui os guards.
 */
export interface ContextoDeCriacao<T> {
  params: Promise<Record<string, never>>;
  revisao?: { empresa: string; usuario: string; id: string } & T;
}
