# AI by Elo — streaming premium / prototype sécurisé
**État : code de préproduction, testé avec doubles locaux. Aucun compte marchand, paiement réel, webhook distant, stockage distant ni accès public de production n'a été activé.**

## Architecture de départ
- Vitrine existante : aibyelo.fr sur GitHub Pages, inchangée pendant les tests.
- Espace de vente : dossier `watch/`, à déployer sur un hébergement commercial compatible, par exemple Cloudflare Pages Free avec son URL de test. Aucun changement DNS nécessaire pour la recette. Le site vitrine pointera vers cet espace après validation.
- Supabase Free (projet dédié, base PostgreSQL, Auth OTP, bucket **privé**, Edge Function).
- Stripe Checkout en sandbox, carte et moyens compatibles activés dans le compte Stripe. PayPal et Revolut ne sont pas activés par ce code. Ajouter leurs adaptateurs uniquement après validation des comptes marchands, des minimums, et des frais réels.
- Une seule devise au départ : EUR. Montant calculé sur le serveur en centimes, 50 pour un épisode. Packs 5 et 10 à créer quand les vidéos correspondantes sont réellement disponibles, avec la liste exacte des épisodes.
- L'épisode 1 est déjà accessible publiquement : suggestion **à valider avec Élodie** de le garder comme épisode découverte. Les prochains masters sont uploadés uniquement dans le bucket privé. Ne pas publier les vidéos à vendre dans GitHub ni sur un autre hébergement public. Les anciennes copies accessibles ne peuvent pas être rendues privées rétroactivement.

## Sécurité
La fonction n'accorde pas d'accès sur une simple redirection de paiement. Elle vérifie l'utilisateur auprès de Supabase Auth et son achat en base, et renouvelle une URL signée de 5 minutes uniquement pour cet utilisateur. La base ne permet pas aux navigateurs de lire les clés médias ni d'écrire les commandes. Stripe envoie un événement signé, vérifié sur le corps brut avec une fenêtre temporelle de 5 minutes ; montant, devise, identifiant de commande, session et mode sont vérifiés. Traitement SQL transactionnel et événement unique. Un paiement asynchrone non payé ne donne aucun droit. Tout remboursement ou litige révoque le droit de cette commande (politique de prototype à confirmer ; un autre achat valide peut accorder le droit). Une URL déjà signée reste utilisable jusqu'à expiration ; aucun système web ne peut empêcher complètement une capture d'écran ou un enregistrement.

