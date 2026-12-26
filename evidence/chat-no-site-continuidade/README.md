# Chat no site: a conversa continua

Capturas de `tests/e2e/chat-no-site-continuidade.spec.ts`: build de produção, Supabase local com o
`baseline.sql`, sem Redis, janela de 390×844. O site é outra origem (`https://loja.example`) com o
código de instalação real, dentro do iframe com `sandbox`.

| Captura | O que mostra |
|---|---|
| `0-script-antigo-sem-a-pergunta.png` | Controle: só o `webchat-janela.js` da `main`, com o servidor já novo. O que o visitante escreveu some ao mudar de página; a resposta só aparece porque o stream novo repete os últimos 2 minutos. Não é a `main` inteira |
| `1-outra-pagina-com-a-conversa.png` | Com a mudança: a mesma troca de página, com a conversa inteira e sem repetição |
| `2-digitando.png` | Segunda aba, com o sinal de digitando |
| `3-resposta-com-link.png` | Segunda aba: a resposta apagou o digitando, e o endereço virou link (o ponto final ficou fora) |
| `3-resposta-na-primeira-aba.png` | Primeira aba, no mesmo momento: a mesma resposta, uma vez |

## Duas abas, antes e depois

O mesmo roteiro nos três casos: duas abas do mesmo visitante, quatro respostas da equipe pela rota
de envio, 4 s entre elas.

| Caso | Aba 1 | Aba 2 | Capturas |
|---|---|---|---|
| `main` (bccfc29e8d), com Realtime | 0 de 4 | 4 de 4 | `4-main-aba-1.png`, `4-main-aba-2.png` |
| esta branch, com Realtime | 4 de 4 | 4 de 4 | `5-branch-aba-1.png`, `5-branch-aba-2.png` |
| esta branch, com o contêiner do Realtime parado | 4 de 4 | 4 de 4 | `6-sem-realtime-aba-1.png`, `6-sem-realtime-aba-2.png` |

A mesma spec, com o script da `main`, falha na troca de página.

**Não medido aqui:** o turno de um modelo de IA real. O digitando foi disparado por
`sinalizarDigitando`, a função que o motor chama, num processo à parte (`scripts/e2e-digitando.ts`).
