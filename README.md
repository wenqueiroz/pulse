# Pulse

App pessoal de treino, instalável no celular (PWA).

- `index.html`: o app inteiro. O mesmo arquivo roda no Claude (com inteligência) e no site.
- `cloud.js`: login, dados, fotos e vídeos no Supabase, com fila para quando estiver sem internet.
- `sw.js`: funciona offline e avisa quando há versão nova.
- `supabase/setup.sql`: tabela, regras de acesso e pasta de mídia. Rodar uma vez no Supabase.
- `_blob/`: fotos de capa dos treinos.

A chave do Supabase em `cloud.js` é a publishable, feita para ficar no app. A segurança vem das regras em `setup.sql`.
