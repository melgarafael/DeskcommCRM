---
impacto: capacidade_nova
secao: adicionado
titulo: Funil › cada campo do card pode ser preenchido pela IA a partir da conversa
---

O funil ganhou, por campo do negócio, a caixa "A IA preenche este campo" ao lado de "A IA pode ler". Marcada, ela declara o campo alvo para o assistente: o `system` recebe o gatilho e a orientação do funil, e a descrição de `crm_update_lead` lista a chave, o tipo, as opções e o valor atual — inclusive quando o campo está vazio. Desmarcada (o padrão), o turno fica igual ao de antes.

A caixa **não acrescenta ferramenta de escrita ao agente**: a descrição e o bloco só são enriquecidos quando a versão publicada do agente já traz `crm_update_lead`, e a tela avisa isso. Desmarcar "A IA pode ler" apaga também `ia_preenche` e a orientação, porque a leitura é pré-requisito da escrita. O bloco do `system` lê o `custom_fields` do negócio aberto do contato para não afirmar "vazio" no que a equipe já preencheu. Contribuição de @webtecnica, a partir da issue #5317.
