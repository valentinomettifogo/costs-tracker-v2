# Uso da Claude (MCP)

L'app espone un server MCP su `https://budget.valentinomettifogo.com/mcp`.
Lo usano Claude Code e Claude su web, desktop e telefono. Non serve installare niente.

Claude lavora con un utente suo, invitato negli spazi come ogni altro membro. Vede solo gli spazi in cui è stato invitato.

**ATTENZIONE**: non scrivere la chiave in chat, nell'URL o nella repo. Chi ha la chiave legge tutti i movimenti di quegli spazi.

## Cosa può fare

| Strumento | Cosa fa |
|-----------|---------|
| `list_spaces` | elenca gli spazi di Claude |
| `get_space` | dà categorie, membri e obiettivi di uno spazio |
| `list_movements` | elenca i movimenti con filtri, numero e totale |
| `get_statistics` | dà i totali per tipo, categoria e mese |
| `add_movement` | aggiunge un movimento, anche ricorrente, e avvisa gli altri membri |
| `update_movement`, `delete_movement` | modificano ed eliminano solo i movimenti creati da Claude |

Claude non gestisce spazi, membri e categorie.

## Attivare il server

1. In Supabase apri **Authentication → Users → Add user → Create new user**.
2. Scrivi email e password dell'utente Claude, attiva **Auto Confirm User** e conferma.
3. Nello **SQL Editor** esegui questa query, con l'email giusta:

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

4. Genera la chiave con `openssl rand -hex 32`.
5. In Vercel aggiungi `MCP_KEY`, `MCP_EMAIL` e `MCP_PASSWORD` alle variabili d'ambiente di produzione.
6. Fai un nuovo deploy. Senza `MCP_KEY` l'indirizzo `/mcp` risponde 404.
7. Nell'app crea il link d'invito dello spazio. Aprilo in una finestra anonima e accedi con l'utente Claude.

## Collegare Claude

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

- **A uno spazio**: rimuovi l'utente Claude dai membri dello spazio.
- **A tutto**: cambia o elimina `MCP_KEY` in Vercel e fai un nuovo deploy.

## Come è fatto

- `src/routes/mcp/+server.ts` controlla la chiave.
- `src/lib/server/mcp/protocol.ts` gestisce i messaggi MCP.
- `src/lib/server/mcp/session.ts` fa il login dell'utente Claude e tiene la sessione in memoria.
- `src/lib/server/mcp/tools.ts` contiene gli strumenti.
- `src/lib/server/movementService.ts` scrive i movimenti, con le stesse regole del sito.

Le letture usano la sessione di Claude, quindi valgono le policy RLS. Le scritture usano il service role: è `movementService.ts` a controllare che l'utente sia membro dello spazio.
