---
impacto: nada_mudou
secao: corrigido
titulo: A IA que consulta horários livres recebe o dia com a data completa, com qualquer modelo
---

Pedido aberto do tipo "quais datas livres você tem?" com modelo GPT voltava sem
data: a ferramenta de horários livres entregava o instante em UTC e o rótulo de
fala ("quinta-feira 04/09 às 14:00"), que **não tem ano** porque se repete uma
vez por horário. O modelo devolvia à pessoa um dia solto, e numa janela de dois
meses "04/09" pode ser deste ano ou do próximo.

Agora **cada horário traz `dia` em AAAA-MM-DD**, no fuso da agenda — a mesma
régua do rótulo e do filtro por dia. É a data pronta para falar e também o
formato que a própria ferramenta aceita na entrada, então o modelo copia daqui
quando precisa consultar de novo. A ferramenta que consulta e marca na mesma
chamada devolve o mesmo campo para o horário marcado.

O mesmo modelo mandava `null` no campo opcional que não usava, e a validação
recusava a chamada inteira antes da consulta — o turno ficava sem resposta e o
agente repetia a chamada até desistir. `dia` e `dias_a_frente` agora aceitam
ausência também nessa forma, e a descrição ensina a OMITIR o `dia` no pedido
aberto em vez de repetir a data de hoje.

Nada muda para quem não usa modelo GPT: a resposta válida é a mesma, só com um
campo a mais. Sem migration.
