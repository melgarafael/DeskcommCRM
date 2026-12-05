# Chat no site — campos da coleta com estilo

Janela `/chat/<chave>` renderizada com o HTML real (`montarJanela`) e o `public/webchat-janela.js`
real, num Chromium dirigido por Playwright, com as rotas `/api/v1/webchat/*` simuladas. Viewport
380×600 (tamanho do iframe). `antes-*` usa os dois arquivos da `upstream/main` (2929dcb122);
`depois-*`, os desta branch.

1. `*-1-coleta.png` — depois de "Aceitar e continuar"
2. `*-2-foco.png` — com o foco no telefone
3. `*-3-erro.png` — "Continuar" com nome e telefone obrigatórios vazios

Medida do campo nome por `getComputedStyle`, na tela 3:

| | largura | borda | raio | padding | aria-invalid |
|---|---|---|---|---|---|
| antes | 177px | 2px inset rgb(118,118,118) | 0px | 1px 2px | (ausente) |
| depois | 354px | 1px solid rgb(185,28,28) | 8px | 8.8px 11.2px | true |

O botão "Abrir link" (Conexões › Chat no site) foi provado só pelo teste de componente
(`CanalChatClient.test.tsx`), não pela tela com o app de pé.
