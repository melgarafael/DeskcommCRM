"use client";
import { useEffect, useRef, useState } from "react";

import { trocarDeOrganizacaoParaAConversa } from "@/app/actions/inbox/trocarDeOrganizacaoParaAConversa";
import { irParaAConversa } from "@/lib/inbox/ir-para-a-conversa";
import { marcarTrocaDeOrganizacao } from "@/lib/realtime/troca-de-organizacao";

/**
 * O LINK DO PUSH PODE SER DE OUTRA EMPRESA (#5886) — e a tela pergunta antes de
 * dizer que a conversa não existe.
 *
 * Chamado quando a Inbox já concluiu que não abre a conversa pedida (a busca
 * única respondeu 404). A partir daí há duas histórias, e só o servidor sabe
 * qual é a desta pessoa:
 *
 *   - a conversa é de outra organização da qual ela é membro → a action troca a
 *     empresa ativa (o mesmo caminho do seletor) e a tela RECARREGA no link
 *     original; a conversa abre, agora na empresa certa;
 *   - não é membro, ou a troca foi recusada → nada acontece e a mensagem de
 *     "fora do seu acesso" aparece, que é a verdade nesse caso.
 *
 * Enquanto a resposta não chega, `trocando` é `true`: a tela mostra o
 * "Verificando o acesso à conversa…" que ela já usa, em vez de acusar um erro
 * que pode estar errado. Uma tentativa por conversa e por documento — o
 * `tentadas` existe para o efeito não repetir a pergunta a cada render.
 *
 * O efeito NÃO tem cleanup que descarte a resposta, de propósito: o id pode
 * sumir e voltar com a action em voo (ex.: a busca refaz por um evento de
 * participação do próprio usuário). Com o descarte, a resposta se perdia e o
 * `tentadas` impedia a nova pergunta — a tela ficava presa em "Verificando…".
 */
export function useTrocaDeOrganizacaoDaConversa(conversaId: string | null): boolean {
  const tentadas = useRef(new Set<string>());
  const [negada, setNegada] = useState<string | null>(null);

  useEffect(() => {
    if (!conversaId || tentadas.current.has(conversaId)) return;
    tentadas.current.add(conversaId);
    // Cala os canais ANTES da action, não depois: o cookie novo chega na
    // resposta dela, antes de o `then` rodar. Recusa ou falha desligam, e o
    // desligar faz os canais relerem o que calaram (`aoCancelarTroca`).
    marcarTrocaDeOrganizacao(true);
    void trocarDeOrganizacaoParaAConversa(conversaId)
      .then((resultado) => {
        if (resultado.trocou) {
          // Documento novo, como no seletor de organização: elimina o
          // QueryClient e as respostas em voo da empresa anterior, e abre a
          // conversa agora na empresa certa.
          irParaAConversa(conversaId);
          return;
        }
        marcarTrocaDeOrganizacao(false);
        setNegada(conversaId);
      })
      .catch(() => {
        marcarTrocaDeOrganizacao(false);
        // Falha de rede/servidor não pode virar uma tela em "verificando" para
        // sempre: cai no mesmo desfecho da recusa, a mensagem de acesso.
        setNegada(conversaId);
      });
  }, [conversaId]);

  return conversaId !== null && negada !== conversaId;
}
