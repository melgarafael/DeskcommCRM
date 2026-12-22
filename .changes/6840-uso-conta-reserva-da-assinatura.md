---
impacto: capacidade_nova
secao: adicionado
titulo: Uso do servidor mostra quantas chamadas caíram na reserva da assinatura do ChatGPT
---

A tela de uso do servidor (`/admin/usage`) agora mostra, embaixo do custo de cada empresa, quantas chamadas da IA foram para a chave paga da OpenAI quando a assinatura do ChatGPT acabou. Só conta chamada que deu certo: falha não foi cobrada.

- `app/api/v1/admin/usage/route.ts` devolve `ai_reserva_da_assinatura_count` por empresa, contando linhas de `llm_calls` com `status = 'ok'` e `origem_da_escolha = 'reserva_da_assinatura'`.
- `components/admin/usage/UsageTable.tsx` mostra a frase só quando o número é maior que zero.

Refs #6840, #6304.
