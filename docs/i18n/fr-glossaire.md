# Glossaire et règles de style du français

Ce fichier est la référence unique pour traduire le catalogue `lib/i18n/traducoes/fr.json`. La clé du catalogue est le texte de l'écran en portugais, et la valeur est sa traduction française. Chaque clé est fournie avec l'espagnol et l'anglais pour le contexte.

Le public visé est la francophonie entière (Afrique francophone, Europe, Canada) : le code est `fr`, sans région, pour la même raison que l'espagnol est `es` et non `es-ES`. On écrit un français neutre, sans régionalisme.

Processus :

1. `pnpm tsx scripts/i18n/lotes-para-traduzir.ts --idioma fr --tamanho 400 --saida <dossier>` découpe les textes manquants en lots `lote-NNN.json`.
2. Chaque lot est traduit, et le résultat est écrit dans le même dossier sous `lote-NNN.fr.json`. Le format est plat : `"clé": "traduction"`.
3. `pnpm tsx scripts/i18n/juntar-lotes.ts --idioma fr --entrada <dossier>` valide les lots et les fusionne dans le catalogue.

Les premiers lots suivent l'ordre des écrans du menu latéral (Boîte de réception, Kanban, Contacts, Tâches, Agenda…) : ce sont eux que mesure le niveau `telas_principais`, celui qui fait apparaître la langue dans le sélecteur.

## Règles impératives

Les enfreindre casse l'écran. L'outil de fusion et les tests refusent ces erreurs.

1. **La clé reste identique, octet pour octet.** Guillemets, espaces, ponctuation, majuscules et caractères spéciaux (`›`, `—`, `×`, `…`, `“ ”`) compris. « Corriger » une clé crée une nouvelle clé, et l'écran reste en portugais.
2. **Les variables restent identiques.** `{nome}` et `{{nome}}` restent tels quels : on ne passe pas d'accolades simples à doubles, et on ne traduit pas le nom à l'intérieur. Leur place dans la phrase peut changer, leur nombre non.
3. **Les espaces en début et en fin sont conservés.** Une clé comme `" (personalizada)"` est un morceau que l'écran colle derrière un autre mot. Si la clé commence ou finit par une espace, la traduction aussi.
4. **Aucune valeur vide.** S'il n'y a rien à traduire (symbole, nombre, nom de marque), la valeur reprend la clé.
5. **Balises HTML, Markdown, adresses web et e-mails** restent tels quels.

## Style

