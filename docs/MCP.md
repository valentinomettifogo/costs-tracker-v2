# Uso da Claude (MCP)

L'app espone un server MCP su `https://budget.valentinomettifogo.com/mcp`.
Lo usano Claude Code e Claude su web, desktop e telefono. Non serve installare niente.

Ogni utente crea le sue chiavi nella pagina **Account**, e per ogni chiave sceglie gli spazi.
Una chiave vede solo i suoi spazi. Può associare uno spazio solo il proprietario, perché Claude legge i movimenti di tutti i membri.

Tutte le chiavi lavorano con lo stesso utente, "Claude". L'app lo aggiunge ai membri dello spazio quando associ la prima chiave, e lo toglie quando togli l'ultima.

**ATTENZIONE**: non scrivere la chiave in chat, nell'URL o nella repo. Chi ha la chiave legge tutti i movimenti dei suoi spazi.

## Cosa può fare

| Strumento | Cosa fa |
|-----------|---------|
| `list_spaces` | elenca gli spazi della chiave |
| `get_space` | dà categorie, membri e obiettivi di uno spazio |
| `list_movements` | elenca i movimenti con filtri, numero e totale |
| `get_statistics` | dà i totali per tipo, categoria e mese |
| `add_movement` | aggiunge un movimento, anche ricorrente, e avvisa gli altri membri |
| `update_movement`, `delete_movement` | modificano ed eliminano solo i movimenti creati con la stessa chiave |

Claude non gestisce spazi, membri e categorie.

## Attivare il server

Si fa una volta sola.

1. Nello **SQL Editor** di Supabase esegui `docs/query-chiavi-claude.sql`.
2. Apri **Authentication → Users → Add user → Create new user**.
3. Scrivi email e password dell'utente Claude, attiva **Auto Confirm User** e conferma.
4. Nello **SQL Editor** esegui questa query, con l'email giusta:

   ```sql
   WITH claude AS (
       UPDATE auth.users
       SET raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || '{"full_name": "Claude"}'
       WHERE email = 'EMAIL_DI_CLAUDE'
       RETURNING id
   )
   INSERT INTO user_roles (user_id, role)
   SELECT id, 'user' FROM claude
   ON CONFLICT (user_id) DO NOTHING;
   ```

5. In Vercel aggiungi `MCP_EMAIL` e `MCP_PASSWORD` alle variabili d'ambiente di produzione.
6. Fai un nuovo deploy. Senza queste variabili `/mcp` risponde 404 e la sezione delle chiavi non compare.

## Creare una chiave e collegare Claude

1. Nell'app apri **Account** e vai a **Claude keys**.
2. Scrivi un nome, scegli gli spazi e premi **Create key**.
3. Copia la chiave: si vede una volta sola.

**Web, desktop e telefono**, da [claude.ai/customize/connectors](https://claude.ai/customize/connectors):

1. Scegli **+ Add** e poi **Add custom connector**.
2. Scrivi l'indirizzo del server e premi **Continue**.
3. In **Sign-in method** scegli **API key** e incolla la chiave.
4. In **Send as** scegli **Authorization: Bearer** e premi **Add**.

**Claude Code** (la chiave resta nel file di configurazione del computer):

```sh
claude mcp add costs-tracker --scope user --transport http https://budget.valentinomettifogo.com/mcp --header "Authorization: Bearer LA_CHIAVE"
```

## Togliere l'accesso

- **A una chiave**: premi **Revoke** nella pagina Account. I movimenti che ha creato restano.
- **A uno spazio**: toglilo dalla chiave, oppure rimuovi Claude dai membri dello spazio. Nel secondo caso lo spazio si scollega da tutte le chiavi.
- **A tutti**: elimina `MCP_EMAIL` in Vercel e fai un nuovo deploy.

Se uno spazio passa a un altro proprietario, le chiavi del proprietario precedente non lo vedono più.

## Come è fatto

- `src/routes/mcp/+server.ts` riceve le richieste.
- `src/lib/server/mcp/keys.ts` controlla e gestisce le chiavi. Nel database c'è solo la loro impronta SHA-256.
- `src/lib/server/mcp/protocol.ts` gestisce i messaggi MCP.
- `src/lib/server/mcp/session.ts` fa il login dell'utente Claude e tiene la sessione in memoria.
- `src/lib/server/mcp/tools.ts` contiene gli strumenti.
- `src/lib/server/movementService.ts` scrive i movimenti, con le stesse regole del sito.

Le letture usano la sessione di Claude, quindi valgono le policy RLS. In più `tools.ts` le limita agli spazi della chiave. Le scritture usano il service role: è `movementService.ts` a controllare che l'utente sia membro dello spazio.
