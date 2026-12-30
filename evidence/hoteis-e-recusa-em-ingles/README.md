# Lista de hotéis e recusa do motivo, com o painel em inglês

Capturas do e2e do PR #7232 (rodada 52274009068, parte 7), commit `e9148884d3`.
Quem as tira é `tests/e2e/hotelaria-reserva-chega-na-conversa.spec.ts`. São reproduzíveis.

## 1. Lista vazia (#6809)

![Lista de hotéis vazia, em inglês](01-lista-vazia.png)

«Hotels», «No hotels registered yet.» e «Register the first hotel to receive the reservations from its system.»

## 2. Lista com um hotel (#6809)

![Lista com um hotel, em inglês](02-lista-com-hotel.png)

«Failing for 1 attempts» aparece porque a spec manda, de propósito, uma entrega recusada.
«Conexão universal», na coluna Connection, continua em português: não é uma das sete frases do #6898.

## 3. Recusa do motivo com 1 letra (#6763)

![Recusa do motivo com 1 letra, em inglês](03-recusa-do-motivo.png)

«The reason needs at least 3 characters.», na ficha do negócio que a reserva criou.

## O que as capturas não mostram

A falha ao carregar a lista, o hotel desativado, «Never received», e a recusa em francês e espanhol.