- **Vouvoiement** : « Choisissez un plan », « Vérifiez votre connexion ». Jamais de tutoiement.
- **Boutons à l'infinitif** : « Enregistrer », « Rechercher », « Supprimer », « Ajouter un contact ».
- **Court et simple.** C'est du texte d'écran : si le français peut le dire plus court que le portugais, on prend la version courte.
- **Majuscules comme en français**, pas comme en anglais : seule la première lettre d'un titre est en majuscule (« Base de connaissances », pas « Base De Connaissances »).
- **Typographie** : on garde les guillemets de la clé (`“ ”` restent `“ ”`, `"` reste `"`), pour ne pas changer le rendu. Pas d'espace insécable avant `:`, `?`, `!` : un retour à la ligne pourrait isoler le signe dans une colonne étroite.
- **Accord avec le nombre** : « 1 conversation », « 3 conversations ». Quand l'écran place un nombre devant un fragment (`incidentes`, `conexões`), on traduit le fragment au pluriel, comme le portugais.
- **Fragments de phrase** : certaines clés sont collées devant ou derrière un nombre ou un autre texte (« no máximo 1× a cada », « (publicada como v »). On garde le sens et la place des espaces, quitte à choisir une tournure plus neutre.
- **Champ de recherche** : commencer par « Rechercher » (« Rechercher : nom, téléphone, dernier message… »).
- **« IA » reste « IA »** en français : « Agent IA », « Utilisation de l'IA ».

## Termes fixés

| Portugais                       | Français                   | Remarque                                                               |
| ------------------------------- | -------------------------- | ---------------------------------------------------------------------- |
| Funil                           | Pipeline                   | Comme en anglais. Pas « entonnoir ».                                   |
| Etapa                           | Étape                      |                                                                        |
| Lead                            | Lead                       |                                                                        |
| Negócio                         | Affaire                    |                                                                        |
| Ganho / Perdido                 | Gagné / Perdu              |                                                                        |
| Contato                         | Contact                    |                                                                        |
| Conversa                        | Conversation               |                                                                        |
| Caixa de entrada                | Boîte de réception         |                                                                        |
| Etiqueta(s)                     | Étiquette(s)               |                                                                        |
| Responsável                     | Responsable                |                                                                        |
| Atendente                       | Agent                      | La personne qui répond aux clients.                                    |
| Agente de IA                    | Agent IA                   |                                                                        |
| Assumir (a conversa)            | Prendre en charge          |                                                                        |
| Transferir                      | Transférer                 |                                                                        |
| Encaminhar (mensagem)           | Transférer                 | Comme dans WhatsApp en français.                                       |
| Atendimento automático          | Mode automatique           | « Automático pausado » : « Automatique en pause ».                     |
| Devolver ao automático          | Remettre en automatique    | Le bouton, et toute phrase qui le cite.                                |
| Demanda                         | Cas                        | Comme l'anglais (« case »). Sauf « demanda alta » : « forte demande ». |
| Acervo                          | Bibliothèque               |                                                                        |
| Fluxo                           | Flux                       |                                                                        |
| Handoff                         | Transfert vers un humain   | Court : « Transfert ». Pas « passage de relais ».                      |
| Central (écran)                 | Centre de notifications    |                                                                        |
| Setor                           | Secteur                    |                                                                        |
| Credencial                      | Identifiant                | « IA › Credenciais » : « IA › Identifiants ».                          |
| Figurinha                       | Sticker                    |                                                                        |
| Janela de disparo / de resposta | Plage d'envoi / de réponse | « Janela de 24h » : « fenêtre de 24 h ».                               |
| Parear / Pareamento             | Associer / Association     | Comme WhatsApp : « Associer un appareil ».                             |
| Card                            | Carte                      |                                                                        |
| Carteira (de clientes)          | Portefeuille               |                                                                        |
| Fila                            | File d'attente             |                                                                        |
| Tarefa(s)                       | Tâche(s)                   |                                                                        |
| Atividade(s)                    | Activité(s)                |                                                                        |
| Conexão / Conexões              | Connexion / Connexions     |                                                                        |
| Roteador                        | Routeur                    |                                                                        |
| Follow-up                       | Relance                    |                                                                        |
| Cadência                        | Séquence                   |                                                                        |
| Disparo                         | Envoi                      | Envoi de masse : « envoi groupé ».                                     |
| Campanha                        | Campagne                   |                                                                        |
| Modelo de mensagem              | Modèle de message          |                                                                        |
| Respostas rápidas               | Réponses rapides           |                                                                        |
| Base de conhecimento            | Base de connaissances      |                                                                        |
| Desempenho                      | Performance                |                                                                        |
| Casos                           | Cas                        |                                                                        |
| Organização                     | Organisation               |                                                                        |
| Configurações                   | Paramètres                 |                                                                        |
| Painel                          | Tableau de bord            |                                                                        |
| Orçamento                       | Budget                     |                                                                        |
| Arquivar                        | Archiver                   |                                                                        |

## Noms qu'on ne traduit pas

WhatsApp, Instagram, Meta, API, CSV, PIX/Pix, Stripe, Asaas, OpenAI, Anthropic, Claude, Supabase, Google, Gmail, SMTP, JSON, PDF, URL, Webhook, WAHA, Jev, Radar, Kanban.

Les termes juridiques et fiscaux brésiliens restent tels quels, comme dans la version anglaise : **LGPD**, **CPF**, **CNPJ**, **boleto**. Ils désignent des obligations ou des documents brésiliens précis, et un équivalent français (RGPD, SIRET…) dirait autre chose.

Le nom du produit (la marque) ne se traduit pas.

## Formats de date

Les formats de date passent par la locale `fr` de date-fns. Les mots fixes du portugais (`'de'`, `'às'`) disparaissent. Les lettres d'un format (`d`, `M`, `y`, `E`, `H`, `m`) sont des codes de champ : un mot français ajouté au format doit être entre apostrophes (`'à'`), sinon date-fns le prend pour un code.

| Format portugais         | Format français    | Exemple            |
| ------------------------ | ------------------ | ------------------ |
| `d 'de' MMM`             | `d MMM`            | 19 oct.            |
| `d 'de' MMMM`            | `d MMMM`           | 19 octobre         |
| `d 'de' MMMM 'às' HH:mm` | `d MMMM 'à' HH:mm` | 19 octobre à 14:30 |
