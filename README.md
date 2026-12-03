# Jphinance PWA

Aplicativo de finanças pessoais com instalação como PWA, operação offline, backup e sincronização entre dispositivos.

A navegação acompanha a largura disponível: a partir de 980 px, o aplicativo exibe a barra lateral com seis abas independentes. Abaixo desse limite, usa a barra inferior com Agenda/Fixos e Caixinhas/Metas agrupados. A aba ativa é preservada durante o redimensionamento e a rotação da tela.

## Estrutura do repositório

| Pasta | Responsabilidade |
| --- | --- |
| `frontend/` | React, TypeScript, Vite, componentes, regras financeiras do cliente, persistência local e criptografia, service worker e recursos da instalação. |
| `backend/` | API HTTP Fastify em TypeScript, autenticação das requisições, validação, acesso ao Supabase e testes. |
| `backend/supabase/` | Migrações PostgreSQL, políticas de acesso, testes SQL e modelos de e-mail. |
| `scripts/` | Utilitários de publicação. |
| `.github/workflows/` | Verificações e publicação do frontend no GitHub Pages. |

## Desenvolvimento

Requer Node.js 22 e npm. Na raiz, instale as dependências de ambos os projetos:

```sh
npm run install:all
npm run dev
```

O Vite mostra o endereço local do frontend. Ele permite trabalhar com dados locais sem uma configuração Supabase.

Para testar com uma conta, copie `frontend/.env.example` para `frontend/.env.local` e preencha a URL e a chave publicável do projeto de teste. A variável `VITE_JPHINANCE_API_URL` é opcional; use-a para conectar a API Fastify.

Para executar a API, configure o ambiente conforme [backend/README.md](backend/README.md) e abra outro terminal:

```sh
npm run dev:backend
```

Para validar e compilar ambos os projetos:

```sh
npm test
npm run build
```

## Contas e sincronização

Mac e PWA compartilham a base existente do Supabase. O Supabase Auth autentica contas e o PostgreSQL aplica as regras de acesso, revisões, idempotência e conflitos de sincronização. As regras financeiras e a criptografia do cofre permanecem nos clientes.

A API Fastify expõe o contrato de sincronização em `/v1/vault`, `/v1/push` e `/v1/pull`. Ela valida a requisição e encaminha as operações ao Supabase com o token do usuário. Login, confirmação de e-mail, recuperação, MFA e a RPC da chave de conta continuam no Supabase. O aplicativo Mac pode continuar utilizando as funções SQL existentes.

Os clientes podem sincronizar diretamente pelo Supabase durante a migração. Configure a URL da API Fastify no build para usar a API própria. Preserve o domínio do frontend para que o armazenamento local e a sessão do navegador continuem acessíveis.

## Publicação

O GitHub Actions verifica e compila frontend e backend e publica apenas `frontend/dist/` no GitHub Pages. O frontend hospedado na origem antiga continua disponível para uso local e exportação de backup.

Para a publicação com contas no domínio Cloudflare Pages existente, configure as variáveis `JPHINANCE_SUPABASE_URL` e `JPHINANCE_SUPABASE_PUBLISHABLE_KEY` e, após implantar o Fastify, `JPHINANCE_API_URL`. Execute:

```sh
node scripts/build-pwa.mjs ./dist/pilot
```

O resultado é a pasta estática pronta para o Cloudflare Pages. A API Fastify é um processo Node.js separado, que deve ser hospedado em um ambiente com suporte a esse runtime. Configure CORS para a origem do frontend publicado. Veja [backend/README.md](backend/README.md) e [backend/supabase/README.md](backend/supabase/README.md).

## Backup e instalação

Nos Ajustes, exporte ou importe backups cifrados com senha. A importação oferece uma prévia e preserva os dados atuais em caso de conflito por padrão. O formato é compatível com o Mac.

Para instalar no iPhone, abra a versão HTTPS no Safari e use Compartilhar → Adicionar à Tela de Início.

Mantenha credenciais privadas, arquivos de ambiente, chaves de recuperação e dados financeiros fora do repositório.
