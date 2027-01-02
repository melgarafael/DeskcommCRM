import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";

import type { ChaveDeOperacao, ClasseDeEfeito, Funcao, SituacaoDoItem } from "../contratos";

/** `ator` é a pessoa que aprovou (na prévia, a autora da tarefa). `admin` ignora RLS: filtre a empresa sempre. */
export interface CtxOperacao {
  admin: SupabaseClient;
  orgId: string;
  ator: { userId: string };
  requestId: string;
}

/** `quantidade` nula = não dá para contar antes (ex.: quem ainda vai entrar na etapa). */
export interface EfeitoPrevisto {
  classe: ClasseDeEfeito;
  /** Código estável; a tela traduz. */
  codigo: string;
  quantidade: number | null;
  /** Nome do que provoca (regra, sequência, agente). Nunca texto de cliente. */
  origem?: string;
  origem_id?: string;
}

export interface ItemPrevisto {
  alvo_tipo: string;
  alvo_id: string | null;
  acao: string;
  antes: Record<string, unknown> | null;
  depois: Record<string, unknown>;
  efeitos: EfeitoPrevisto[];
  /** Fora já na prévia: nasce `pulado`, com o motivo em código. `excluido`: só na refeita, quem a pessoa já tinha tirado. */
  situacao: Extract<SituacaoDoItem, "pendente" | "pulado" | "excluido">;
  motivo: string | null;
}

export interface Impedimento {
  codigo: string;
  /** Onde corrigir: caminho no conteúdo, passo do fluxo ou chave local. */
  onde?: string;
  detalhe?: string;
}

export interface Previsao<C = unknown> {
  conteudo: C;
  /** Versões de origem: o que precisa continuar igual até a aplicação. */
  base: Record<string, unknown>;
  itens: ItemPrevisto[];
  /** A soma dos efeitos dos itens. Efeito que não é de item nenhum não seria conferido antes de aplicar. */
  efeitos: EfeitoPrevisto[];
  impedimentos: Impedimento[];
  reversivel: boolean;
}

export interface Recibo {
  alvo_tipo: string;
  alvo_id: string | null;
  versao?: string | number;
  /** Ids, códigos e o estado anterior quando a operação é reversível. */
  detalhe?: Record<string, unknown>;
}

/** Item já gravado. `chave` nasce no servidor e não muda entre tentativas. */
export interface ItemDaProposta {
  id: string;
  ordem: number;
  chave: string;
  alvo_tipo: string;
  alvo_id: string | null;
  acao: string;
  antes: Record<string, unknown> | null;
  depois: Record<string, unknown>;
  efeitos: EfeitoPrevisto[];
  situacao: SituacaoDoItem;
  recibo: Recibo | null;
}

export interface PropostaGravada<C = unknown> {
  id: string;
  tarefa_id: string;
  conteudo: C;
  base: Record<string, unknown>;
  efeitos: EfeitoPrevisto[];
  created_at: string;
  /** Todos, em ordem: um item resolve referência local pelo recibo dos anteriores. */
  itens: ItemDaProposta[];
}

/** `parte`: alguma coisa do item está no ar, mas não ele inteiro. `nada`: está como era. */
export type OQueEstaNoAr = "parte" | "nada" | "nao_da_para_saber";

export type Conferencia = { ok: true } | { ok: false; situacao: "pulado" | "recusado"; motivo: string };

export interface Operacao<C = unknown> {
  chave: ChaveDeOperacao;
  rotulo: string;
  versao: number;
  funcoes: readonly Funcao[];
  papelParaAprovar: "manager" | "admin";
  aceitaMandato: boolean;
  conteudo: z.ZodType<C>;
  /** Sem escrita nenhuma. */
  prever(ctx: CtxOperacao, conteudo: C): Promise<Previsao<C>>;
  /** De novo, na hora de aplicar. */
  conferir(ctx: CtxOperacao, proposta: PropostaGravada<C>, item: ItemDaProposta): Promise<Conferencia>;
  aplicar(ctx: CtxOperacao, proposta: PropostaGravada<C>, item: ItemDaProposta): Promise<Recibo>;
  /** Depois de uma queda: o efeito já existe? */
  localizar(ctx: CtxOperacao, proposta: PropostaGravada<C>, item: ItemDaProposta): Promise<Recibo | null>;
  /**
   * Depois de uma queda, ao aplicar ou ao desfazer, quando `localizar` não reconhece o efeito. Obrigatório onde outra pessoa
   * pode ter mudado o mesmo dado no meio. Sem isto, não reconhecer é não estar no ar.
   */
  noAr?(ctx: CtxOperacao, proposta: PropostaGravada<C>, item: ItemDaProposta): Promise<OQueEstaNoAr>;
  /**
   * Recusar com `mudou_desde_a_aplicacao` afirma que NADA foi gravado: o item volta a "aplicado" sem conferir o que está no ar.
   * Quem já gravou uma parte não pode recusar com esse código.
   */
  reverter?(ctx: CtxOperacao, proposta: PropostaGravada<C>, item: ItemDaProposta): Promise<Recibo>;
}
