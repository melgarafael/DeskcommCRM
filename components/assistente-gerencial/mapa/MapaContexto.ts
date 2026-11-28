"use client";

import { createContext, useContext } from "react";

import type { EstadoMapa } from "./MapaSessao";

export const ContextoMapa = createContext<EstadoMapa | null>(null);

export function useMapaSessaoOpcional(): EstadoMapa | null {
  return useContext(ContextoMapa);
}

export function useMapaSessao(): EstadoMapa {
  const contexto = useMapaSessaoOpcional();
  if (!contexto) throw new Error("O canvas precisa do MapaSessaoProvider.");
  return contexto;
}
