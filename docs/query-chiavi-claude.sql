-- ============================================================
-- Chiavi per usare l'app da Claude (server MCP, vedi docs/MCP.md)
-- Da eseguire UNA VOLTA nello SQL editor di Supabase, PRIMA del deploy.
-- ============================================================

-- Una riga per chiave. La chiave in chiaro non si salva: resta solo la sua impronta SHA-256.
CREATE TABLE costs_claude_keys (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES user_roles(user_id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_used_at TIMESTAMPTZ
);

CREATE INDEX costs_claude_keys_user_idx ON costs_claude_keys(user_id);

-- Gli spazi che ogni chiave può usare.
CREATE TABLE costs_claude_key_spaces (
    key_id UUID NOT NULL REFERENCES costs_claude_keys(id) ON DELETE CASCADE,
    space_id UUID NOT NULL REFERENCES costs_spaces(id) ON DELETE CASCADE,
    PRIMARY KEY (key_id, space_id)
);

CREATE INDEX costs_claude_key_spaces_space_idx ON costs_claude_key_spaces(space_id);

-- Nessuna policy: ci arriva solo il service role, lato server.
ALTER TABLE costs_claude_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE costs_claude_key_spaces ENABLE ROW LEVEL SECURITY;

-- La chiave che ha creato il movimento: solo lei può modificarlo o eliminarlo da Claude.
-- NULL per i movimenti del sito e per quelli di una chiave revocata.
ALTER TABLE costs_movements
    ADD COLUMN claude_key_id UUID REFERENCES costs_claude_keys(id) ON DELETE SET NULL;
