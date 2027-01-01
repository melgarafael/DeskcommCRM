# Studio visual do Assistente do CRM

Com o módulo instalado e ligado na empresa, gestores e administradores acessam **Análise → Ver tudo em Análise → Studio visual**. A equipe compartilha os mapas. Cada pessoa vê a própria conversa, guardada por até 24 horas nos espaços salvos. O provedor da conversa é configurado em **IA → Provedores**.

Uma ligação representa uma relação no mapa. Ela não ativa uma automação, envia mensagens ou cria tarefas.

## Dados do mapa

O título identifica o mapa da equipe. Os blocos de oportunidades salvam os filtros e consultam os resultados ao abrir. O mapa não tem vínculo com a ficha de um contato. Anonimizar um contato não apaga o mapa nem procura dados inseridos manualmente em títulos, notas ou planos. Evite copiar dados pessoais para esses campos de texto compartilhados.

## Como reproduzir a revisão de um mapa

1. Crie um espaço, dê um nome, salve e reabra. Abra o assistente e peça “No mapa, crie dois tópicos simples chamados Captação e Proposta. Ligue Captação a Proposta. Não crie outros tópicos.”
2. Confira a [proposta na janela flutuante](../../evidence/studio-visual/proposta.png). Aplique ao rascunho, desfaça pelo chat e refaça pelo editor. O mapa no banco só deve mudar ao salvar.
3. Arraste Captação, [salve o mapa](../../evidence/studio-visual/salvo.png) e abra uma segunda aba. Confira a [posição, a ligação e a conversa recuperadas](../../evidence/studio-visual/reaberto.png).
4. Altere o nome e salve na segunda aba. Tente salvar um nome diferente na primeira. A versão antiga deve receber 409 e [preservar a edição local](../../evidence/studio-visual/conflito.png). Ao reabrir, confira o nome salvo pela segunda aba.
5. Em 375 px, confira o [mapa com o zoom abaixo do chat](../../evidence/studio-visual/celular.png) e abra a [janela flutuante por toque](../../evidence/studio-visual/janela.png).
6. Abra a biblioteca de blocos em [1280 px](../../evidence/studio-visual/biblioteca-1280.png) e [375 px](../../evidence/studio-visual/biblioteca-375.png). Confira as quatro opções disponíveis — Indicador CRM, Oportunidades, Meta Ads e Plano de ação. Google Ads fica fora da lista até a leitura de campanhas estar disponível. Mapas antigos preservam esse bloco.

## Alcance da prova

As duas capturas da biblioteca mostram o componente isolado no navegador com respostas controladas. As demais capturas registram o editor em um CRM local autenticado, com dados fictícios. O mesmo pedido pela tela e pela rota de edição gerou dois tópicos e uma ligação de Captação a Proposta. O teste conferiu no banco a mudança de posição de (300, 200) para (345, 294), a conversa privada e a exclusão do mapa com seu histórico.

A prova usou um provedor real e tabelas isoladas no banco de teste. Ela não exercitou uma atualização completa de uma instalação antiga. A migração e a compatibilidade do instalador têm verificações próprias.
