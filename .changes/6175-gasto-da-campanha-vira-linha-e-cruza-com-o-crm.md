---
impacto: capacidade_nova
secao: adicionado
titulo: O gasto da campanha da Meta vira linha e cruza com o resultado do CRM
---

Até aqui o gasto da campanha de anúncio vivia SÓ no Gerenciador de Anúncios:
a tela lia o número ao vivo a cada abertura, e o número sumia quando a cota
acabava. Não era histórico, e nunca foi cruzado com o que o anúncio GEROU no
funil — CPL, CPQL, CPA e ROAS simplesmente não eram calculáveis.

Agora:

- Um cron diário fecha **ontem** e grava, por organização, o gasto e as
  métricas de cada campanha num livro novo do banco (`meta_campaign_metrics`).
  O gasto passa a morar aqui, ao lado dos leads que a campanha gerou — e a
  linha se renomeia, o dia não se perde com a cota.
- A tela de métrica cruza os dois: soma o gasto do período e divide pelo
  número de leads, leads qualificados, negócios ganhos e a receita que eles
  valeram. A campanha é lida do `source_metadata` do card do funil (o link
  que a captura do formulário já guardava), sem chamada nova à plataforma.
- Denominador zero mostra "—", nunca "∞"; e a soma só junta moeda na mesma
  moeda — o ROAS que misturaria gasto em uma moeda e receita em outra fica
  nulo em vez de inventar um câmbio que a plataforma não deu.

Operação: quem tem leitura de Meta conectada e anúncio rodando ganha a linha
de custo por resultado na tela; quem não anuncia, não vê nada novo.
