# Modo TV do Desempenho (#6548)

Prova de tela do #6548 (Refs #6429), levado à `main` pelo #7018.

- **De onde vieram:** geradas pelo CI, em `tests/e2e/paineis-de-origem-e-vendas.spec.ts`,
  [run 51572949575](https://github.com/melgarafael/DeskcommCRM/actions/runs/51572949575), parte 8,
  em 24/12/2026. Nenhuma foi editada.
- **Dados:** uma organização só do teste, com duas lojas, dois vendedores e três vendas no dia.

| Captura | Quem está logado | O que mostra |
|---|---|---|
| [desempenho-1280-pt.png](desempenho-1280-pt.png) | Gerente, computador (1280×800) | O link "Abrir modo TV" no cabeçalho do Desempenho. Os painéis ainda carregavam |
| [modo-tv-1280-pt.png](modo-tv-1280-pt.png) | Gerente, computador (1280×800) | O modo TV inteiro, com o aviso de que a conta não é «Somente leitura» |
| [modo-tv-1920-pt.png](modo-tv-1920-pt.png) | «Somente leitura», TV (1920×1080) | O uso previsto: sem o aviso, com os números da organização |
| [modo-tv-1920-pt-venda-nova.png](modo-tv-1920-pt-venda-nova.png) | A mesma TV, sem ninguém tocar | Uma venda nova entrou sozinha: a Loja Centro foi de 40% para 60%, e as vendas de hoje, de 3 para 4 |
| [modo-tv-1920-es.png](modo-tv-1920-es.png) | «Somente leitura», TV, em espanhol | Os mesmos blocos em espanhol |

O teste também confere que os números das lojas são os da rota do painel «Meta do mês», que a tela
não tem botão nem campo na conta «Somente leitura» e que "Sair do modo TV" volta ao Desempenho.

## O que estas capturas não provam

- Uma TV de verdade, vista de longe. Em 1920×1080 a letra tem o mesmo tamanho do computador, e o
  terço de baixo da tela fica vazio com duas lojas.
- Inglês: os textos novos ainda não têm tradução.
- «Passados pela IA», «Visitas» e «Propostas» com número: no teste, os três são zero.

No ranking, quem tem uma venda aparece com "1 vendas".
