---
impacto: capacidade_nova
secao: adicionado
titulo: O agente pode ser obrigado a consultar a base antes de responder
---

Até aqui quem decidia chamar a busca da base de conhecimento era o modelo, a cada mensagem: com material marcado e a tela dizendo que ele consultava, o agente podia responder de memória sobre preço, prazo e política que estavam escritos no acervo. A tela do agente ganhou a opção «Consultar a base sempre antes de responder». Ligada, o sistema consulta a base com a última mensagem do cliente ANTES de chamar o modelo, em todo turno, e leva os trechos encontrados para o prompt — a resposta passa a sair do material, e as citações chegam à conversa como chegariam de uma busca feita pelo próprio modelo. Sem trecho encontrado, ou com a busca fora do ar, o agente é instruído a dizer que vai confirmar em vez de completar de memória. A opção nasce desligada e é por agente: custa uma busca por mensagem. A ferramenta de busca continua disponível para o modelo refinar a consulta, e no modo de leitura direta a opção fica indisponível, porque ali o índice dos materiais já entra em toda mensagem.

Contribuição de @webtecnica (#4358).
