"use client";
/**
 * O TELEFONE DESTA ABA — registra o ramal da pessoa no Asterisk do CRM, por WebRTC.
 *
 * Vive no shell autenticado: a ligação sobrevive à navegação entre telas e o telefone some
 * junto com a sessão (deslogado não toca). A credencial vem de `/voip/ramal/sessao`, só
 * serve no nosso Asterisk e fica só na memória desta aba.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import type { UA } from "jssip";
import type { RTCSession } from "jssip/lib/RTCSession";

import { useConsultaDepoisDeMontar } from "@/hooks/ui/useDepoisDeMontar";
import { apiClient } from "@/lib/api/client";
import { numeroParaDiscar } from "@/lib/voip/ramais/numero-digitado";

interface Sessao {
  ramal: string;
  usuario: string;
  senha: string;
  endereco: string | null;
}

export type EstadoDoTelefone = "sem_ramal" | "conectando" | "pronto" | "fora_do_ar";
export interface LigacaoDoRamal {
  sentido: "recebida" | "feita";
  numero: string;
  contatoId: string | null;
  estado: "tocando" | "em_curso";
  desde: number | null;
  mudo: boolean;
}
export type ErroDoTelefone = "microfone" | "nao_completou" | "numero_invalido" | null;

const AUDIO = { mediaConstraints: { audio: true, video: false } };
/** Esperas entre as tentativas de voltar; a última se repete. */
const VOLTAR_EM_MS = [2_000, 5_000, 10_000, 20_000];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const CANAL_ENTRE_ABAS = "crm-telefone-do-ramal";

