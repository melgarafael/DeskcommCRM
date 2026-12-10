---
impacto: nada_mudou
secao: corrigido
titulo: Importar um fluxo de follow-up não guarda mais o funil de outra conta no gatilho «Lead criado»
---
O gatilho «Lead criado» filtra por funil (#4587) e esse filtro guarda o UUID do funil. Ao importar um `.fluxo.json` de outra conta, o id vinha no arquivo, a importação dizia «nenhuma pendência» e o rascunho ficava com o funil da conta de ORIGEM: publicado, o fluxo não casava card nenhum da conta de destino e não avisava ninguém. Agora cada id do gatilho é conferido contra os funis da conta que importa — o funil da própria conta passa intacto, com a etiqueta e a política de resposta — e um funil que não existe aqui volta o gatilho para Manual, com pendência que bloqueia e manda escolher o gatilho antes de publicar. O arquivo v1 não traz o nome do funil, então não há remapeamento automático: casar por nome fica para um formato versionado. Fluxos já importados não são alterados; para corrigi-los, reabra o gatilho no editor. Crédito: @webtecnica, sobre o relato de @samirhvbr no #5790.
