---
impacto: capacidade_nova
secao: adicionado
titulo: O português de Portugal passa a ser um idioma da interface, com as palavras de Portugal
---

Quem trabalha em Portugal podia escolher o euro e o fuso de Lisboa, mas a tela continuava dizendo «contato», «celular», «tela» e «salvar» — o `pt-PT` existia só como a língua de um destinatário e caía no português do Brasil. Agora «Português (PT)» aparece no seletor do topo (com o rótulo **PT-PT**, para não confundir com o «PT» do Brasil), no perfil e nas configurações da organização, e a data sai no formato de Portugal.

O catálogo do `pt-PT` é um dicionário de **diferenças**: só o que muda em relação ao `pt-BR` (`contacto`, `utilizador`, `ecrã`, `guardar`, `ficheiro`, `palavra-passe`, `equipa`, `telemóvel`, `registo`, `descarregar`) mais a forma de tratamento. Frase que ainda não tem versão europeia cai no português do Brasil, que se lê em Portugal — nunca na chave crua. É a primeira versão do catálogo: o vocabulário cresce tela a tela, sem migração e sem mexer em rota nenhuma.

O registro de idiomas ganhou o campo `varianteDe`: a régua de telas principais mede o idioma **de base** da variante, e não o arquivo de diferenças — que é o que permite manter uma variante regional sem cobrar tradução completa em toda frase nova. Variante de um idioma pela metade é recusada no gate.

O navegador que manda `pt-PT` passa a ser servido em `pt-PT`: o casamento pela tag inteira acontece antes da subtag primária. E o alarme de SLA de uma organização portuguesa, que hoje sai em português do Brasil, passa a sair do catálogo europeu («Aceda:»).

Contribuição de @webtecnica (#6188), a partir da issue #6017 de @julioptdev.
