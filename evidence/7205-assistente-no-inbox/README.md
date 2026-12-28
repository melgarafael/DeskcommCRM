# Assistente no Inbox · #7205

Medi com Playwright no CRM local em modo de produção, na base `007439b0` com a correção. Usei Chromium 156 e Firefox 162, banco novo do `supabase/baseline.sql`, dono criado pelo `bootstrap-owner`, uma empresa com o Studio ativo e uma conversa de teste atribuída ao dono. Os dois navegadores deram as mesmas medidas em pixels CSS.

## Como conferir

1. Abra uma conversa em uma janela de 900 px de altura. Em Configurações da empresa, alterne “Usar o assistente do CRM nesta empresa”. Volte ao Inbox e meça a grade a cada mudança.
2. Em 768 px, clique em “Nota interna” e volte a “Responder”. Confira que o modo muda e que o botão do Assistente fica na linha da busca.
3. Abra o Assistente com o mouse, feche com Esc e reabra com Enter. Ao fechar, o foco volta para o botão. Ao abrir, vai para o campo de pergunta. Envie uma pergunta e confira o identificador da conversa na requisição.
4. Com o painel de chamada visível, confira que a grade termina antes dele. Ao terminar a chamada, a grade deve recuperar a altura anterior.

| Largura | Altura com Assistente desligado | Altura com Assistente ligado | Margem inferior | Largura da busca desligado → ligado |
| ---: | ---: | ---: | ---: | ---: |
| 768 | 796 | 796 | 24 | 231 → 179 |
| 1280 | 796 | 796 | 24 | 203 → 159 |
| 1440 | 796 | 796 | 24 | 203 → 159 |
| 1920 | 796 | 796 | 24 | 231 → 187 |

Em 1440 px, o painel de chamada mediu 78,5 px. A reserva passou para 95 px, a grade ficou com 725 px e voltou a 796 px após o encerramento. Usei um registro local de chamada conectada e recarreguei a página em cada estado. Não houve ligação de voz externa.

O POST para `/api/v1/assistente-gerencial/conversa` levou a pergunta, a conversa, o usuário, a organização e o caminho corretos. Sem chave de IA, a API devolveu `409 ai_not_configured` e a tela mostrou o alerta. Não avaliei uma resposta de modelo nem o envio pelo WhatsApp.

Conferi também a entrada na barra da conversa em 390 px, a volta para a busca ao redimensionar, o Inbox sem seleção e com conversa indisponível e o botão flutuante em Configurações. Nenhum erro JavaScript não tratado ou HTTP 5xx nos dois percursos.

## Abrir a conversa e voltar sem recarregar a página

No Chromium, entrei em “Minhas”, abri a conversa de teste e voltei pelo histórico do navegador. Repeti o percurso nas três larguras. A grade manteve 796 px nas nove medições. Após cada volta, cliquei no botão e confirmei que o painel abriu.

O nome acessível e a dica do botão passaram de “Assistente do CRM” para “Perguntar ao Assistente sobre esta conversa” ao abrir e voltaram a “Assistente do CRM” ao sair. A vaga oculta da barra do celular não tomou o botão da busca.

| Largura | Sem seleção | Com conversa aberta |
| ---: | --- | --- |
| 768 px | [Ver lista](sem-selecao-768.png) | [Ver conversa](inbox-768.png) |
| 1280 px | [Ver lista](sem-selecao-1280.png) | [Ver conversa](inbox-1280.png) |
| 1440 px | [Ver lista](sem-selecao-1440.png) | [Ver conversa](inbox-1440.png) |
