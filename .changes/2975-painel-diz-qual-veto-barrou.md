---
impacto: nada_mudou
secao: corrigido
titulo: O painel da Inbox diz QUAL veto barrou a sugestão, e de que família ele é
---

No modo assistido, quando a prévia barrava a sugestão, o painel de revisão da conversa mostrava a mesma frase para todo mundo: "Confira a configuração do agente e tente gerar novamente." O rascunho guarda só o **código** do primeiro impedimento (`ai_reply_drafts.error_code`), e o mapa que traduz código em frase (`motivoDoVeto`) tinha crescido menos que o motor: a etiqueta de contato interno, a concessão sem lastro, a promessa de passagem sem passagem, a restrição comercial, a janela de envio do número, a repetição em massa, o conflito de anexos, as sete recusas de material da empresa, a mídia que não foi preparada e as capacidades que não carregaram chegavam à tela sem tradução — ou seja, o operador lia "confira a configuração do agente" para um caso que não tem o que configurar, como um contato interno da própria equipe.

Agora cada um desses códigos tem **família e frase próprias**, em português, espanhol e inglês. A família é o "tipo" que aparece em letra pequena acima da frase — Destinatário, Conteúdo da resposta, Janela e limites do número, Restrição comercial, Anexo da resposta, Capacidades do agente ou Geração da sugestão —, porque a primeira pergunta de quem atende é de que assunto é o veto; a frase diz o que aconteceu e o que fazer. A mensagem continua sem prompt, sem rascunho do modelo e sem conteúdo do contato: é o mesmo tipo de frase que a tela já usava, agora com o caso certo.

Os códigos que a prévia pode gravar passaram a ser uma **lista fechada** (`CODIGOS_DE_IMPEDIMENTO_DA_PREVIA`), com teste que cobra motivo, família e espanhol para cada um e que varre os `impediments.push` literais da prévia — um gate novo sem frase deixa o teste vermelho em vez de voltar ao genérico em silêncio. Código realmente desconhecido continua caindo na frase de sempre, que segue verdadeira.

Dois textos antigos do mapa (`atendimento_com_humano` e `registro_afirmado_sem_efeito`) nunca tinham entrado no dicionário: quem usa o produto em espanhol ou em inglês os lia em português. Entraram junto, e o teste agora cobra `es` de todo texto do mapa, não só da causa.

Crédito: @webtecnica.
