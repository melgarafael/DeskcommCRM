# IA nos editores de follow-up e automação

## Como conferir na tela

1. Entre como administrador da instalação e instale o módulo **Assistente do CRM**. Em **Configurações da organização**, habilite a empresa de teste. Ao trocar para uma segunda empresa que continua desligada, os editores devem abrir com seus controles habituais e a barra do assistente deve desaparecer. [Empresa desligada](empresa-b.png)
2. Na empresa habilitada, escolha o modelo de follow-up em **IA › Provedores** e salve. Reabra o painel para conferir a escolha. Após uma chamada, consulte o consumo da empresa nesse mesmo painel. Na bancada, o provedor informou 1.000 tokens de entrada e 100 de saída e o painel mostrou US$ 0,00021. O valor usa tokens simulados. [Painel de provedores](provedores-1280.png)
3. Abra um follow-up em rascunho com início e fim. Peça “renomeie o início e adicione uma espera de 30 minutos antes do fim”. Revise a proposta, aplique e salve pelo editor. Reabra o fluxo e confira a espera, as duas conexões e o estado de rascunho. [Follow-up reaberto em 1280 px](fluxo-1280-reaberto.png)
4. Em uma automação pausada com uma ação, peça “chame a regra de Triagem e adicione a etiqueta confirmado apenas para contatos com a etiqueta entrada”. Confira o filtro e a ação na proposta, aplique, salve e reabra. A ação anterior deve continuar presente. No avaliador do CRM, um contato com a etiqueta de entrada passou pela condição e outro ficou de fora. [Proposta em 375 px](automacao-375-proposta.png)
5. Na empresa habilitada, a barra do assistente fica no rodapé dos dois editores, sem cobrir os controles de zoom nem a paleta. Clique nela para abrir a conversa no centro; em **Janela**, a conversa vira uma janela que se arrasta para o lado e deixa os nós à vista. **Expandir** volta ao centro e **Recolher** guarda o texto já digitado. [Barra recolhida no follow-up](barra-central-1280.png) [Conversa aberta no centro](conversa-central-1280.png) [Janela flutuante na automação em 375 px](janela-flutuante-375.png)

## Alcance da prova

Os quatro percursos de edição (dois editores em 1280 e 375 px) rodaram no Edge com Playwright. A bancada usou os componentes, rotas e avaliador do repositório, sessão e modelo simulados e PostgreSQL temporário via PGlite. A contagem de gravações dos rascunhos só avançou ao clicar em salvar. Uma tentativa de salvar uma versão antiga do follow-up recebeu HTTP 409.

A suíte E2E oficial precisa de um Supabase local preparado. A medição do custo de uma conversa típica precisa de uma empresa de teste com credencial de provedor real.
