# Uso da un assistente AI (MCP)

L'app espone un server MCP su `https://budget.valentinomettifogo.com/mcp`.
Lo può usare ogni assistente che si collega a un server MCP remoto con una chiave, per esempio Claude. Con Gemini non è ancora stato provato.

Ogni utente crea le sue chiavi nella pagina **Account**, e per ogni chiave sceglie gli spazi.
Una chiave vede solo i suoi spazi. Può associare uno spazio solo il proprietario, perché l'assistente legge e modifica i movimenti di tutti i membri.

Tutte le chiavi lavorano con lo stesso utente, "AI assistant". L'app lo crea da sola con la prima chiave, lo aggiunge ai membri quando associ uno spazio, e lo toglie quando nessuna chiave usa più quello spazio.

**ATTENZIONE**: non scrivere la chiave in chat, nell'URL o nella repo. Chi ha la chiave legge, modifica ed elimina tutti i movimenti dei suoi spazi.

## Cosa può fare

| Strumento | Cosa fa |
|-----------|---------|
| `list_spaces` | elenca gli spazi della chiave |
| `get_space` | dà categorie, membri e obiettivi di uno spazio |
| `list_movements` | elenca i movimenti con filtri, numero e totale |
| `get_statistics` | dà i totali per tipo, categoria e mese |
| `add_movement` | aggiunge un movimento, anche ricorrente, e avvisa gli altri membri |
| `update_movement`, `delete_movement` | modificano ed eliminano qualsiasi movimento dello spazio, come può fare ogni membro dal sito |

L'assistente non gestisce spazi, membri e categorie.

I movimenti che aggiunge ricevono in automatico il tag `ai`, così li trovi con il filtro per tag. Se modifica un movimento inserito da una persona, il tag non viene aggiunto.

## Attivare le chiavi

Si fa una volta sola: nello **SQL Editor** di Supabase esegui `docs/query-chiavi-ai.sql`.
Non servono variabili d'ambiente né un nuovo deploy. Prima della query la sezione **AI keys** non compare.

## Creare una chiave e collegare l'assistente

1. Nell'app apri **Account** e vai a **AI keys**.
2. Scrivi un nome che dica quale assistente è, scegli gli spazi e premi **Create key**.
3. Copia la chiave: si vede una volta sola.

**Claude su web, desktop e telefono**, da [claude.ai/customize/connectors](https://claude.ai/customize/connectors):

1. Scegli **+ Add** e poi **Add custom connector**.
2. Scrivi l'indirizzo del server e premi **Continue**.
3. In **Sign-in method** scegli **API key** e incolla la chiave.
4. In **Send as** scegli **Authorization: Bearer** e premi **Add**.

**Claude Code** (la chiave resta nel file di configurazione del computer):

```sh
claude mcp add costs-tracker --scope user --transport http https://budget.valentinomettifogo.com/mcp --header "Authorization: Bearer LA_CHIAVE"
```

**Altri assistenti**: aggiungi un server MCP di tipo HTTP con lo stesso indirizzo e l'intestazione `Authorization: Bearer LA_CHIAVE`.

## Togliere l'accesso

- **A una chiave**: premi **Revoke** nella pagina Account. I movimenti che ha creato restano.
- **A uno spazio**: toglilo dalla chiave, oppure rimuovi "AI assistant" dai membri dello spazio. Nel secondo caso lo spazio si scollega da tutte le chiavi.

Se uno spazio passa a un altro proprietario, le chiavi del proprietario precedente non lo vedono più.

## Come è fatto

- `src/routes/mcp/+server.ts` riceve le richieste.
- `src/lib/server/mcp/keys.ts` controlla e gestisce le chiavi. Nel database c'è solo la loro impronta SHA-256.
- `src/lib/server/mcp/protocol.ts` gestisce i messaggi MCP.
- `src/lib/server/mcp/session.ts` crea l'utente "AI assistant" e lo fa accedere. L'utente non ha password: il service role chiede a Supabase un codice monouso e lo usa subito, senza inviare email.
- `src/lib/server/mcp/tools.ts` contiene gli strumenti.
- `src/lib/server/movementService.ts` scrive i movimenti, con le stesse regole del sito.

Le letture usano la sessione di "AI assistant", quindi valgono le policy RLS. In più `tools.ts` le limita agli spazi della chiave. Le scritture usano il service role: è `movementService.ts` a controllare che l'utente sia membro dello spazio.
