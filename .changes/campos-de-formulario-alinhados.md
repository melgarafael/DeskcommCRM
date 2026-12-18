---
impacto: nada_mudou
secao: corrigido
titulo: Os campos de formulário ficam alinhados e checkbox e radio saem na cor da marca
---
Rótulos de alturas diferentes deixavam os campos de uma mesma fileira em alturas diferentes (na Prospecção, «Até quantas empresas» e «Teto da busca» começavam em linhas distintas), o botão ao lado de um campo com texto de ajuda ficava alinhado ao fim do bloco em vez de ao campo, e as caixas de marcar e de escolher saíam no azul do navegador, com o rótulo de várias linhas mal alinhado. Agora há peças compartilhadas em `components/ui` (`Field` e `FieldRow`, que dividem as linhas por subgrid; `InputAction`, que põe o botão na linha do campo; `CheckboxField` e `RadioField`, que centralizam a caixa na primeira linha do rótulo) e uma regra global que pinta `checkbox` e `radio` com o token da marca, no claro e no escuro. Foram migrados os pontos mais visíveis: Prospecção (chave da Apify, limites, opções e o seletor «Buscar no Google Maps | Usar minha planilha», que agora tem as duas opções do mesmo tamanho), login do ChatGPT em Chaves de acesso, roteadores, importações, contato do Amigo, período do Desempenho, planos, campanhas, editor de agentes, guardrails, agenda, funis e modelos de proposta. Nenhuma API, dado ou configuração muda.

Contribuição de @strnchn.
