---
impacto: capacidade_nova
secao: adicionado
titulo: A planilha de contatos sobe direto na tela Nova campanha e vira a lista da campanha
---

Quem dispara para uma lista de fora não precisa mais passar por Contatos › Importar CSV antes de montar a campanha. Na tela Nova campanha, dentro de Público, o botão **Carregar planilha CSV** abre a mesma importação de Contatos e, ao terminar, o campo "Com alguma destas etiquetas" já vem preenchido com a etiqueta da leva — a campanha nasce com aquela lista.

Os contatos entram pelas mesmas garantias de sempre: a rota de importação é a mesma, com o mesmo parser (delimitador detectado entre vírgula, ponto-e-vírgula e tabulação), o mesmo dedupe por telefone, e-mail e CPF, o telefone normalizado e a coluna `tags` lida com separador `;` ou `|`. XLSX continua recusado com a instrução de exportar como CSV. O que a tela acrescenta é a etiqueta única da leva, no formato `planilha-AAAAMMDD-xxxxxx`, gravada em cada contato importado pelo próprio servidor e visível na ficha — quem quiser reusar a lista amanhã filtra pela mesma etiqueta em Contatos.

A tela mostra quantos contatos da planilha entraram nesta lista e, quando houver, quantos já existiam no CRM antes da importação. Esses já existentes são pulados pelo dedupe, como em qualquer importação, e por isso não entram na lista por esta planilha: o número aparece na tela para o operador não confundir as linhas do arquivo com o público da campanha. O arquivo pode ser enviado em lotes automáticos de 500 linhas, como na importação de Contatos. Configuração necessária: nenhuma.
