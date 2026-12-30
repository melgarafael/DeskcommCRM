"use client";
import { createContext, useContext, useRef, type ReactNode } from "react";

import { AvisoDeLigacaoNoRamal } from "@/components/voice/ramal/AvisoDeLigacaoNoRamal";
import { PainelDaLigacaoNoRamal } from "@/components/voice/ramal/PainelDaLigacaoNoRamal";
import { useTelefoneDoRamal } from "@/hooks/voice/useTelefoneDoRamal";

export type Telefone = ReturnType<typeof useTelefoneDoRamal>;
const TelefoneCtx = createContext<Telefone | null>(null);

/**
 * Monta UMA vez, no shell autenticado. `ligado` vem decidido do servidor (recurso da
 * empresa + papel): com ele falso, nada é pedido à rede e o contexto fica vazio.
 */
export function TelefoneProvider({ ligado, children }: { ligado: boolean; children: ReactNode }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const telefone = useTelefoneDoRamal(ligado, audioRef);
  const { ligacao } = telefone;
  return (
    <TelefoneCtx.Provider value={ligado && telefone.estado !== "sem_ramal" ? telefone : null}>
      {children}
      {ligado ? <audio ref={audioRef} autoPlay /> : null}
      {ligacao?.sentido === "recebida" && ligacao.estado === "tocando" ? (
        <AvisoDeLigacaoNoRamal ligacao={ligacao} atender={telefone.atender} recusar={telefone.desligar} />
      ) : ligacao ? (
        <PainelDaLigacaoNoRamal telefone={telefone} ligacao={ligacao} />
      ) : null}
    </TelefoneCtx.Provider>
  );
}

/** `null` = esta pessoa não tem telefone no CRM. */
export function useTelefone(): Telefone | null {
  return useContext(TelefoneCtx);
}
