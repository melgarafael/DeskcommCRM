---
impacto: capacidade_nova
secao: adicionado
titulo: Cliente que já estava na base volta pelo site e a ficha registra o retorno sem trocar a origem
---

Desde a #5190, a dedução da origem pelo horário do clique só valia para contatos criados depois do clique: quem já estava na base (importado, cadastrado à mão, criado pela API) não tinha o `source` trocado para «site», mas também não deixava nenhum rastro de que voltou pelo site. Agora esse clique posterior ao contato é gravado à parte, em `source_metadata.retorno_pelo_site`, com o instante do clique, a marca `inferido_por: "horario"` e as UTMs em que todos os cliques candidatos concordam.

A origem do contato NÃO muda: `source` e `ad_platform` continuam exatamente como estavam, nada passa por `fn_estampar_atribuicao_de_anuncio`, e o retorno nunca vira conversão. Na ficha do contato, a linha «Origem» ganha, logo abaixo, «Voltou pelo site em … (provável)». O clique também não é reservado: ele segue órfão, e quem chegar depois com o código no texto ainda o reivindica. O primeiro retorno gravado é o que fica — um segundo clique não reescreve a data.

Continua valendo o de antes: a dedução só roda com a opção «Deduzir a origem do site pelo horário do clique» ligada na organização, e só na primeira mensagem de entrada do contato. Desligada, nada é consultado nem gravado.

Fora desta entrega, e registrado na issue #5555: o retorno não aparece no card do funil (só na ficha do contato) e não há filtro ou relatório de «voltou pelo site».
