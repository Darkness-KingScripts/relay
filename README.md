# DarknessHub Relay v4

## Arquivos
- `server.js`: servidor mínimo com `/`, `/health` e `/script`.
- `package.json`: comando de inicialização para Railway.
- `.gitignore`: evita enviar segredos locais.
- `loader.lua`: modelo de loader para executar o script baixado.

## Railway
Crie um serviço Node.js e envie `server.js` e `package.json`. Configure estas variáveis em **Variables**:

- `GITHUB_TOKEN`: token fine-grained com acesso somente de leitura ao conteúdo do repositório privado.
- `GITHUB_OWNER`: dono/organização do repositório.
- `GITHUB_REPO`: nome do repositório.
- `GITHUB_FILE`: caminho completo do arquivo Luau dentro do repositório (inclua `.lua`/`.txt` se existir).
- `GITHUB_BRANCH`: branch (normalmente `main`).
- `SCRIPT_KEY`: uma chave longa e aleatória criada por você.
- `SCRIPT_CACHE_MS`: opcional; padrão `15000`.

O Railway fornece `PORT` automaticamente. Start command: `npm start`.

## Importante sobre proteção
O token do GitHub fica somente no Railway. Porém, a `SCRIPT_KEY` do loader fica visível para quem tiver o loader, e qualquer pessoa autorizada que receba o código também poderá copiá-lo. O Relay mantém o repositório privado, mas não torna secreto o código depois que ele é entregue ao cliente. Não reutilize senha pessoal como chave.
