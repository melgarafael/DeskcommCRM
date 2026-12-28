# Avisos de imagem e de áudio no painel de provedores (#6296)

Prova de tela do #6389 (Refs #6296), levado para cima da `main` pelo #7042.

- **De onde vieram:** geradas pelo CI, em `tests/e2e/prova-painel-provedores.spec.ts`,
  [run 51598296108](https://github.com/melgarafael/DeskcommCRM/actions/runs/51598296108), parte 3,
  em 24/12/2026. Nenhuma foi editada.
- **Dados:** dois modelos criados só para o teste, um sem visão e um com visão, no OpenRouter.

| Captura | Largura | O que mostra |
|---|---|---|
| [01-os-dois-avisos-1280.png](01-os-dois-avisos-1280.png) | Computador, 1280 | Com o modelo só de texto salvo como padrão, o aviso de imagem e o de áudio aparecem juntos |
| [02-os-dois-avisos-390.png](02-os-dois-avisos-390.png) | Celular, 390 | Os mesmos dois avisos. A confirmação de que o padrão foi salvo cobre o fim do cartão |
| [03-modelo-com-visao-1280.png](03-modelo-com-visao-1280.png) | Computador, 1280 | Com um modelo que enxerga escolhido, nenhum dos dois avisos aparece, e "Salvar padrão" está ativo |
| [04-aviso-no-ponto-1280.png](04-aviso-no-ponto-1280.png) | Computador, 1280 | O aviso de imagem no ponto "Ver a imagem do cliente" |

## O que estas capturas não provam

- A leitura de uma foto com uma conta ChatGPT real. Ninguém fez esse teste.