export function useTelefoneDoRamal(ligado: boolean, audioRef: RefObject<HTMLAudioElement | null>) {
  const { data: sessao } = useConsultaDepoisDeMontar(useQuery({
    queryKey: ["voip", "ramal", "sessao"],
    enabled: ligado,
    queryFn: () => apiClient.get<{ data: Sessao | null }>("/api/v1/voip/ramal/sessao").then((r) => r.data),
    // Ramal criado, trocado ou desligado chega aqui sem recarregar a página.
    refetchInterval: 60_000,
    refetchIntervalInBackground: true,
  }), ligado);

  const [conexao, setConexao] = useState<"conectando" | "pronto" | "fora_do_ar">("conectando");
  const [ligacao, setLigacao] = useState<LigacaoDoRamal | null>(null);
  const [erro, setErro] = useState<ErroDoTelefone>(null);
  const uaRef = useRef<UA | null>(null);
  const atualRef = useRef<RTCSession | null>(null);
  const abasRef = useRef<BroadcastChannel | null>(null);

  const usuario = sessao?.usuario;
  const senha = sessao?.senha;
  const endereco = sessao?.endereco ?? null;

  useEffect(() => {
    if (!usuario || !senha) return;
    let vivo = true;
    let ua: UA | null = null;
    let voltar: ReturnType<typeof setTimeout> | undefined;
    let tentativas = 0;
    const sair = () => ua?.stop();
    // Ramal recém-salvo ainda não existe no Asterisk, e a primeira tentativa é recusada. O
    // JsSIP só tenta de novo quando a conexão cai; a recusa, quem repete é aqui. A senha é a
    // do nosso Asterisk, então insistir não bloqueia ninguém no PABX.
    const foraDoAr = () => {
      if (!vivo) return;
      setConexao("fora_do_ar");
      clearTimeout(voltar);
      const espera = VOLTAR_EM_MS[Math.min(tentativas, VOLTAR_EM_MS.length - 1)];
      tentativas += 1;
      voltar = setTimeout(() => {
        if (!vivo || !ua) return;
        if (ua.isConnected() && !ua.isRegistered()) ua.register();
      }, espera);
    };

    // A mesma pessoa com duas abas: recusar numa cala as outras.
    const abas = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CANAL_ENTRE_ABAS);
    abasRef.current = abas;
    if (abas) {
      abas.onmessage = () => {
        const s = atualRef.current;
        if (s?.direction === "incoming" && s.isInProgress()) s.terminate({ status_code: 486 });
      };
    }

    const acompanhar = (s: RTCSession, recebida: boolean, numero: string, contatoId: string | null) => {
      atualRef.current = s;
      setErro(null);
      setLigacao({
        sentido: recebida ? "recebida" : "feita",
        numero,
        contatoId,
        estado: "tocando",
        desde: null,
        mudo: false,
      });
      const ouvir = (pc: RTCPeerConnection) =>
        pc.addEventListener("track", (e) => {
          const el = audioRef.current;
          if (!el) return;
          el.srcObject = e.streams[0] ?? new MediaStream([e.track]);
          void el.play().catch(() => {});
        });
      // Na ligação feita a conexão já existe quando chegamos aqui; na recebida ela nasce ao atender.
      if (s.connection) ouvir(s.connection);
      else s.on("peerconnection", (e: { peerconnection: RTCPeerConnection }) => ouvir(e.peerconnection));
      s.on("accepted", () => {
        if (atualRef.current === s) setLigacao((l) => l && { ...l, estado: "em_curso", desde: Date.now() });
      });
      const fim = () => {
        if (atualRef.current !== s) return;
        atualRef.current = null;
        if (audioRef.current) audioRef.current.srcObject = null;
        setLigacao(null);
      };
      s.on("ended", fim);
      s.on("failed", (e: { cause?: string; originator?: string }) => {
        if (atualRef.current === s) {
          if (e.cause === "User Denied Media Access") setErro("microfone");
          else if (!recebida && e.originator !== "local") setErro("nao_completou");
        }
        fim();
      });
    };

    void import("jssip")
      .then((JsSIP) => {
        if (!vivo) return;
        const url = endereco ?? `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ramal/ws`;
        ua = new JsSIP.UA({
          sockets: [new JsSIP.WebSocketInterface(url)],
          uri: `sip:${usuario}@crm.invalid`,
          password: senha,
          register_expires: 120,
          user_agent: "CRM",
        });
        uaRef.current = ua;
        ua.on("registered", () => {
          if (!vivo) return;
          clearTimeout(voltar);
          tentativas = 0;
          setConexao("pronto");
        });
        ua.on("unregistered", foraDoAr);
        ua.on("registrationFailed", foraDoAr);
        ua.on("disconnected", () => vivo && setConexao("fora_do_ar"));
        ua.on("newRTCSession", (evento: unknown) => {
          const { session, request, originator } = evento as {
            session: RTCSession;
            originator: string;
            request: { from?: { uri?: { user?: string } }; getHeader(nome: string): string | undefined };
          };
          if (originator === "local") return;
          if (atualRef.current) {
            session.terminate({ status_code: 486 });
            return;
          }
          const contato = request.getHeader("X-CRM-Contato") ?? "";
          acompanhar(session, true, request.from?.uri?.user ?? "", UUID.test(contato) ? contato : null);
        });
        discarRef.current = (numero, contatoId) => {
          if (!ua || atualRef.current) return;
          acompanhar(ua.call(`sip:${numero}@crm.invalid`, AUDIO), false, numero, contatoId);
        };
        ua.start();
        // Fechar a aba desliga a ligação e tira esta aba da lista de quem toca.
        window.addEventListener("pagehide", sair);
      })
      .catch(() => vivo && setConexao("fora_do_ar"));

    return () => {
      vivo = false;
      clearTimeout(voltar);
      window.removeEventListener("pagehide", sair);
      abas?.close();
      abasRef.current = null;
      uaRef.current = null;
      discarRef.current = null;
      atualRef.current = null;
      ua?.stop();
      setLigacao(null);
      setConexao("conectando");
    };
  }, [usuario, senha, endereco, audioRef]);

  const discarRef = useRef<((numero: string, contatoId: string | null) => void) | null>(null);

  const ligar = useCallback((bruto: string, contatoId: string | null = null) => {
    const numero = numeroParaDiscar(bruto);
    if (!numero) return setErro("numero_invalido");
    if (!discarRef.current) return setErro("nao_completou");
    discarRef.current(numero, contatoId);
  }, []);
  const atender = useCallback(() => atualRef.current?.answer(AUDIO), []);
  const desligar = useCallback(() => {
    const s = atualRef.current;
    if (!s || s.isEnded()) return;
    if (s.direction === "incoming" && s.isInProgress()) {
      abasRef.current?.postMessage("recusou");
      s.terminate({ status_code: 486 });
    } else s.terminate();
  }, []);
  const alternarMudo = useCallback(() => {
    const s = atualRef.current;
    if (!s) return;
    const mudo = !s.isMuted().audio;
    if (mudo) s.mute({ audio: true });
    else s.unmute({ audio: true });
    setLigacao((l) => l && { ...l, mudo });
  }, []);
  /** Tom durante a ligação: menu do outro lado ou código de transferência do PABX. */
  const teclar = useCallback((tom: string) => {
    if (atualRef.current?.isEstablished()) atualRef.current.sendDTMF(tom, { transportType: "RFC2833" as never });
  }, []);
  const limparErro = useCallback(() => setErro(null), []);

  const estado: EstadoDoTelefone = !sessao ? "sem_ramal" : conexao;
  return {
    estado,
    ramal: sessao?.ramal ?? null,
    ligacao,
    erro,
    ligar,
    atender,
    desligar,
    alternarMudo,
    teclar,
    limparErro,
  };
}
