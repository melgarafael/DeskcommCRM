"use client";

import {
  createContext,
  useContext,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

export type MensagemGerencial = {
  role: "user" | "assistant";
  content: string;
  /** Destinos allowlisted pelo servidor; nunca produzidos livremente pelo modelo. */
  acoes?: Array<{ rotulo: string; href: string; organizacao_da_proposta?: string }>;
};

interface Historico {
  mensagens: MensagemGerencial[];
  setMensagens: Dispatch<SetStateAction<MensagemGerencial[]>>;
  rascunho: string;
  setRascunho: Dispatch<SetStateAction<string>>;
  historicoPronto: boolean;
  setHistoricoPronto: Dispatch<SetStateAction<boolean>>;
  enviando: boolean;
  setEnviando: Dispatch<SetStateAction<boolean>>;
  erro: string | null;
  provedorSelecionado: string;
  setProvedorSelecionado: Dispatch<SetStateAction<string>>;
  modeloSelecionado: string;
  setModeloSelecionado: Dispatch<SetStateAction<string>>;
  setErro: Dispatch<SetStateAction<string | null>>;
}

const Contexto = createContext<Historico | null>(null);

/**
 * A casca do app permanece montada ao trocar de rota. Guardar o estado aqui
 * mantém a conversa ao expandir o painel para a página completa, sem gravar
 * conteúdo de clientes em localStorage ou URLs. O histórico de espaços salvos
 * usa a API autenticada, com prazo de 24h.
 * O AppShell remonta este provider ao trocar de organização.
 */
export function AssistenteHistoricoProvider({ children }: { children: ReactNode }) {
  const [mensagens, setMensagens] = useState<MensagemGerencial[]>([]);
  const [rascunho, setRascunho] = useState("");
  const [historicoPronto, setHistoricoPronto] = useState(true);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [provedorSelecionado, setProvedorSelecionado] = useState("");
  const [modeloSelecionado, setModeloSelecionado] = useState("");

  return (
    <Contexto.Provider
      value={{
        historicoPronto,
        setHistoricoPronto,
        mensagens,
        setMensagens,
        rascunho,
        setRascunho,
        enviando,
        setEnviando,
        erro,
        setErro,
        provedorSelecionado,
        setProvedorSelecionado,
        modeloSelecionado,
        setModeloSelecionado,
      }}
    >
      {children}
    </Contexto.Provider>
  );
}

export function useAssistenteHistorico(): Historico {
  const contexto = useContext(Contexto);
  if (!contexto) throw new Error("O Assistente deve estar dentro do AppShell.");
  return contexto;
}

/** Seleção compartilhada apenas entre a página inteira e o popup. O follow-up usa escolha independente. */
export function useSelecaoGerencialCompartilhada() {
  const contexto = useContext(Contexto);
  return contexto
    ? {
        provider: contexto.provedorSelecionado,
        setProvider: contexto.setProvedorSelecionado,
        model: contexto.modeloSelecionado,
        setModel: contexto.setModeloSelecionado,
      }
    : null;
}
