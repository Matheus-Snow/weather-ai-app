# Weather AI — clima e sugestão de roupa

Aplicação web que consulta o clima de uma cidade e, quando solicitado, pede ao backend uma sugestão de roupa baseada nas condições atuais. A interface usa apenas a API local do projeto: as chaves dos serviços externos ficam exclusivamente no servidor.

## Requisitos

- Node.js 20 ou superior.
- Uma chave da [OpenWeather](https://openweathermap.org/api) (`OPENWEATHER_API_KEY`).
- Uma chave da [Groq](https://console.groq.com/keys) (`GROQ_API_KEY`). A chave é necessária para sugestões de roupa; a consulta do clima depende da chave OpenWeather.

## Configuração e execução

Defina as duas variáveis de ambiente no ambiente em que o servidor será executado. Não coloque segredos em `scripts.js`, no HTML, em commits ou em variáveis `VITE_`/frontend. Exemplo no terminal, válido apenas para a sessão atual:

```sh
export OPENWEATHER_API_KEY="sua-chave-openweather"
export GROQ_API_KEY="sua-chave-groq"
node server.js
```

No PowerShell, configure-as para a sessão com `$env:OPENWEATHER_API_KEY="sua-chave-openweather"` e `$env:GROQ_API_KEY="sua-chave-groq"`, e então execute `node server.js`.

Abra `http://localhost:3000` no navegador (o servidor informa/usa a porta configurada pelo projeto). A busca textual aceita o botão e Enter; busca por voz depende do suporte do navegador e da permissão de microfone. Para uso pela internet, publique o frontend **e** o backend Node em um serviço que mantenha essas variáveis como segredos e encaminhe as rotas `/api/weather` e `/api/outfit`.

## Como funciona

- `GET /api/weather?city=...` consulta e normaliza clima para `{ city, temperature, humidity, icon, description }`.
- `POST /api/outfit` recebe `{ city, temperature, humidity }` e retorna `{ suggestion }`.
- O navegador chama somente essas rotas locais. Não chama OpenWeather/Groq diretamente e não carrega imagens remotas.
- O campo `icon` da API é mantido no contrato do servidor; a interface apresenta a descrição textual do clima, sem depender de ícones ou imagens climáticas externos.

## Testes

Execute a suíte de backend e frontend com Node.js 20 ou superior:

```sh
node --test
```

Os testes de frontend usam somente `node:test`, `node:assert` e uma simulação DOM; não é necessário instalar dependências de teste.

## Publicação e segurança

**GitHub Pages estático não funciona para esta versão**, pois não executa o backend Node necessário às rotas `/api/weather` e `/api/outfit`. Hospede a aplicação com o servidor backend ativo; nunca exponha as chaves no código público.

**Atenção: a chave OpenWeather anteriormente publicada no frontend deve ser considerada comprometida. Revogue-a no painel do provedor e gere/rotacione uma nova chave. Apagar a chave do arquivo atual ou remover o commit do histórico não invalida a chave exposta.** Faça o mesmo com qualquer outro segredo que tenha sido publicado.
