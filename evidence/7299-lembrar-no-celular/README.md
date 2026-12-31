# Lembrar no Inbox pelo celular (#7299)

| Antes | Depois |
| --- | --- |
| ![Horários cortados pela borda esquerda](antes.png) | ![Três horários inteiros sob Lembrar](depois.png) |

Capturas do Chromium em 360 × 820 pixels CSS, com toque e escala de dispositivo 3.
Na base `5209e17c76`, o painel lateral de 128 px tinha 71,33 px disponíveis
com a folga da borda. Começava em x = −40,67 px e o texto em x = −27,67 px.
Com a correção, os três itens ocupam de x = 111,33 a 333,33 px no menu da
conversa. O texto de Lembrar usa a cor de frente do destaque do tema.

## Como conferir

1. Abra uma conversa em andamento no Inbox em 360 × 820 e toque em ⋯ e em Lembrar.
2. Confira os três horários completos. Toque de novo em Lembrar para recolher
   sem agendar. Abra e escolha um horário. Com lembrete ativo, confira o cancelamento.
3. No computador, confira que o submenu ainda abre ao lado e que o texto fica
   legível com o item em foco e com o submenu aberto.

## Resultados locais

O ensaio com Playwright montou o cabeçalho real, o menu Radix, o componente
de lembrete e o CSS da aplicação com dados sintéticos. A sessão, o contexto
de voz, o Supabase e as respostas da API foram simulados. A medição conferiu
as caixas e o texto das opções, a cor do item aberto e o pedido enviado pelo
navegador ao selecionar uma opção.

| Largura × altura em px CSS | Ação | Chromium 156 | Firefox 162 |
| --- | --- | --- | --- |
| 360 × 820 | 1 hora | passou | passou |
| 320 × 640 | 3 horas | passou | passou |
| 390 × 844 | 24 horas, tema escuro | passou | passou |
| 412 × 915 | cancelar | passou | passou na repetição |
| 430 × 932 | 3 horas | passou | passou |
| 820 × 360 | 24 horas | passou | passou |
| 1280 × 820 | 3 horas | passou | passou |
| 1366 × 768 | cancelar, tema escuro | passou | passou |

Em 412 px, o Firefox excedeu o prazo ao esperar o menu fechar no primeiro
ensaio. Na repetição, registramos o toque, o clique, um único DELETE e o
fechamento. A causa do primeiro timeout ficou em aberto.

O Vitest passou nos 72 testes dos seis arquivos abaixo com um worker e o
prazo padrão. Uma execução anterior com dois workers teve três timeouts.
ESLint nos quatro arquivos TypeScript alterados, verificação de tipos dos
componentes alterados e validação do fragmento de versão passaram.

```sh
pnpm exec vitest run --maxWorkers=1 tests/unit/snooze-button.test.tsx \
  tests/unit/inbox-barra-enxuta-3003.test.tsx \
  tests/unit/kanban-submenu-responsavel.test.tsx \
  components/inbox/ConversationHeader*.test.tsx
```

**Não houve teste completo no CRM autenticado, em aparelho físico ou com
WhatsApp real.** O caso A-9 foi acrescentado à suíte de celular para rodar
com o CRM e o banco semeado. Não executamos essa suíte nem a suíte completa
do projeto. O ensaio isolado não verifica persistência ou entrega do lembrete.
