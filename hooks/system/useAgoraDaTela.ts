"use client";
import { useEffect, useState } from "react";

/**
 * O "agora" de uma tela que mostra tempo relativo (janela de 24h, "Aguardando
 * há…", "14:32"/"3 dias") — e cuja PRIMEIRA renderização tem de ser igual ao
 * HTML do servidor (#6512).
 *
 * ─── Por que o relógio local não pode decidir o primeiro render ─────────────
 *
 * `useState(() => new Date())` lê o relógio de QUEM RENDERIZA. No servidor isso
 * é a hora do servidor; na hidratação é a hora do navegador de quem está
 * olhando. Dois relógios diferentes viram dois textos diferentes — "Janela
 * fechada há 1d" de um lado, "há 3d" do outro — e o React 19 responde com o
 * `Minified React error #418` assim que a distância cruza um dia, uma hora ou
 * uma pista de `horaCurta` (meia-noite). Mesmo com os relógios certinhos, a
 * diferença de milissegundos entre a resposta e a hidratação derruba o texto
 * quando ele muda de faixa no meio do caminho.
 *
 * ─── O relógio do servidor NÃO é o relógio da tela ──────────────────────────
 *
 * O que o operador precisa ver é quanto falta AGORA, na máquina dele — o
 * servidor pode estar em outro fuso. Só que isso vale DEPOIS da hidratação. O
 * primeiro render usa o instante em que o SERVIDOR pintou a página (vem por
 * prop, no mesmo formato que `app/admin/(protected)/cobranca/page.tsx` já usa),
 * o que é idêntico dos dois lados; logo depois de montar o relógio passa a ser
 * o de quem está olhando, e a atualização automática continua a cada 30 s.
 *
 * Sem instante do servidor (teste de componente isolado ou outra tela), começa
 * do relógio local, como antes — o comportamento antigo fica preservado para
 * quem não passa a prop.
 */
export function useAgoraDaTela(
  instanteDoServidor?: string | number | Date | null,
  intervaloMs = 30_000,
): Date {
  const [agora, setAgora] = useState<Date>(() =>
    instanteDoServidor == null ? new Date() : new Date(instanteDoServidor),
  );

  useEffect(() => {
    // Depois de hidratar, o fuso de quem lê é quem manda: a janela de 24h vira
    // à meia-noite DELE, e o selo não pode depender do relógio do servidor.
    if (instanteDoServidor != null) setAgora(new Date());
    const timer = setInterval(() => setAgora(new Date()), intervaloMs);
    return () => clearInterval(timer);
  }, [instanteDoServidor, intervaloMs]);

  return agora;
}
