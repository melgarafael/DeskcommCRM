---
impacto: nada_mudou
secao: corrigido
titulo: A autorização para de consultar as agências do Supabase a cada requisição
---

Toda requisição autenticada (o documento, os prefetches do RSC e cada chamada da API) lia a tabela de agências do Supabase para responder quais agências a pessoa administra — mesmo quando a resposta não podia ser outra. O interruptor do módulo **Agências** passou a ser consultado DENTRO da mesma janela curta de cache da resposta: com o módulo desligado, a tabela de agências não é lida e o custo cai a duas consultas por sessão a cada 30 s (antes era uma leitura da tabela de agências por requisição); com o módulo ligado, a resposta "não administro agência nenhuma" também atravessa requisições. A lista de agências que a pessoa administra volta exatamente como antes quando existe — essa não é guardada, para que uma revogação valha na hora —, e uma falha de leitura não fica guardada como "nenhuma": a requisição seguinte já pergunta de novo. Numa sessão já aberta quando o módulo é ligado, a agência pode levar até 30 s para aparecer; uma sessão nova vê na hora. Nada a fazer na atualização. Crédito: @webtecnica.
