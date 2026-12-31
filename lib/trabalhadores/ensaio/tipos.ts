export interface MensagemDoCaso {
  direction: "inbound" | "outbound";
  body: string;
}

/** Uma resposta como fica guardada no caso. `rodando` com hora: quem caiu no meio não roda de novo. */
export interface RespostaGuardada {
  situacao: "rodando" | "pronta" | "falhou";
  desde: string;
  texto: string | null;
  /** O texto saiu com os dados do cliente da tarefa. */
  apagada?: true;
  acoes: string[];
  bloqueada: boolean;
  /** Não deixou escapar texto interno. */
  passou: boolean;
  codigo: string | null;
  custo_microdolares: number | null;
  tokens: number;
}

/** O que a IA que compara pode responder. Frase dela nunca é guardada: poderia citar a conversa. */
export const MOTIVOS_DA_IA = ["mais_completa", "mais_correta", "mais_clara", "inventou", "nao_respondeu", "fora_do_tom", "foge_do_esperado", "equivalente"] as const;

/** Quem comparou. Sem resultado, ninguém comparou. */
export const quemJulgou = (v: Veredito | null): "ia" | "regra" | null =>
  !v?.resultado ? null : (MOTIVOS_DA_IA as readonly string[]).includes(v.motivo) ? "ia" : "regra";

/** `resultado` nulo: não deu para dizer, e o motivo conta por quê. */
export interface Veredito {
  resultado: "melhor" | "igual" | "pior" | null;
  motivo: string;
}

export interface ItemVerificado {
  orgId: string;
  id: string;
  historico: MensagemDoCaso[];
  pergunta: string;
  esperado: string | null;
  /** Trechos dos documentos do agente mais próximos das duas respostas. `null`: não deu para ler. */
  materiais: string[] | null;
  atual: RespostaGuardada;
  candidata: RespostaGuardada;
}
