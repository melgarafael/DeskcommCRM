"use client";

/**
 * A VISTA ATIVA (simples ou completa) do Inbox e de Mi día, por contexto.
 *
 * O servidor lê a escolha da pessoa e o padrão da empresa e entrega aqui, para a
 * primeira pintura já sair na vista certa (sem piscar). Trocar é otimista: a tela
 * muda na hora e a gravação segue por trás; se falhar, avisa e desfaz.
 * Sem provider (testes, telas que não o montam) vale a vista COMPLETA — o
 * comportamento de antes de existir o interruptor.
 */

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";

import { salvarVistaDaPessoa } from "@/app/actions/inbox/vistaDaPessoa";
import { useT } from "@/hooks/i18n/useT";
import {
  VISTA_DA_EMPRESA_PADRAO,
  secoesDaVista,
  type SecaoDaFicha,
  type Vista,
  type VistaDaEmpresa,
} from "@/lib/inbox/vista";

interface Valor {
  vista: Vista;
  setVista: (v: Vista) => void;
  secoes: readonly SecaoDaFicha[];
  /** Etiquetas internas do bot que a vista simples tira das listas. */
  etiquetasInternas: readonly string[];
}

const Ctx = createContext<Valor>({
  vista: "completa",
  setVista: () => undefined,
  secoes: secoesDaVista("completa", VISTA_DA_EMPRESA_PADRAO),
  etiquetasInternas: [],
});

export function VistaProvider({
  inicial = "completa",
  empresa = VISTA_DA_EMPRESA_PADRAO,
  children,
}: {
  inicial?: Vista;
  empresa?: VistaDaEmpresa;
  children: ReactNode;
}) {
  const t = useT();
  const [vista, setVistaLocal] = useState<Vista>(inicial);

  const setVista = useCallback(
    (nova: Vista) => {
      setVistaLocal((anterior) => {
        if (anterior === nova) return anterior;
        void salvarVistaDaPessoa(nova).then((r) => {
          if (r.ok) return;
          setVistaLocal(anterior);
          toast.error(t("Não foi possível guardar a vista. Tente de novo."));
        });
        return nova;
      });
    },
    [t],
  );

  const valor = useMemo<Valor>(
    () => ({
      vista,
      setVista,
      secoes: secoesDaVista(vista, empresa),
      etiquetasInternas: empresa.etiquetasInternas,
    }),
    [vista, setVista, empresa],
  );
  return <Ctx.Provider value={valor}>{children}</Ctx.Provider>;
}

export function useVista(): Valor {
  return useContext(Ctx);
}
