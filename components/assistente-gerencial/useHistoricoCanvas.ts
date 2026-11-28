"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { apiClient } from "@/lib/api/client";
import { historicoTemporarioCanvas } from "@/lib/assistente-gerencial/mensagens";
import { useT } from "@/hooks/i18n/useT";
import type { MensagemGerencial } from "./AssistenteHistorico";

type Superficie = "studio" | "followup" | "automation";

/** A hidratação não escreve. Respostas de um recurso anterior nunca mudam o atual. */
export function useHistoricoCanvas(
  superficie: Superficie,
  id: string | null,
  mensagens: MensagemGerencial[],
  setMensagens: Dispatch<SetStateAction<MensagemGerencial[]>>,
) {
  const t = useT();
  const chave = id ? `${superficie}:${id}` : null;
  const [chavePronta, setChavePronta] = useState<string | null>(null);
  const [erroHistorico, setErroHistorico] = useState<"leitura" | "escrita" | null>(null);
  const [expiraEm, setExpiraEm] = useState<string | null>(null);
  const [tentativaLeitura, setTentativaLeitura] = useState(0);
  const [tentativaEscrita, setTentativaEscrita] = useState(0);
  const geracao = useRef(0);
  const ultimaVersao = useRef("[]");
  const fila = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    const atual = ++geracao.current;
    const controller = new AbortController();
    // Trocar o recurso invalida a hidratação antes de iniciar a nova leitura.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setChavePronta(null);
    setErroHistorico(null);
    setExpiraEm(null);
    ultimaVersao.current = "[]";
    if (!id) return;
    setMensagens([]);
    void apiClient
      .get<{ data: { messages: MensagemGerencial[]; expires_at: string | null } }>(
        `/api/v1/assistente-gerencial/historico/${superficie}/${id}`,
        { signal: controller.signal },
      )
      .then(({ data }) => {
        if (controller.signal.aborted || atual !== geracao.current) return;
        ultimaVersao.current = JSON.stringify(historicoTemporarioCanvas(data.messages));
        setMensagens(data.messages);
        setExpiraEm(data.expires_at);
        setChavePronta(`${superficie}:${id}`);
      })
      .catch(() => {
        if (!controller.signal.aborted && atual === geracao.current) setErroHistorico("leitura");
      });
    return () => {
      controller.abort();
      geracao.current += 1;
    };
  }, [id, superficie, setMensagens, tentativaLeitura]);

  useEffect(() => {
    if (!expiraEm || chavePronta !== chave) return;
    const timer = window.setTimeout(
      () => {
        // Expirar a apresentação não é um novo pedido de escrita.
        ultimaVersao.current = "[]";
        setMensagens([]);
        setExpiraEm(null);
      },
      Math.max(0, Date.parse(expiraEm) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [chave, chavePronta, expiraEm, setMensagens]);

  useEffect(() => {
    if (!id || chavePronta !== chave) return;
    const snapshot = historicoTemporarioCanvas(mensagens);
    const assinatura = JSON.stringify(snapshot);
    if (ultimaVersao.current === assinatura) return;
    ultimaVersao.current = assinatura;
    const atual = geracao.current;
    const url = `/api/v1/assistente-gerencial/historico/${superficie}/${id}`;
    fila.current = fila.current
      .catch(() => undefined)
      .then(async () => {
        if (atual !== geracao.current) return;
        if (snapshot.length) {
          const resposta = await apiClient.put<{ data: { expires_at: string } }>(url, {
            messages: snapshot,
          });
          if (atual === geracao.current) setExpiraEm(resposta.data.expires_at);
        } else {
          await apiClient.delete(url);
          if (atual === geracao.current) setExpiraEm(null);
        }
        if (atual === geracao.current) setErroHistorico(null);
      })
      .catch(() => {
        if (atual === geracao.current) setErroHistorico("escrita");
      });
  }, [chave, chavePronta, id, mensagens, superficie, tentativaEscrita]);

  const tentarNovamente = useCallback(() => {
    if (chavePronta !== chave) setTentativaLeitura((valor) => valor + 1);
    else {
      ultimaVersao.current = "";
      setTentativaEscrita((valor) => valor + 1);
    }
  }, [chavePronta, chave]);
  const avisos = {
    leitura: "Não foi possível carregar a conversa anterior.",
    escrita: "Não foi possível atualizar a conversa da IA.",
  } as const;
  return {
    pronto: !id || chavePronta === chave,
    erroHistorico: erroHistorico ? t(avisos[erroHistorico]) : null,
    tentarNovamente,
  };
}
