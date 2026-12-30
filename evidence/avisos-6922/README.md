# Avisos do #6922 em provedores e campanhas

Prova de tela do #6922, que entrou na `main` sem ela. Levada pelo #6954.

- **De onde vieram:** geradas pelo CI no commit `103b8730ba`, run
  [51371419652](https://github.com/melgarafael/DeskcommCRM/actions/runs/51371419652): parte 3
  (`tests/e2e/prova-painel-provedores.spec.ts`) e parte 5
  (`tests/e2e/campanha-com-modelo-aprovado.spec.ts`). Nenhuma foi editada.

## Provedores de IA: o padrão sem leitura de áudio

O cartão "Modelo padrão" e o ponto de transcrição de áudio, em `/app/ai/providers`, com Anthropic no padrão.

1. [01-provedores-sem-chave-cartao.png](01-provedores-sem-chave-cartao.png): sem chave que ouça
   áudio, o cartão do padrão avisa que ele não tem leitura de áudio.
2. [02-provedores-sem-chave-ponto.png](02-provedores-sem-chave-ponto.png): o mesmo aviso no ponto
   de transcrição de áudio.
3. [03-provedores-com-chave-cartao.png](03-provedores-com-chave-cartao.png): com uma credencial
   OpenAI fictícia da organização, o padrão segue Anthropic e o cartão não avisa mais.
4. [04-provedores-com-chave-ponto.png](04-provedores-com-chave-ponto.png): o ponto diz que quem
   ouve é a chave OpenAI desta organização, sem aviso.

## Campanhas: etiqueta que não existe no público

A seção "Público" da campanha. Nas capturas 05 e 06 a barra do topo cobre o título "Público"; a
área do aviso está inteira.

5. [05-nova-campanha-etiqueta-inexistente.png](05-nova-campanha-etiqueta-inexistente.png): Nova
   campanha com etiqueta inexistente — o aviso aparece com o nome dela.
6. [06-nova-campanha-etiqueta-existente.png](06-nova-campanha-etiqueta-existente.png): Nova
   campanha com etiqueta que existe num contato — sem aviso.
7. [07-editar-campanha-etiqueta-existente.png](07-editar-campanha-etiqueta-existente.png): Editar
   campanha com a etiqueta salva, que existe — sem aviso.
8. [08-editar-campanha-etiqueta-inexistente.png](08-editar-campanha-etiqueta-inexistente.png):
   Editar campanha trocando para uma etiqueta inexistente — o aviso aparece com o nome.
