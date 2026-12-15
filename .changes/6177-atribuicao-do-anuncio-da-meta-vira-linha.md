---
impacto: nada_mudou
secao: corrigido
titulo: A atribuição do anúncio da Meta vira linha consultável
---

O recibo de "este negócio nasceu deste clique do anúncio" vivia SÓ no jsonb
`source_metadata` do lead — dado que se consulta por chave, na forma errada.

Agora a prova mora em linha (`meta_ad_attributions`), gravada em dupla pela
mesma RPC que escreve o jsonb (compatibilidade) e lida tabela-primeira com
caida no jsonb legado. Quem opera não vê nada diferente: o despacho segue o
mesmo, só lê de onde a prova agora mora.
