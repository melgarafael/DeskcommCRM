---
impacto: nada_mudou
secao: corrigido
titulo: Seletor de responsável e métricas por atendente deixam de pedir nome e e-mail ao Auth pessoa a pessoa
---

O seletor de responsável (funil e Inbox) e as métricas por atendente ainda resolviam o nome — e, nas métricas, o e-mail — com uma chamada HTTP ao endpoint admin do GoTrue **por pessoa**. A rota já sabia quem é da equipe numa consulta a `user_organizations`; o resto era uma ida de rede por membro só para ler um `full_name` (e um e-mail) que o banco já tem. Com 50 pessoas na equipe, abrir o seletor custava 50 chamadas; a fatia 3 da #4326 já tinha criado `fn_nomes_dos_membros(p_org, p_ids)` para os demais leitores.

Agora as duas rotas usam a mesma função numa consulta só: **50 → 0 chamadas HTTP**, uma RPC por requisição. Quem tem (ou teve) vínculo com a organização ganha nome/e-mail; quem não tem continua sem — a regra é a da função, não a do cliente. Sem service role, a degradação declarada (nome e e-mail nulos) continua igual. Nada muda na resposta das rotas e nenhuma ação é necessária para atualizar.

Contribuição de @webtecnica, a partir da issue #4326.
