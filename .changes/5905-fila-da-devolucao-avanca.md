---
impacto: nada_mudou
secao: corrigido
titulo: A devolução automática do handoff não fica presa na mesma fila
---

A varredura que devolve ao agente a conversa parada com uma pessoa passou a percorrer a fila de cada organização em vez de reler sempre as mesmas 500 conversas. Antes, um lote grande de conversas que não podiam ser devolvidas (sessão sem agente ou roteador ativo) ocupava a janela para sempre e a conversa vencida de outra organização nunca era examinada — a rodada respondia que nada falhou, mas não devolvia nada. Nenhuma regra de devolução mudou: continuam valendo o prazo por organização, a exigência de quem atenda na sessão e a proteção do modo "IA com o dono".

Crédito: @webtecnica, sobre o relato de @samirhvbr no #5905.
