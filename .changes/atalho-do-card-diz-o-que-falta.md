---
impacto: nada_mudou
secao: corrigido
titulo: O atalho do card sem o dado aparece desabilitado e diz qual campo falta
---

O atalho do card (issue #3487) só aparecia quando todos os marcadores do modelo
de link tinham valor no negócio ou no contato. Faltando um — o `{{erp_id}}` de um
cliente cadastrado pela metade, o telefone ainda não preenchido — o botão
simplesmente não existia na lateral do negócio, e quem atende concluía que o
atalho nunca tinha sido configurado. A issue pede o contrário: o botão fica,
desabilitado, dizendo o que falta.

Agora cada atalho configurado aparece na faixa. O que resolve todos os marcadores
continua abrindo — `https` em aba nova com `noopener noreferrer`, `tel:` direto no
softphone. O que não resolve fica como botão desabilitado, com o motivo ao lado
do rótulo: "Falta o campo erp_id" quando é dado do cliente, ou "O endereço deste
atalho não é aceito" quando o modelo é recusado pela allowlist de esquema ou o
domínio do endereço não tem ponto — casos que nenhum campo preenchido resolve.
Quando o dado está cadastrado mas não serve, o botão diz isso, e não que o campo
falta: "O telefone cadastrado tem menos de 8 dígitos." (no `tel:{{telefone}}` ou
no `https://wa.me/{{telefone}}`) e "O e-mail cadastrado não é válido." (e-mail
sem `@`). O `tel:` com um campo próprio que, preenchido, fica curto diz "O número
fica com menos de 8 dígitos.". Link quebrado continua não existindo: nenhum `<a href>`
nasce sem todos os marcadores resolvidos. Funil sem
atalho configurado continua sem faixa nenhuma. Contribuição de @webtecnica
(#3487).