## Mise en service test (sans débit)
1. Connecter **Supabase** et **Stripe** à l'assistant, sélectionner des comptes existants. Ne créer aucun projet payant et ne souscrire aucun abonnement sans accord. Les quotas Free et les conditions d'usage doivent être vérifiés sur le compte. Supabase : 1 Go de stockage annoncé sur le plan Free; contrôler le trafic sortant et les limites d'auth.
2. Dans un projet de test Supabase dédié, appliquer `supabase/migrations/202612270001_commerce.sql` une fois. Confirmer que les 5 tables ont RLS activé et que le bucket premium-films est privé. Confirmer qu'aucune politique d'accès trop large existante ne s'applique à ce bucket.
3. Déployer `supabase/functions/commerce/index.ts` ET `core.mjs` en une fonction nommée commerce avec `verify_jwt=false` (auth vérifiée explicitement par le gestionnaire ; webhook authentifié via signature). La clé de service Supabase et STRIPE_SECRET_KEY/STRIPE_WEBHOOK_SECRET sont uniquement des secrets serveur. Utiliser exclusivement la clé **sk_test_** via une intégration sécurisée ou le tableau de bord de secrets; NE PAS l'envoyer à Gemini, ChatGPT, GitHub ou dans un document.
4. Créer/déployer les fichiers du dossier `watch/` sur Cloudflare Pages (ou autre hébergeur approuvé) sans modifier DNS. Renseigner dans `watch/config.js` la vraie URL Supabase et une clé **publishable** publique. Aucune clé privée. Définir WATCH_URL sur l'URL exacte HTTPS de cette préproduction et PAYMENT_MODE=test. Ne pas définir LIVE_SALES_ENABLED. Vérifier les URL et les politiques CORS.
5. Dans Supabase Auth, en test, configurer le template Magic Link en code OTP : afficher uniquement {{ .Token }} (pas de lien), et autoriser l'adresse e-mail de test de l'équipe. Pour du public, configurer un SMTP de production autorisé ou une authentification OAuth avant lancement : le SMTP Supabase par défaut ne permet pas d'envoyer à tous les clients.
6. Dans le tableau de bord Stripe **test**, créer un endpoint HTTPS `https://<project-ref>.supabase.co/functions/v1/commerce/webhook` avec les événements `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded`, `charge.dispute.created`. Placer le secret whsec_ dans les secrets de la fonction (pas dans Git). Tester la configuration du webhook, vérifier que la fonction indique checkout_ready=true. Ne jamais copier le secret dans un chat.
7. Uploader une vidéo de test appartenant au projet dans premium-films (p.ex. `sandbox/demo.mp4`). Déclarer **un produit de recette distinct**, jamais activer un produit réel non livré :
```sql
insert into public.episodes (id,title_fr,title_en,duration_seconds,private_key,published,sort_order)
values ('sandbox-demo','Test · épisode privé','Test · private episode', 5,'sandbox/demo.mp4',true,99);
insert into public.products(id,title_fr,title_en,price_cents,episode_ids,active)
values('sandbox-50','Test 0,50 €','Test €0.50',50,array['sandbox-demo'],true);
```
Adapter la durée au fichier utilisé. **Ne pas activer** le produit la-gouvernante-e02 avant son master validé et réellement uploadé, et laisser les packs inactifs jusqu'aux épisodes correspondants. Dans la DB, la création de commande échoue si un média manque au bucket.
8. Recette réelle avec une carte de test Stripe fournie par Stripe : connexion OTP, achat de test, vérification du webhook, lecture, rechargement, autre compte sans droit, CB refusée, annulation, remboursement et réouverture, doublon, vérification que le bucket n'est pas public. Tester notamment la migration SQL, les politiques RLS et la transaction dans une vraie base. Les 10 tests locaux du cœur HTTP ne remplacent pas cette recette.
9. Avant production : vérification pays légal/entreprise, devise de règlement, minimum de Stripe, TVA, prix TTC, mentions, CGV/consentement d'exécution du contenu numérique, confidentialité, SMTP, remboursement, quotas et sauvegarde. La recette test est indépendante du mode réel par `live_mode`. Créer un projet de production distinct de préférence. Retirer la recette sandbox et les médias de test. N'autoriser PAYMENT_MODE=live + LIVE_SALES_ENABLED=YES qu'après consentement explicite et tests, avec secrets live, politique fiscale et support activés. Retirer les entêtes noindex/nofollow seulement au lancement public. Prévoir dans Checkout la configuration fiscale appropriée ; ne pas activer de taxe automatiquement tant que le traitement légal/TTC n'est pas clarifié. Une fois public, intégrer un lien "Regarder les séries" en FR/EN dans Studio. Aucun changement du site vitrine avant cette étape.

## Tests locaux
Depuis la racine du repo : `node --test paywall/tests/commerce.test.mjs`. Les doubles testent le contrôle HTTP, signature, expiration, montant serveur, environnement, droits, refus et logique de remboursement simulée. Ils ne prouvent pas le succès d'un paiement chez Stripe ni d'une migration PostgreSQL distante.

## Vérification indépendante
- https://supabase.com/docs/guides/functions/examples/stripe-webhooks
- https://supabase.com/docs/guides/storage/buckets/fundamentals
- https://supabase.com/docs/guides/auth/auth-smtp
- https://docs.stripe.com/checkout/fulfillment
- https://docs.stripe.com/api/checkout/sessions/create
- https://docs.stripe.com/currencies
- https://developers.cloudflare.com/pages/functions/pricing/
- https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits
